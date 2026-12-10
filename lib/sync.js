'use strict';

const nbb = require('./nbb');
const github = require('./github');
const store = require('./store');
const settings = require('./settings');
const { parseRepoKey } = require('./validate');

const winston = nbb('winston');
const plugins = nbb('./src/plugins');

const MIN_RETRY_MS = 10 * 60 * 1000;
const inflight = new Map();
let timer = null;
let ticking = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function summarizeChanges(prevRec, prevIssues, nextIssues, release) {
	const prevOpen = new Set(prevIssues.open.map(i => i.number));
	const nextOpen = new Set(nextIssues.open.map(i => i.number));
	const openedIssues = nextIssues.open.filter(i => !prevOpen.has(i.number));
	const justClosed = nextIssues.closed.filter(i => prevOpen.has(i.number) && !nextOpen.has(i.number));
	// same split as the tabs: "decided not to handle" = won't fix or duplicate; everything else counts as resolved
	const declinedIssues = justClosed.filter(i => i.reason === 'wontfix' || i.reason === 'duplicate');
	const resolvedIssues = justClosed.filter(i => i.reason !== 'wontfix' && i.reason !== 'duplicate');
	const newRelease = release && prevRec.release && prevRec.release.tag !== release.tag ? release : null;
	return {
		openedIssues, resolvedIssues, declinedIssues, newRelease,
	};
}

async function doSync(key, force) {
	const parsed = parseRepoKey(key);
	const rec = await store.getRepo(key);
	if (!parsed || !rec) {
		return { status: 'missing' };
	}
	const now = Date.now();
	try {
		const cfg = await settings.get();
		const fields = { lastAttempt: now };

		const repoRes = await github.getRepo(parsed, force ? '' : rec.etagRepo);
		if (!repoRes.notModified) {
			Object.assign(fields, repoRes.info, { etagRepo: repoRes.etag });
		}
		const release = await github.getLatestRelease(parsed);
		fields.release = release || '';

		const prev = await store.getIssues(key);
		// A cache written by an older version has no issue bodies: fetch again even if GitHub says "not modified".
		const needsBackfill = [...prev.open, ...prev.closed].some(i => i.body === undefined);
		const skipEtag = force || needsBackfill;
		const opts = { maxPages: cfg.maxPages };
		const open = await github.listIssues(parsed, 'open', { ...opts, etag: skipEtag ? '' : rec.etagOpen });
		const closed = await github.listIssues(parsed, 'closed', { ...opts, etag: skipEtag ? '' : rec.etagClosed });
		const next = {
			open: open.notModified ? prev.open : open.items,
			closed: closed.notModified ? prev.closed : closed.items,
		};
		if (!open.notModified) {
			fields.etagOpen = open.etag;
		}
		if (!closed.notModified) {
			fields.etagClosed = closed.etag;
		}

		// Everything was fetched; only now replace the cache.
		await store.saveIssues(key, next);
		Object.assign(fields, { lastSync: now, syncStatus: 'ok', syncError: '', nextRetry: 0 });
		await store.saveRepo(key, fields);

		if (rec.lastSync) {
			const changes = summarizeChanges(rec, prev, next, release);
			if (changes.openedIssues.length || changes.resolvedIssues.length || changes.declinedIssues.length || changes.newRelease) {
				await plugins.hooks.fire('action:repoview.changed', { key, ...changes });
				try {
					await require('./notify').notify({ key, ...changes });
				} catch (err) {
					winston.warn(`[plugin/repoview] notifying followers of ${key} failed: ${err.message}`);
				}
			}
		}
		return { status: 'ok' };
	} catch (err) {
		const code = err.code || 'error';
		const status = code === 'rate_limited' ? 'rate_limited' : code === 'not_found' ? 'not_found' : 'error';
		await store.saveRepo(key, {
			lastAttempt: now,
			syncStatus: status,
			syncError: `${code}: ${String(err.message).slice(0, 150)}`,
			nextRetry: code === 'rate_limited' ? (err.retryAt || now + MIN_RETRY_MS) : 0,
		});
		winston.warn(`[plugin/repoview] sync of ${key} failed (${code}): ${err.message}`);
		return { status };
	}
}

/** Syncs one repository; concurrent calls for the same key share one run. */
function syncRepo(key, { force = false } = {}) {
	if (inflight.has(key)) {
		return inflight.get(key);
	}
	const p = doSync(key, force).finally(() => inflight.delete(key));
	inflight.set(key, p);
	return p;
}

/** Fire-and-forget sync for a freshly embedded repository. */
function enqueue(key) {
	setImmediate(() => {
		syncRepo(key).catch(err => winston.error(`[plugin/repoview] ${err.stack || err}`));
	});
}

function isDue(rec, now, intervalMs) {
	if (rec.syncStatus === 'rate_limited' && rec.nextRetry > now) {
		return false;
	}
	const wait = rec.syncStatus === 'ok' || rec.syncStatus === 'pending' ? intervalMs : Math.min(intervalMs, MIN_RETRY_MS);
	return now - rec.lastAttempt >= wait;
}

async function tick() {
	if (ticking) {
		return;
	}
	ticking = true;
	try {
		const cfg = await settings.get();
		const intervalMs = cfg.syncIntervalMinutes * 60 * 1000;
		const keys = await store.listRepos();
		for (const key of keys) {
			// eslint-disable-next-line no-await-in-loop
			const rec = await store.getRepo(key);
			if (!rec || !isDue(rec, Date.now(), intervalMs)) {
				continue;
			}
			// eslint-disable-next-line no-await-in-loop
			await syncRepo(key);
			if (github.isRateLimited()) {
				break;
			}
			// eslint-disable-next-line no-await-in-loop
			await sleep(1000);
		}
	} catch (err) {
		winston.error(`[plugin/repoview] sync loop failed: ${err.stack || err}`);
	} finally {
		ticking = false;
	}
}

/** Periodic polling. Call only on the process that runs jobs. */
function start() {
	if (timer) {
		return;
	}
	timer = setInterval(tick, 60 * 1000);
	timer.unref();
	setTimeout(tick, 15 * 1000).unref();
}

function stop() {
	clearInterval(timer);
	timer = null;
}

module.exports = { syncRepo, enqueue, start, stop, tick, isDue };
