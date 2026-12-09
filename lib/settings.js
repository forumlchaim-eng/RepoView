'use strict';

const nbb = require('./nbb');

const meta = nbb('./src/meta');

let cache = null;
let cachedAt = 0;

function clamp(v, min, max, fallback) {
	const n = parseInt(v, 10);
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function httpUrl(value) {
	try {
		const u = new URL(String(value || '').trim());
		if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) {
			return '';
		}
		return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
	} catch (e) {
		return '';
	}
}

function normalize(raw) {
	raw = raw || {};
	return {
		// server-side only; never sent to the browser
		githubToken: String(raw.githubToken || '').replace(/[^\w-]/g, '').slice(0, 255),
		syncIntervalMinutes: clamp(raw.syncIntervalMinutes, 15, 1440, 60),
		maxPages: clamp(raw.maxPages, 1, 10, 3),
		maxRepos: clamp(raw.maxRepos, 1, 5000, 200),
		// translation of project content (server-side only; the key is never sent to browsers)
		translateProvider: ['google', 'libretranslate'].includes(raw.translateProvider) ? raw.translateProvider : '',
		translateApiKey: String(raw.translateApiKey || '').replace(/[^\w.~-]/g, '').slice(0, 255),
		libreUrl: httpUrl(raw.libreUrl),
		translateMonthlyChars: clamp(raw.translateMonthlyChars, 0, 1000000000, 200000),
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
