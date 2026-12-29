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

const bool = v => v === true || v === 1 || ['true', 'on', '1', 'yes'].includes(String(v).toLowerCase());

function normalize(raw) {
	raw = raw || {};
	return {
		// server-side only; never sent to the browser
		githubToken: String(raw.githubToken || '').replace(/[^\w-]/g, '').slice(0, 255),
		syncIntervalMinutes: clamp(raw.syncIntervalMinutes, 15, 1440, 60),
		maxPages: clamp(raw.maxPages, 1, 10, 3),
		maxRepos: clamp(raw.maxRepos, 1, 5000, 200),
		// translation of project content (server-side only; the key is never sent to browsers)
		translateEnabled: bool(raw.translateEnabled),
		translateProvider: ['google', 'microsoft', 'deepl', 'libretranslate', 'ai'].includes(raw.translateProvider) ? raw.translateProvider : '',
		translateApiKey: String(raw.translateApiKey || '').replace(/[^\w.:~-]/g, '').slice(0, 255),
		translateRegion: String(raw.translateRegion || '').replace(/[^\w-]/g, '').slice(0, 40),
		libreUrl: httpUrl(raw.libreUrl),
		translateMonthlyChars: clamp(raw.translateMonthlyChars, 0, 1000000000, 200000),
		// AI engine: used for summaries and (optionally) for translation; keys never leave the server
		aiEnabled: bool(raw.aiEnabled),
		aiProvider: ['anthropic', 'openai', 'gemini', 'compatible'].includes(raw.aiProvider) ? raw.aiProvider : '',
		aiApiKey: String(raw.aiApiKey || '').replace(/[^\w.:~-]/g, '').slice(0, 255),
		aiModel: String(raw.aiModel || '').replace(/[^\w.:/-]/g, '').slice(0, 100),
		aiBaseUrl: httpUrl(raw.aiBaseUrl),
		aiMonthlyChars: clamp(raw.aiMonthlyChars, 0, 1000000000, 500000),
		// readers may connect their own engine; the key stays in their browser and never reaches the server
		personalEngines: !['off', 'false', '0'].includes(String(raw.personalEngines).toLowerCase()),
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
