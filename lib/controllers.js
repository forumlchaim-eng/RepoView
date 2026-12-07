'use strict';

const nbb = require('./nbb');
const store = require('./store');
const sync = require('./sync');
const github = require('./github');
const access = require('./access');
const settings = require('./settings');
const { parseRepoUrl, parseRepoKey } = require('./validate');
const { sanitizeManual } = require('./manual');

const winston = nbb('winston');
const helpers = nbb('./src/controllers/helpers');

const REFRESH_COOLDOWN_MS = 60 * 1000;
const MAX_MANUAL_PER_REPO = 500;
const PREVIEW_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };
const previewHits = new Map();
const previewCache = new Map();

function fail(message, status = 400) {
	const err = new Error(message);
	err.status = status;
	return err;
}

/** Wraps a handler so that errors become proper API responses. */
function wrap(fn) {
	return async function (req, res) {
		try {
			await fn(req, res);
		} catch (err) {
			if (err.status) {
				return await helpers.formatApiResponse(err.status, res, err);
			}
			winston.error(`[plugin/repoview] ${err.stack || err}`);
			return await helpers.formatApiResponse(500, res, new Error('[[error:invalid-data]]'));
		}
	};
}

function repoFromParams(req) {
	const parsed = parseRepoKey(`${req.params.owner}/${req.params.repo}`);
	if (!parsed) {
		throw fail('[[repoview:error-invalid-repo]]');
	}
	return parsed;
}

function ensureLoggedIn(req) {
	if (!req.uid) {
		throw fail('[[error:not-logged-in]]', 401);
	}
}

async function assertCanManage(req, key) {
	ensureLoggedIn(req);
	if (!await access.canManage(req.uid, key)) {
		throw fail('[[error:no-privileges]]', 403);
	}
}

async function loadRepoForRead(req) {
	const parsed = repoFromParams(req);
	const rec = await store.getRepo(parsed.key);
	if (!rec) {
		throw fail('[[repoview:error-not-found]]', 404);
	}
	if (!await access.canRead(req.uid, parsed.key)) {
		throw fail('[[error:no-privileges]]', 403);
	}
	return { parsed, rec };
}

async function buildPayload(rec, uid) {
	const [issues, manual, canManage] = await Promise.all([
		store.getIssues(rec.key),
		store.getManual(rec.key),
		access.canManage(uid, rec.key),
	]);

	// A manual item attached to an issue replaces that closed issue in the list.
	const covered = new Set(manual.filter(m => m.issueNumber).map(m => m.issueNumber));
	const resolved = [
		...issues.closed.filter(i => !covered.has(i.number)).map(i => ({
			type: 'issue',
			id: `i${i.number}`,
			number: i.number,
			title: i.title,
			summary: i.summary,
			url: i.url,
			reason: i.reason || 'other',
			date: i.closedAt || i.updatedAt,
		})),
		...manual.map(m => ({
			type: 'manual',
			id: m.id,
			title: m.title,
			description: m.description,
			link: m.link,
			issueNumber: m.issueNumber,
			issueUrl: m.issueNumber ? `${rec.url}/issues/${m.issueNumber}` : '',
			date: m.date,
		})),
	].sort((a, b) => b.date - a.date);

	return {
		key: rec.key,
		repo: {
			name: rec.name,
			fullName: rec.fullName,
			owner: rec.owner,
			description: rec.description,
			url: rec.url,
			updatedAt: rec.pushedAt,
			archived: rec.archived,
		},
		release: rec.release,
		open: issues.open.map(({ body, ...rest }) => rest), // bodies are served by getIssue
		resolved,
		sync: {
			status: rec.syncStatus,
			lastSync: rec.lastSync,
			nextRetry: rec.nextRetry,
		},
		canManage,
	};
}

/** Reads from the cache only. A repo that was never synced triggers a background sync. */
const getProject = wrap(async (req, res) => {
	const { rec } = await loadRepoForRead(req);
	if (!rec.lastSync && Date.now() - rec.lastAttempt > REFRESH_COOLDOWN_MS) {
		sync.enqueue(rec.key);
	}
	await helpers.formatApiResponse(200, res, await buildPayload(rec, req.uid));
});

/** Full text of one cached issue (open or closed) for the "full view" dialog. */
const getIssue = wrap(async (req, res) => {
	const { parsed } = await loadRepoForRead(req);
	const number = parseInt(req.params.number, 10);
	if (!number || number < 1) {
		throw fail('[[error:invalid-data]]');
	}
	const issues = await store.getIssues(parsed.key);
	const issue = issues.open.find(i => i.number === number) || issues.closed.find(i => i.number === number);
	if (!issue) {
		throw fail('[[repoview:error-not-found]]', 404);
	}
	await helpers.formatApiResponse(200, res, {
		number: issue.number,
		title: issue.title,
		url: issue.url,
		state: issue.state,
		reason: issue.reason || '',
		createdAt: issue.createdAt,
		closedAt: issue.closedAt,
		labels: issue.labels || [],
		body: issue.body || issue.summary || '',
	});
});

function previewAllowed(uid) {
	const now = Date.now();
	const hits = (previewHits.get(uid) || []).filter(t => now - t < PREVIEW_LIMIT.windowMs);
	if (hits.length >= PREVIEW_LIMIT.max) {
		previewHits.set(uid, hits);
		return false;
	}
	hits.push(now);
	previewHits.set(uid, hits);
	return true;
}

/** Composer dialog: validates the URL and confirms the public repository exists. */
const preview = wrap(async (req, res) => {
	ensureLoggedIn(req);
	const parsed = parseRepoUrl(req.body && req.body.url);
	if (!parsed) {
		throw fail('[[repoview:error-invalid-repo]]');
	}
	if (!previewAllowed(req.uid)) {
		throw fail('[[error:too-many-requests]]', 429);
	}
	let cached = previewCache.get(parsed.key);
	if (!cached || Date.now() - cached.at > 5 * 60 * 1000) {
		try {
			const r = await github.getRepo(parsed);
			cached = { at: Date.now(), info: r.info };
			previewCache.set(parsed.key, cached);
			if (previewCache.size > 200) {
				previewCache.delete(previewCache.keys().next().value);
			}
		} catch (err) {
			if (err.code === 'not_found') {
				throw fail('[[repoview:error-github-not-found]]', 404);
			}
			if (err.code === 'rate_limited') {
				throw fail('[[repoview:error-github-rate]]', 429);
			}
			winston.warn(`[plugin/repoview] preview of ${parsed.key} failed: ${err.code || err.message}`);
			throw fail('[[repoview:error-github-unavailable]]', 502);
		}
	}
	const { info } = cached;
	await helpers.formatApiResponse(200, res, {
		key: parsed.key,
		name: info.name,
		fullName: info.fullName,
		owner: info.owner,
		description: info.description,
		url: info.url,
	});
});

const refresh = wrap(async (req, res) => {
	const { parsed, rec } = await loadRepoForRead(req);
	await assertCanManage(req, parsed.key);
	if (Date.now() - rec.lastAttempt < REFRESH_COOLDOWN_MS) {
		throw fail('[[repoview:error-refresh-cooldown]]', 429);
	}
	await sync.syncRepo(parsed.key, { force: true });
	await helpers.formatApiResponse(200, res, await buildPayload(await store.getRepo(parsed.key), req.uid));
});

const addManual = wrap(async (req, res) => {
	const { parsed, rec } = await loadRepoForRead(req);
	await assertCanManage(req, parsed.key);
	const item = sanitizeManual(req.body);
	if (await store.countManual(parsed.key) >= MAX_MANUAL_PER_REPO) {
		throw fail('[[repoview:error-too-many-items]]');
	}
	await store.addManual(parsed.key, { ...item, uid: req.uid });
	await helpers.formatApiResponse(200, res, await buildPayload(rec, req.uid));
});

function manualId(req) {
	const id = parseInt(req.params.id, 10);
	if (!id || id < 1) {
		throw fail('[[error:invalid-data]]');
	}
	return id;
}

const updateManual = wrap(async (req, res) => {
	const { parsed, rec } = await loadRepoForRead(req);
	await assertCanManage(req, parsed.key);
	const item = sanitizeManual(req.body);
	if (!await store.updateManual(parsed.key, manualId(req), item)) {
		throw fail('[[repoview:error-not-found]]', 404);
	}
	await helpers.formatApiResponse(200, res, await buildPayload(rec, req.uid));
});

const deleteManual = wrap(async (req, res) => {
	const { parsed, rec } = await loadRepoForRead(req);
	await assertCanManage(req, parsed.key);
	if (!await store.deleteManual(parsed.key, manualId(req))) {
		throw fail('[[repoview:error-not-found]]', 404);
	}
	await helpers.formatApiResponse(200, res, await buildPayload(rec, req.uid));
});

async function renderAdmin(req, res) {
	const keys = (await store.listRepos()).sort();
	const repos = [];
	for (const key of keys) {
		// eslint-disable-next-line no-await-in-loop
		const rec = await store.getRepo(key);
		if (rec) {
			repos.push({
				key,
				owner: rec.owner,
				repo: rec.key.split('/')[1],
				status: rec.syncStatus,
				lastSyncText: rec.lastSync ? new Date(rec.lastSync).toISOString() : '—',
			});
		}
	}
	const cfg = await settings.get();
	res.render('admin/plugins/repoview', {
		title: 'RepoView',
		repos,
		hasToken: Boolean(cfg.githubToken),
	});
}

module.exports = {
	getProject, getIssue, preview, refresh, addManual, updateManual, deleteManual, renderAdmin,
};
