'use strict';

const crypto = require('crypto');
const nbb = require('./nbb');
const settings = require('./settings');
const ai = require('./ai');
const { ServiceError, postJson, reserve } = require('./service');

const db = nbb('./src/database');

const TARGETS = ['en', 'he'];
const USAGE_KEY = 'repoview:translate:usage';
const TranslateError = ServiceError;

const cacheKey = target => `repoview:tr:${target}`;
const sha = s => crypto.createHash('sha1').update(s).digest('hex');

function providerReady(cfg) {
	switch (cfg.translateProvider) {
		case 'google':
		case 'microsoft':
		case 'deepl':
			return Boolean(cfg.translateApiKey);
		case 'libretranslate':
			return Boolean(cfg.libreUrl);
		case 'ai':
			return ai.isConfigured(cfg);
		default:
			return false;
	}
}

/** The translation button exists only when the administrator turned it on and finished the setup. */
const isEnabled = cfg => Boolean(cfg.translateEnabled) && providerReady(cfg);

/** The button exists when translation is on and either the site has an engine or readers may bring their own. */
const isFeatureOn = cfg => Boolean(cfg.translateEnabled) && (providerReady(cfg) || Boolean(cfg.personalEngines));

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

function checkLength(list, texts) {
	if (!Array.isArray(list) || list.length !== texts.length) {
		throw new TranslateError('bad_response', 'unexpected answer from the translation service');
	}
}

async function viaGoogle(texts, target, cfg) {
	const url = `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(cfg.translateApiKey)}`;
	const res = await postJson(url, { q: texts, target, format: 'text' });
	const list = res && res.data && res.data.translations;
	checkLength(list, texts);
	return list.map(t => decodeEntities(String(t.translatedText || '')));
}

async function viaMicrosoft(texts, target, cfg) {
	const headers = { 'Ocp-Apim-Subscription-Key': cfg.translateApiKey };
	if (cfg.translateRegion) {
		headers['Ocp-Apim-Subscription-Region'] = cfg.translateRegion;
	}
	const url = `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&textType=plain&to=${target}`;
	const res = await postJson(url, texts.map(Text => ({ Text })), headers);
	checkLength(res, texts);
	return res.map(r => String(r && r.translations && r.translations[0] && r.translations[0].text || ''));
}

async function viaDeepl(texts, target, cfg) {
	// keys of the free plan end with ":fx" and use another host
	const base = cfg.translateApiKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
	const res = await postJson(`${base}/v2/translate`, {
		text: texts, target_lang: target === 'he' ? 'HE' : 'EN-US', preserve_formatting: true,
	}, { Authorization: `DeepL-Auth-Key ${cfg.translateApiKey}` });
	const list = res && res.translations;
	checkLength(list, texts);
	return list.map(t => String(t && t.text || ''));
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
	checkLength(out, texts);
	return out.map(s => String(s || ''));
}

const PROVIDERS = {
	google: viaGoogle,
	microsoft: viaMicrosoft,
	deepl: viaDeepl,
	libretranslate: viaLibre,
	ai: (texts, target, cfg) => ai.translateBatch(texts, target, cfg),
};

// the AI engine answers more slowly and has to return everything in one JSON answer: smaller batches
function limitsFor(cfg) {
	return cfg.translateProvider === 'ai' ? { segments: 25, chars: 5000 } : { segments: 50, chars: 12000 };
}

function* batches(list, limits) {
	let batch = [];
	let chars = 0;
	for (const s of list) {
		if (batch.length && (batch.length >= limits.segments || chars + s.length > limits.chars)) {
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

async function callProvider(missing, target, cfg) {
	if (cfg.translateProvider !== 'ai') {
		// the AI engine counts its own characters against the AI limit
		await reserve(USAGE_KEY, missing.reduce((n, s) => n + s.length, 0), cfg.translateMonthlyChars);
	}
	const out = [];
	for (const batch of batches(missing, limitsFor(cfg))) {
		// eslint-disable-next-line no-await-in-loop
		out.push(...await PROVIDERS[cfg.translateProvider](batch, target, cfg));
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
	TARGETS, TranslateError, isEnabled, isFeatureOn, alreadyIn, splitText, translateTexts,
};
