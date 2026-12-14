'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install, mockFetch, response } = require('./helpers');

const env = install({ settings: {} });
const settings = require('../lib/settings');
const ai = require('../lib/ai');
const tr = require('../lib/translate');

const cfg = o => settings.normalize({ aiEnabled: true, ...o });
function use(raw) {
	env.modules['./src/meta'].settings.get = async () => raw;
	settings.invalidate();
}

test('AI engine: when it counts as configured / enabled', () => {
	assert.equal(ai.isConfigured(cfg({})), false);
	assert.equal(ai.isConfigured(cfg({ aiProvider: 'anthropic' })), false, 'needs a key');
	assert.equal(ai.isConfigured(cfg({ aiProvider: 'anthropic', aiApiKey: 'k' })), true, 'default model is used');
	assert.equal(ai.isConfigured(cfg({ aiProvider: 'compatible', aiBaseUrl: 'http://localhost:11434/v1' })), false, 'needs a model');
	assert.equal(ai.isConfigured(cfg({ aiProvider: 'compatible', aiBaseUrl: 'http://localhost:11434/v1', aiModel: 'llama3' })), true, 'a local server needs no key');
	assert.equal(ai.isEnabled(settings.normalize({ aiEnabled: false, aiProvider: 'openai', aiApiKey: 'k' })), false, 'switched off in the settings');
	assert.equal(ai.isEnabled(settings.normalize({ aiEnabled: 'on', aiProvider: 'openai', aiApiKey: 'k' })), true);
});

test('language names come from the reader\'s language code', () => {
	assert.equal(ai.languageName('he'), 'Hebrew');
	assert.equal(ai.languageName('en-GB'), 'British English');
	assert.equal(ai.languageName('fr'), 'French');
	assert.equal(ai.languageName('not a language!!'), 'English');
	assert.equal(ai.normalizeLang('pt_BR'), 'pt-BR');
	assert.equal(ai.normalizeLang('<script>'), 'en');
});

test('Anthropic request and answer', async () => {
	const calls = mockFetch(() => response(200, { content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] }));
	const out = await ai.complete({ system: 'SYS', prompt: 'P', maxTokens: 123 }, cfg({ aiProvider: 'anthropic', aiApiKey: 'KEY1', aiModel: 'my-model' }));
	assert.equal(out, 'Hello world');
	assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
	assert.equal(calls[0].headers['x-api-key'], 'KEY1');
	assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');
	const body = JSON.parse(calls[0].opts.body);
	assert.deepEqual(body, { model: 'my-model', max_tokens: 123, system: 'SYS', messages: [{ role: 'user', content: 'P' }] });
});

test('OpenAI and OpenAI-compatible request and answer', async () => {
	let calls = mockFetch(() => response(200, { choices: [{ message: { content: ' answer ' } }] }));
	assert.equal(await ai.complete({ system: 'S', prompt: 'P', maxTokens: 50 }, cfg({ aiProvider: 'openai', aiApiKey: 'OK' })), 'answer');
	assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
	assert.equal(calls[0].headers.Authorization, 'Bearer OK');
	let body = JSON.parse(calls[0].opts.body);
	assert.equal(body.max_completion_tokens, 50);
	assert.equal(body.max_tokens, undefined);
	assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);

	calls = mockFetch(() => response(200, { choices: [{ message: { content: 'ok' } }] }));
	await ai.complete({ system: 'S', prompt: 'P', maxTokens: 50 }, cfg({ aiProvider: 'compatible', aiBaseUrl: 'http://localhost:11434/v1/', aiModel: 'llama3' }));
	assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions');
	assert.equal(calls[0].headers.Authorization, undefined, 'no key, no header');
	body = JSON.parse(calls[0].opts.body);
	assert.equal(body.max_tokens, 50);
	assert.equal(body.model, 'llama3');
});

test('Gemini request and answer (the key travels in a header, not in the URL)', async () => {
	const calls = mockFetch(() => response(200, { candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] } }] }));
	assert.equal(await ai.complete({ system: 'S', prompt: 'P' }, cfg({ aiProvider: 'gemini', aiApiKey: 'GK', aiModel: 'gem-1' })), 'ab');
	assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gem-1:generateContent');
	assert.equal(calls[0].headers['x-goog-api-key'], 'GK');
	assert.ok(!calls[0].url.includes('GK'));
	const body = JSON.parse(calls[0].opts.body);
	assert.equal(body.systemInstruction.parts[0].text, 'S');
	assert.equal(body.contents[0].parts[0].text, 'P');
});

test('AI engine: disabled, empty answers, HTTP errors, monthly limit', async () => {
	await assert.rejects(() => ai.complete({ system: 'S', prompt: 'P' }, cfg({})), e => e.code === 'disabled');
	const c = cfg({ aiProvider: 'anthropic', aiApiKey: 'K' });
	mockFetch(() => response(200, { content: [] }));
	await assert.rejects(() => ai.complete({ system: 'S', prompt: 'P' }, c), e => e.code === 'bad_response');
	mockFetch(() => response(401, {}));
	await assert.rejects(() => ai.complete({ system: 'S', prompt: 'P' }, c), e => e.code === 'http');

	await env.db.delete('repoview:ai:usage');
	const calls = mockFetch(() => response(200, { content: [{ type: 'text', text: 'x' }] }));
	const limited = { ...c, aiMonthlyChars: 10 };
	await assert.rejects(() => ai.complete({ system: 'SYSTEM PROMPT', prompt: 'A LONG PROMPT' }, limited), e => e.code === 'limit');
	assert.equal(calls.length, 0);
});

/* ---------- more translation engines ---------- */

const base = { translateEnabled: true, translateMonthlyChars: '0' };

test('translation needs the on/off switch and a finished setup', () => {
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateEnabled: false, translateProvider: 'google', translateApiKey: 'k' })), false);
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'google' })), false, 'no key yet');
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'microsoft', translateApiKey: 'k' })), true);
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'deepl', translateApiKey: 'k:fx' })), true);
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'libretranslate', libreUrl: 'https://lt.test' })), true);
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'ai' })), false, 'the AI engine is not set up');
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'ai', aiProvider: 'openai', aiApiKey: 'k' })), true);
	assert.equal(tr.isEnabled(settings.normalize({ ...base, translateProvider: 'bing', translateApiKey: 'k' })), false);
});

test('Microsoft Translator request/response', async () => {
	use({ ...base, translateProvider: 'microsoft', translateApiKey: 'MK', translateRegion: 'westeurope' });
	const calls = mockFetch(call => response(200, JSON.parse(call.opts.body).map(x => ({ translations: [{ text: `<${x.Text}>`, to: 'he' }] }))));
	const out = await tr.translateTexts(['Le bouton ne marche pas'], 'he');
	assert.equal(out[0], '<Le bouton ne marche pas>');
	assert.equal(calls[0].url, 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&textType=plain&to=he');
	assert.equal(calls[0].headers['Ocp-Apim-Subscription-Key'], 'MK');
	assert.equal(calls[0].headers['Ocp-Apim-Subscription-Region'], 'westeurope');
	assert.deepEqual(JSON.parse(calls[0].opts.body), [{ Text: 'Le bouton ne marche pas' }]);
});

test('DeepL request/response: free and paid hosts, Hebrew and English targets', async () => {
	use({ ...base, translateProvider: 'deepl', translateApiKey: 'abc:fx' });
	let calls = mockFetch(call => response(200, { translations: JSON.parse(call.opts.body).text.map(t => ({ text: `(${t})` })) }));
	assert.equal((await tr.translateTexts(['Hola amigos, esto falla'], 'he'))[0], '(Hola amigos, esto falla)');
	assert.equal(calls[0].url, 'https://api-free.deepl.com/v2/translate');
	assert.equal(calls[0].headers.Authorization, 'DeepL-Auth-Key abc:fx');
	assert.equal(JSON.parse(calls[0].opts.body).target_lang, 'HE');

	use({ ...base, translateProvider: 'deepl', translateApiKey: 'paidkey' });
	calls = mockFetch(call => response(200, { translations: JSON.parse(call.opts.body).text.map(t => ({ text: t })) }));
	await tr.translateTexts(['Hola amigos, esto falla mucho'], 'en');
	assert.equal(calls[0].url, 'https://api.deepl.com/v2/translate');
	assert.equal(JSON.parse(calls[0].opts.body).target_lang, 'EN-US');
});

test('translation through the AI engine: JSON in, JSON out, strict checks', async () => {
	await env.db.delete('repoview:ai:usage');
	use({ ...base, translateProvider: 'ai', aiProvider: 'anthropic', aiApiKey: 'AK', aiMonthlyChars: '0' });
	let calls = mockFetch((call) => {
		const texts = JSON.parse(JSON.parse(call.opts.body).messages[0].content);
		return response(200, { content: [{ type: 'text', text: `\`\`\`json\n${JSON.stringify(texts.map(t => `[he]${t}`))}\n\`\`\`` }] });
	});
	const out = await tr.translateTexts(['Una frase de prueba para traducir', 'Otra frase distinta aqui'], 'he');
	assert.deepEqual(out, ['[he]Una frase de prueba para traducir', '[he]Otra frase distinta aqui']);
	assert.equal(calls.length, 1);
	assert.ok(JSON.parse(calls[0].opts.body).system.includes('Hebrew'));

	mockFetch(() => response(200, { content: [{ type: 'text', text: '["only one"]' }] }));
	await assert.rejects(() => tr.translateTexts(['Primera frase nueva aqui', 'Segunda frase nueva aqui'], 'he'), e => e.code === 'bad_response');
	mockFetch(() => response(200, { content: [{ type: 'text', text: 'I cannot do that' }] }));
	await assert.rejects(() => tr.translateTexts(['Tercera frase nueva aqui'], 'he'), e => e.code === 'bad_response');
});
