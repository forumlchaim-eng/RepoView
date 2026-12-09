'use strict';

const crypto = require('crypto');
const nbb = require('./nbb');
const settings = require('./settings');

const db = nbb('./src/database');

const TARGETS = ['en', 'he'];
const TIMEOUT_MS = 20000;
const MAX_REQUEST_CHARS = 12000;
const MAX_REQUEST_SEGMENTS = 50;

class TranslateError extends Error {
	constructor(code, message) {
		super(message || code);
		this.name = 'TranslateError';
		this.code = code;
	}
}

const cacheKey = target => `repoview:tr:${target}`;
const USAGE_KEY = 'repoview:translate:usage';
const sha = s => crypto.createHash('sha1').update(s).digest('hex');

function isEnabled(cfg) {
	if (cfg.translateProvider === 'google') {
		return Boolean(cfg.translateApiKey);
	}
	if (cfg.translateProvider === 'libretranslate') {
		return Boolean(cfg.libreUrl);
	}
	return false;
}

/* ---------- deciding what is worth sending ---------- */

const COMMON_EN = /\b(the|and|is|are|to|of|in|for|it|not|with|this|that|on|be|when|can|you|if|but|was|have|from)\b/gi;

/** True when the text is already in the target language (or has nothing to translate). */
function alreadyIn(text, target) {
	const letters = (text.match(/\p{L}/gu) || []).length;
	if (!letters) {
		return true;
	}
	const hebrew = (text.match(/[\u0590-\u05FF]/g) || []).length;
	if (target === 'he') {
		return hebrew / letters >= 0.5;
	}
	const latin = (text.match(/[A-Za-z]/g) || []).length;
	if (latin / letters < 0.9) {
		return false;
	}
	const words = (text.match(/[A-Za-z']+/g) || []).length;
	const common = (text.match(COMMON_EN) || []).length;
	// short Latin-script text could be any language: let the service decide
	return words >= 4 && common >= 1 && common / words >= 0.15;
}

// Code, links and issue references are never sent to the service and never changed.
const PROTECTED = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|https?:\/\/[^\s)>\]]+|(?:[\w.-]+\/[\w.-]+)?#\d+/g;

function splitText(text) {
	const parts = [];
	let last = 0;
	for (const m of text.matchAll(PROTECTED)) {
		if (m.index > last) {
			parts.push({ text: text.slice(last, m.index), prose: true });
		}
		parts.push({ text: m[0], prose: false });
		last = m.index + m[0].length;
	}
	if (last < text.length) {
		parts.push({ text: text.slice(last), prose: true });
	}
	return parts;
}

/* ---------- providers ---------- */

function decodeEntities(s) {
	return s
		.replace(/&#39;/g, '\'')
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

async function postJson(url, body) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
	let res;
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'User-Agent': 'nodebb-plugin-repoview' },
			body: JSON.stringify(body),
			redirect: 'manual',
			signal: ctrl.signal,
		});
	} catch (err) {
		// the message is generic on purpose: it must never contain the URL (it holds the API key)
		throw new TranslateError('network', err.name === 'AbortError' ? 'timeout' : 'network error');
	} finally {
		clearTimeout(timer);
	}
	if (!res.ok) {
		throw new TranslateError('http', `HTTP ${res.status}`);
	}
	try {
		return await res.json();
	} catch (e) {
		throw new TranslateError('bad_response', 'invalid JSON from the translation service');
	}
}

async function viaGoogle(texts, target, cfg) {
	const url = `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(cfg.translateApiKey)}`;
	const res = await postJson(url, { q: texts, target, format: 'text' });
	const list = res && res.data && res.data.translations;
	if (!Array.isArray(list) || list.length !== texts.length) {
		throw new TranslateError('bad_response', 'unexpected answer from the translation service');
	}
	return list.map(t => decodeEntities(String(t.translatedText || '')));
}

async function viaLibre(texts, target, cfg) {
	const body = {
		q: texts, source: 'auto', target, format: 'text',
	};
	if (cfg.translateApiKey) {
		body.api_key = cfg.translateApiKey;
	}
	const res = await postJson(`${cfg.libreUrl}/translate`, body);
	const out = res && res.translatedText;
	if (!Array.isArray(out) || out.length !== texts.length) {
		throw new TranslateError('bad_response', 'unexpected answer from the translation service');
	}
	return out.map(s => String(s || ''));
}

function* batches(list) {
	let batch = [];
	let chars = 0;
	for (const s of list) {
		if (batch.length && (batch.length >= MAX_REQUEST_SEGMENTS || chars + s.length > MAX_REQUEST_CHARS)) {
			yield batch;
			batch = [];
			chars = 0;
		}
		batch.push(s);
		chars += s.length;
	}
	if (batch.length) {
		yield batch;
	}
}

/** Monthly cap on characters sent to the service (0 = unlimited). */
async function reserveBudget(chars, cfg) {
	if (!cfg.translateMonthlyChars) {
		return;
	}
	const month = new Date().toISOString().slice(0, 7);
	const used = parseInt(await db.getObjectField(USAGE_KEY, month), 10) || 0;
	if (used + chars > cfg.translateMonthlyChars) {
		throw new TranslateError('limit', 'monthly translation limit reached');
	}
	await db.incrObjectFieldBy(USAGE_KEY, month, chars);
}

async function callProvider(missing, target, cfg) {
	await reserveBudget(missing.reduce((n, s) => n + s.length, 0), cfg);
	const send = cfg.translateProvider === 'google' ? viaGoogle : viaLibre;
	const out = [];
	for (const batch of batches(missing)) {
		// eslint-disable-next-line no-await-in-loop
		out.push(...await send(batch, target, cfg));
	}
	return out;
}

/**
 * Translates a list of texts. Only prose that is not already in the target language is sent;
 * code, links and issue numbers stay as they are. Every translated piece is saved, so the same
 * text is never sent twice. Returns the texts in the same order (unchanged ones are identical).
 */
async function translateTexts(texts, target) {
	if (!TARGETS.includes(target)) {
		throw new TranslateError('bad_target');
	}
	const cfg = await settings.get();
	if (!isEnabled(cfg)) {
		throw new TranslateError('disabled');
	}

	const docs = texts.map((text) => {
		const parts = splitText(String(text || ''));
		parts.forEach((p) => {
			if (!p.prose) {
				return;
			}
			const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text);
			p.lead = m[1];
			p.trail = m[3];
			if (m[2] && !alreadyIn(m[2], target)) {
				p.core = m[2];
			}
		});
		return parts;
	});

	const unique = [...new Set(docs.flatMap(parts => parts.filter(p => p.core).map(p => p.core)))];
	const result = new Map();
	if (unique.length) {
		const hashes = unique.map(sha);
		const cached = await db.getObjectFields(cacheKey(target), hashes) || {};
		const missing = [];
		unique.forEach((core, i) => {
			const hit = cached[hashes[i]];
			if (typeof hit === 'string' && hit) {
				result.set(core, hit);
			} else {
				missing.push(core);
			}
		});
		if (missing.length) {
			const translated = await callProvider(missing, target, cfg);
			const toStore = {};
			missing.forEach((core, i) => {
				result.set(core, translated[i]);
				toStore[sha(core)] = translated[i];
			});
			await db.setObject(cacheKey(target), toStore);
		}
	}

	return docs.map(parts => parts
		.map(p => (p.core && result.has(p.core) ? p.lead + result.get(p.core) + p.trail : p.text))
		.join(''));
}

module.exports = {
	TARGETS, TranslateError, isEnabled, alreadyIn, splitText, translateTexts,
};
