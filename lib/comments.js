'use strict';

const github = require('./github');
const store = require('./store');

const TTL_MS = 30 * 60 * 1000;

const view = (rec, total, stale) => ({
	items: rec.items, total, truncated: total > rec.items.length, stale,
});

/**
 * Comments of an issue, from our own cache. GitHub is asked only the first time, when the
 * comment count changed, or after 30 minutes (with an ETag, so unchanged answers cost nothing).
 * When GitHub cannot be reached the saved comments are returned and marked stale.
 */
async function getComments(parsed, issue) {
	const total = issue.comments || 0;
	if (!total) {
		return { items: [], total: 0, truncated: false, stale: false };
	}
	const rec = await store.getCommentsCache(parsed.key, issue.number);
	const current = Boolean(rec) && rec.count === total;
	const now = Date.now();
	if (current && now - rec.fetchedAt < TTL_MS) {
		return view(rec, total, false);
	}
	try {
		const r = await github.listComments(parsed, issue.number, { etag: current ? rec.etag : '' });
		const next = r.notModified ?
			{ ...rec, count: total, fetchedAt: now } :
			{
				items: r.items, etag: r.etag, count: total, fetchedAt: now,
			};
		await store.saveCommentsCache(parsed.key, issue.number, next);
		return view(next, total, false);
	} catch (err) {
		if (rec) {
			return view(rec, total, true);
		}
		throw err;
	}
}

module.exports = { getComments, TTL_MS };
