'use strict';

const nbb = require('./nbb');

const meta = nbb('./src/meta');

let cache = null;
let cachedAt = 0;

function clamp(v, min, max, fallback) {
	const n = parseInt(v, 10);
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function normalize(raw) {
	raw = raw || {};
	return {
		// server-side only; never sent to the browser
		githubToken: String(raw.githubToken || '').replace(/[^\w-]/g, '').slice(0, 255),
		syncIntervalMinutes: clamp(raw.syncIntervalMinutes, 15, 1440, 60),
		maxPages: clamp(raw.maxPages, 1, 10, 3),
		maxRepos: clamp(raw.maxRepos, 1, 5000, 200),
		allowedGroups: String(raw.allowedGroups || '').split(',').map(s => s.trim()).filter(Boolean),
	};
}

async function get() {
	if (!cache || Date.now() - cachedAt > 30000) {
		cache = normalize(await meta.settings.get('repoview'));
		cachedAt = Date.now();
	}
	return cache;
}

function invalidate() {
	cache = null;
}

module.exports = { get, invalidate, normalize };
