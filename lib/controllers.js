'use strict';

const nbb = require('./nbb');
const store = require('./store');
const sync = require('./sync');
const github = require('./github');
const access = require('./access');
const settings = require('./settings');
const { parseRepoUrl, parseRepoKey } = require('./validate');
const { sanitizeManual } = require('./manual');
const translator = require('./translate');
const ai = require('./ai');
const comments = require('./comments');
const summary = require('./summary');
const events = require('./events');

const winston = nbb('winston');
const helpers = nbb('./src/controllers/helpers');

const REFRESH_COOLDOWN_MS = 60 * 1000;
const MAX_MANUAL_PER_REPO = 500;
const PREVIEW_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };
const TRANSLATE_LIMIT = { max: 40, windowMs: 10 * 60 * 1000 };
const MAX_TRANSLATE_ITEMS = 150;
const COMMENT_LIMIT = { max: 60, windowMs: 10 * 60 * 1000 };
const SUMMARY_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };
const previewHits = new Map();
const commentHits = new Map();
const summaryHits = new Map();
const translateHits = new Map();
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

	// A manual item attached to an issue replaces that closed issue in the lists.
	const covered = new Set(manual.filter(m => m.issueNumber).map(m => m.issueNumber));
	const closedItems = issues.closed.filter(i => !covered.has(i.number)).map(i => ({
		type: 'issue',
		id: `i${i.number}`,
		number: i.number,
		title: i.title,
		summary: i.summary,
		url: i.url,
		reason: i.reason || 'other',
		date: i.closedAt || i.updatedAt,
	}));
	// "Decided not to handle": closed as not planned / won't fix, or as a duplicate.
	const isDeclined = i => i.reason === 'wontfix' || i.reason === 'duplicate';
	const byDate = (a, b) => b.date - a.date;
	const declined = closedItems.filter(isDeclined).sort(byDate);
	const resolved = [
		...closedItems.filter(i => !isDeclined(i)),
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
	].sort(byDate);
	const cfg = await settings.get();
	const subscription = uid ? events.fromMask(await store.getSubscription(rec.key, uid)) : null;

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
		declined,
		// enabled = the button exists; site = the forum has its own engine; personal = readers may connect theirs
		translate: {
			enabled: translator.isFeatureOn(cfg), site: translator.isEnabled(cfg), personal: cfg.personalEngines, languages: translator.TARGETS,
		},
		ai: { enabled: ai.isFeatureOn(cfg), site: ai.isEnabled(cfg), personal: cfg.personalEngines },
		subscription, // null for guests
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
		comments: issue.comments || 0,
		body: issue.body || issue.summary || '',
	});
});

function findIssue(issues, number) {
	return issues.open.find(i => i.number === number) || issues.closed.find(i => i.number === number);
}

function issueNumber(req) {
	const number = parseInt(req.params.number, 10);
	if (!number || number < 1) {
		throw fail('[[error:invalid-data]]');
	}
	return number;
}

/** Comments of an issue, from our cache (GitHub is asked only when the cache is old or empty). */
const getComments = wrap(async (req, res) => {
	const { parsed } = await loadRepoForRead(req);
	const number = issueNumber(req);
	if (!rateOk(commentHits, req.uid || req.ip || 'guest', COMMENT_LIMIT)) {
		throw fail('[[error:too-many-requests]]', 429);
	}
	const issue = findIssue(await store.getIssues(parsed.key), number);
	if (!issue) {
		throw fail('[[repoview:error-not-found]]', 404);
	}
	let result;
	try {
		result = await comments.getComments(parsed, issue);
	} catch (err) {
		if (err.code === 'rate_limited') {
			throw fail('[[repoview:error-github-rate]]', 429);
		}
		winston.warn(`[plugin/repoview] comments of ${parsed.key}#${number} failed: ${err.code || err.message}`);
		throw fail('[[repoview:error-github-unavailable]]', 502);
	}
	await helpers.formatApiResponse(200, res, {
		number, total: result.total, truncated: result.truncated, stale: result.stale, comments: result.items,
	});
});

async function runAi(fn) {
	try {
		return await fn();
	} catch (err) {
		if (err.code === 'limit') {
			throw fail('[[repoview:error-ai-limit]]', 429);
		}
		winston.warn(`[plugin/repoview] AI summary failed (${err.code || 'error'}): ${err.message}`);
		throw fail('[[repoview:error-ai-failed]]', 502);
	}
}

/**
 * Short summary of the project or of one issue, in the reader's language. With an AI engine it is written
 * by the engine; without one an issue gets the beginning of its text (a project summary needs the engine).
 */
const summarize = wrap(async (req, res) => {
	const { parsed, rec } = await loadRepoForRead(req);
	const body = req.body || {};
	if (!['repo', 'issue'].includes(body.scope)) {
		throw fail('[[error:invalid-data]]');
	}
	if (!rateOk(summaryHits, req.uid || req.ip || 'guest', SUMMARY_LIMIT)) {
		throw fail('[[error:too-many-requests]]', 429);
	}
	const cfg = await settings.get();
	const aiOn = ai.isEnabled(cfg);
	const lang = ai.normalizeLang(body.lang);
	const issues = await store.getIssues(parsed.key);

	// a reader with their own engine gets what to ask it; the call is made from their browser with their key
	if (body.material === true) {
		if (!ai.isFeatureOn(cfg) || !cfg.personalEngines) {
			throw fail('[[repoview:error-ai-disabled]]', 404);
		}
		if (body.scope === 'repo') {
			return await helpers.formatApiResponse(200, res, { scope: 'repo', material: await summary.repoMaterial({ parsed, rec, issues, lang }) });
		}
		const target = findIssue(issues, parseInt(body.number, 10) || 0);
		if (!target) {
			throw fail('[[repoview:error-not-found]]', 404);
		}
		let talk = [];
		try {
			talk = (await comments.getComments(parsed, target)).items;
		} catch (err) {
			// the summary also works without the comments
		}
		return await helpers.formatApiResponse(200, res, { scope: 'issue', number: target.number, material: summary.issueMaterial({ issue: target, comments: talk, lang }) });
	}

	if (body.scope === 'repo') {
		if (!aiOn) {
			throw fail('[[repoview:error-ai-disabled]]', 404);
		}
		const text = await runAi(() => summary.summarizeRepo({ parsed, rec, issues, lang }));
		return await helpers.formatApiResponse(200, res, { scope: 'repo', ai: true, text });
	}

	const number = parseInt(body.number, 10) || 0;
	const issue = findIssue(issues, number);
	if (!issue) {
		throw fail('[[repoview:error-not-found]]', 404);
	}
	if (!aiOn) {
		return await helpers.formatApiResponse(200, res, { scope: 'issue', number, ai: false, text: summary.basicSummary(issue) });
	}
	let discussion = [];
	try {
		discussion = (await comments.getComments(parsed, issue)).items;
	} catch (err) {
		// the summary also works without the comments
	}
	const text = await runAi(() => summary.summarizeIssue({ parsed, issue, comments: discussion, lang }));
	await helpers.formatApiResponse(200, res, { scope: 'issue', number, ai: true, text });
});

/** The reader chooses which events of the project they want to hear about. */
const subscribe = wrap(async (req, res) => {
	ensureLoggedIn(req);
	const { parsed } = await loadRepoForRead(req);
	const mask = events.toMask(req.body);
	await store.setSubscription(parsed.key, req.uid, mask);
	await helpers.formatApiResponse(200, res, { subscription: events.fromMask(mask) });
});

function rateOk(hitsMap, id, limit) {
	const now = Date.now();
	const hits = (hitsMap.get(id) || []).filter(t => now - t < limit.windowMs);
	if (hits.length >= limit.max) {
		hitsMap.set(id, hits);
		return false;
	}
	hits.push(now);
	hitsMap.set(id, hits);
	return true;
}

const previewAllowed = uid => rateOk(previewHits, uid, PREVIEW_LIMIT);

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

/** What may be translated for a scope. Only text from the cache is ever sent, never text from the request. */
function collectTexts(scope, rec, issues, manual, number, commentsRec) {
	const refs = [];
	const add = (kind, id, field, text) => {
		if (text) {
			refs.push({ kind, id, field, text });
		}
	};
	const addIssue = (i, fields) => fields.forEach(f => add('issue', i.number, f, i[f]));
	if (scope === 'details') {
		add('repo', 0, 'description', rec.description);
	} else if (scope === 'open') {
		issues.open.slice(0, MAX_TRANSLATE_ITEMS).forEach(i => addIssue(i, ['title', 'summary']));
	} else if (scope === 'closed') {
		issues.closed.slice(0, MAX_TRANSLATE_ITEMS).forEach(i => addIssue(i, ['title', 'summary']));
		manual.slice(0, MAX_TRANSLATE_ITEMS).forEach((m) => {
			add('manual', m.id, 'title', m.title);
			add('manual', m.id, 'description', m.description);
		});
	} else if (scope === 'comments') {
		((commentsRec && commentsRec.items) || []).forEach(c => add('comment', c.id, 'body', c.body));
	} else if (scope === 'issue') {
		const issue = issues.open.find(i => i.number === number) || issues.closed.find(i => i.number === number);
		if (!issue) {
			throw fail('[[repoview:error-not-found]]', 404);
		}
		add('issue', issue.number, 'title', issue.title);
		add('issue', issue.number, 'body', issue.body || issue.summary);
	}
	return refs;
}

/** Translates cached project content (description, issues, manual items) into English or Hebrew. */
const translate = wrap(async (req, res) => {
	const { parsed, rec } = await loadRepoForRead(req);
	const cfg = await settings.get();
	const body = req.body || {};
	const material = body.material === true;
	// material = the texts to translate, for readers who translate with their own engine (their browser makes the call)
	if (material ? !(translator.isFeatureOn(cfg) && cfg.personalEngines) : !translator.isEnabled(cfg)) {
		throw fail('[[repoview:error-translate-disabled]]', 404);
	}
	const target = body.lang;
	const scope = body.scope;
	if (!translator.TARGETS.includes(target) || !['details', 'open', 'closed', 'issue', 'comments'].includes(scope)) {
		throw fail('[[error:invalid-data]]');
	}
	if (!rateOk(translateHits, req.uid || req.ip || 'guest', TRANSLATE_LIMIT)) {
		throw fail('[[error:too-many-requests]]', 429);
	}

	const [issues, manual] = await Promise.all([store.getIssues(parsed.key), store.getManual(parsed.key)]);
	const number = parseInt(body.number, 10) || 0;
	const commentsRec = scope === 'comments' ? await store.getCommentsCache(parsed.key, number) : null;
	const refs = collectTexts(scope, rec, issues, manual, number, commentsRec);

	if (material) {
		return await helpers.formatApiResponse(200, res, { lang: target, scope, refs });
	}

	let translated;
	try {
		translated = await translator.translateTexts(refs.map(r => r.text), target);
	} catch (err) {
		if (err.code === 'limit') {
			throw fail('[[repoview:error-translate-limit]]', 429);
		}
		winston.warn(`[plugin/repoview] translation failed (${err.code || 'error'}): ${err.message}`);
		throw fail('[[repoview:error-translate-failed]]', 502);
	}

	const out = { lang: target, scope };
	refs.forEach((r, idx) => {
		if (translated[idx] === r.text) {
			return; // already in the target language: nothing to show
		}
		if (r.kind === 'repo') {
			out.description = translated[idx];
		} else {
			const group = { issue: 'issues', manual: 'manual', comment: 'comments' }[r.kind];
			out[group] = out[group] || {};
			out[group][r.id] = out[group][r.id] || {};
			out[group][r.id][r.field] = translated[idx];
		}
	});
	await helpers.formatApiResponse(200, res, out);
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
	getProject, getIssue, getComments, summarize, subscribe, translate, preview, refresh, addManual, updateManual, deleteManual, renderAdmin,
};
