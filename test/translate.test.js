'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install, mockFetch, response } = require('./helpers');

const env = install({ settings: {} });
const settings = require('../lib/settings');
const tr = require('../lib/translate');

function use(cfg) {
	env.modules['./src/meta'].settings.get = async () => cfg;
	settings.invalidate();
}

const GOOGLE = { translateEnabled: true, translateProvider: 'google', translateApiKey: 'KEY-123', translateMonthlyChars: '100000' };

// a fake service: marks every piece so we can see exactly what was sent
function google(call) {
	const body = JSON.parse(call.opts.body);
	return response(200, { data: { translations: body.q.map(q => ({ translatedText: `[${body.target}]${q}`, detectedSourceLanguage: 'fr' })) } });
}

test('settings are normalised (the key and URL are sanitised)', () => {
	const n = settings.normalize({
		translateProvider: 'evil', translateApiKey: 'ab c$d', libreUrl: 'ftp://x', translateMonthlyChars: '-5',
	});
	assert.equal(n.translateProvider, '');
	assert.equal(n.translateApiKey, 'abcd');
	assert.equal(n.libreUrl, '');
	assert.equal(n.translateMonthlyChars, 0);
	const m = settings.normalize({ translateProvider: 'libretranslate', libreUrl: 'https://lt.example.com/api/', translateMonthlyChars: 'x' });
	assert.equal(m.libreUrl, 'https://lt.example.com/api');
	assert.equal(m.translateMonthlyChars, 200000);
	assert.equal(settings.normalize({ libreUrl: 'https://u:p@lt.example.com' }).libreUrl, '');
});

test('alreadyIn: only text that is clearly in the target language is skipped', () => {
	assert.equal(tr.alreadyIn('\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd \u05d6\u05d5 \u05d1\u05e2\u05d9\u05d4', 'he'), true);
	assert.equal(tr.alreadyIn('The login button does not work on Safari', 'he'), false);
	assert.equal(tr.alreadyIn('The login button does not work on Safari', 'en'), true);
	assert.equal(tr.alreadyIn('Le bouton de connexion ne fonctionne pas', 'en'), false);
	assert.equal(tr.alreadyIn('Mot de passe', 'en'), false, 'short Latin text is left to the service');
	assert.equal(tr.alreadyIn('\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd', 'en'), false);
	assert.equal(tr.alreadyIn('12345 !!!', 'en'), true, 'nothing to translate');
	assert.equal(tr.alreadyIn('', 'he'), true);
});

test('splitText protects code, links and issue numbers', () => {
	const parts = tr.splitText('Fix `foo()` see https://x.test/a?b=1 and #12, org/repo#7\n```js\nlet a = 1;\n```\ndone');
	assert.deepEqual(parts.filter(p => !p.prose).map(p => p.text), ['`foo()`', 'https://x.test/a?b=1', '#12', 'org/repo#7', '```js\nlet a = 1;\n```']);
	assert.equal(parts.map(p => p.text).join(''), 'Fix `foo()` see https://x.test/a?b=1 and #12, org/repo#7\n```js\nlet a = 1;\n```\ndone');
});

test('translates only prose, keeps code/links/numbers, skips text already in the target language, and caches', async () => {
	use(GOOGLE);
	const calls = mockFetch(google);
	const he = '\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd \u05d6\u05d5 \u05d1\u05e2\u05d9\u05d4';
	const out = await tr.translateTexts(['Le bouton `foo()` ne marche pas, voir https://x.test/a #12', he, ''], 'he');

	assert.equal(calls.length, 1);
	assert.ok(calls[0].url.startsWith('https://translation.googleapis.com/language/translate/v2?key=KEY-123'));
	const sent = JSON.parse(calls[0].opts.body);
	assert.equal(sent.target, 'he');
	assert.equal(sent.format, 'text');
	assert.deepEqual(sent.q, ['Le bouton', 'ne marche pas, voir'], 'only the prose pieces were sent');
	assert.equal(out[0], '[he]Le bouton `foo()` [he]ne marche pas, voir https://x.test/a #12');
	assert.equal(out[1], he, 'Hebrew is not sent to be translated into Hebrew');
	assert.equal(out[2], '');

	// second time: everything comes from the saved translations
	const calls2 = mockFetch(() => { throw new Error('must not be called'); });
	const again = await tr.translateTexts(['Le bouton `foo()` ne marche pas, voir https://x.test/a #12'], 'he');
	assert.equal(calls2.length, 0);
	assert.equal(again[0], out[0]);

	// a different target language is cached separately
	const calls3 = mockFetch(google);
	await tr.translateTexts(['Le bouton'], 'en');
	assert.equal(calls3.length, 1);
	assert.equal(JSON.parse(calls3[0].opts.body).target, 'en');
});

test('LibreTranslate: array request/response, optional key, configured address', async () => {
	use({ translateEnabled: true, translateProvider: 'libretranslate', libreUrl: 'https://lt.example.com', translateApiKey: 'LK', translateMonthlyChars: '0' });
	const calls = mockFetch((call) => {
		const body = JSON.parse(call.opts.body);
		return response(200, { translatedText: body.q.map(q => `<${q}>`) });
	});
	const out = await tr.translateTexts(['Hola amigo, esto no funciona'], 'en');
	assert.equal(calls[0].url, 'https://lt.example.com/translate');
	const body = JSON.parse(calls[0].opts.body);
	assert.equal(body.source, 'auto');
	assert.equal(body.api_key, 'LK');
	assert.equal(out[0], '<Hola amigo, esto no funciona>');
});

test('monthly budget stops sending to the service', async () => {
	await env.db.delete('repoview:translate:usage'); // earlier tests already counted characters this month
	use({ ...GOOGLE, translateMonthlyChars: '20' });
	const calls = mockFetch(google);
	await assert.rejects(() => tr.translateTexts(['Este texto es demasiado largo para el limite'], 'en'), e => e.code === 'limit');
	assert.equal(calls.length, 0);
	await tr.translateTexts(['Hola'], 'en'); // 4 chars: fits
	assert.equal(calls.length, 1);
});

test('failures are reported and nothing wrong is saved', async () => {
	use(GOOGLE);
	mockFetch(() => response(500, {}));
	await assert.rejects(() => tr.translateTexts(['Una frase nueva sin traducir'], 'en'), e => e.code === 'http');
	mockFetch(() => { throw new Error('ECONNRESET with ?key=KEY-123'); });
	await assert.rejects(() => tr.translateTexts(['Una frase nueva sin traducir'], 'en'), (e) => {
		assert.equal(e.code, 'network');
		assert.ok(!e.message.includes('KEY-123'), 'the key never appears in errors');
		return true;
	});
	mockFetch(() => response(200, { data: { translations: [] } }));
	await assert.rejects(() => tr.translateTexts(['Una frase nueva sin traducir'], 'en'), e => e.code === 'bad_response');
	const calls = mockFetch(google); // the failed attempts were not cached
	const out = await tr.translateTexts(['Una frase nueva sin traducir'], 'en');
	assert.equal(calls.length, 1);
	assert.equal(out[0], '[en]Una frase nueva sin traducir');
});

test('disabled or unknown target', async () => {
	use({ translateProvider: '' });
	await assert.rejects(() => tr.translateTexts(['x y z'], 'en'), e => e.code === 'disabled');
	use({ translateEnabled: true, translateProvider: 'google', translateApiKey: '' });
	await assert.rejects(() => tr.translateTexts(['x y z'], 'en'), e => e.code === 'disabled');
	use(GOOGLE);
	await assert.rejects(() => tr.translateTexts(['x y z'], 'fr'), e => e.code === 'bad_target');
});

test('large requests are split into batches', async () => {
	use(GOOGLE);
	const texts = Array.from({ length: 120 }, (_, i) => `Frase numero ${i} sin traducir`);
	const calls = mockFetch(google);
	const out = await tr.translateTexts(texts, 'he');
	assert.equal(out.length, 120);
	assert.ok(calls.length >= 3, `expected batches of at most 50, got ${calls.length} requests`);
	calls.forEach(c => assert.ok(JSON.parse(c.opts.body).q.length <= 50));
});
