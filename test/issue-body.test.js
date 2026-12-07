'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install, mockFetch, response } = require('./helpers');

install({ settings: {} });
const store = require('../lib/store');
const sync = require('../lib/sync');
const github = require('../lib/github');
const { cleanBody, normalizeIssue } = require('../lib/classify');
const { parseRepoKey } = require('../lib/validate');

const RL = { 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };

test('cleanBody keeps the text, drops template comments, normalises newlines and caps the size', () => {
	assert.equal(cleanBody('<!-- template -->Hello\r\n\r\n\r\n\r\nWorld  '), 'Hello\n\nWorld');
	assert.equal(cleanBody(''), '');
	assert.equal(cleanBody(null), '');
	assert.equal(cleanBody('```js\ncode()\n```'), '```js\ncode()\n```', 'code blocks are kept (shown as plain text)');
	const long = cleanBody('x'.repeat(5000));
	assert.equal(Array.from(long).length, 4001);
	assert.ok(long.endsWith('\u2026'));
	assert.equal(cleanBody('\u05e9'.repeat(10), 5), '\u05e9'.repeat(5) + '\u2026');
});

test('normalizeIssue stores a body (empty string when there is none)', () => {
	assert.equal(normalizeIssue({ number: 1, body: 'Hi' }).body, 'Hi');
	assert.equal(normalizeIssue({ number: 1 }).body, '');
});

function handler(call) {
	const u = new URL(call.url);
	const inm = call.headers['If-None-Match'];
	if (u.pathname === '/repos/octo/hello') {
		return response(200, {
			full_name: 'octo/hello', name: 'hello', owner: { login: 'octo' }, description: '', html_url: 'https://github.com/octo/hello',
			pushed_at: '2026-12-01T10:00:00Z', private: false, visibility: 'public', archived: false, stargazers_count: 0,
		}, { ...RL, etag: '"r1"' });
	}
	if (u.pathname.endsWith('/releases/latest')) {
		return response(404, {}, RL);
	}
	if (u.pathname.endsWith('/issues')) {
		if (u.searchParams.get('state') === 'closed') {
			return response(200, [], RL);
		}
		if (inm === '"open1"') {
			return response(304, null, RL);
		}
		return response(200, [{
			number: 1, title: 'T', body: 'Full text of the issue', state: 'open', html_url: 'https://github.com/octo/hello/issues/1',
			created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z', labels: [],
		}], { ...RL, etag: '"open1"' });
	}
	return response(500, {}, RL);
}

test('a cache written by an older version (no bodies) is refreshed even when GitHub answers "not modified"', async () => {
	github.resetRateLimit();
	await store.ensureRepo(parseRepoKey('octo/hello'));
	mockFetch(handler);
	await sync.syncRepo('octo/hello', { force: true });
	assert.equal((await store.getIssues('octo/hello')).open[0].body, 'Full text of the issue');

	// simulate what an older version stored: same issues, no body field
	const cur = await store.getIssues('octo/hello');
	await store.saveIssues('octo/hello', { open: cur.open.map(({ body, ...rest }) => rest), closed: [] });
	assert.equal((await store.getIssues('octo/hello')).open[0].body, undefined);

	const calls = mockFetch(handler);
	await sync.syncRepo('octo/hello'); // normal (non-forced) sync
	assert.equal(calls.filter(c => c.url.includes('/issues') && c.headers['If-None-Match']).length, 0, 'no conditional request while bodies are missing');
	assert.equal((await store.getIssues('octo/hello')).open[0].body, 'Full text of the issue');

	// once bodies exist, normal syncs are conditional again
	const calls2 = mockFetch(handler);
	await sync.syncRepo('octo/hello');
	assert.ok(calls2.some(c => c.url.includes('/issues') && c.headers['If-None-Match'] === '"open1"'));
});
