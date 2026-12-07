'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install, mockFetch, response } = require('./helpers');

const env = install({ settings: { syncIntervalMinutes: '30', maxPages: '2' } });
const store = require('../lib/store');
const sync = require('../lib/sync');
const github = require('../lib/github');
const { parseRepoKey } = require('../lib/validate');

const API = 'https://api.github.com/repos/octo/hello';
const RL = { 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };

function repoPayload(extra = {}) {
	return {
		full_name: 'octo/hello', name: 'hello', owner: { login: 'octo' }, description: 'A test project',
		html_url: 'https://github.com/octo/hello', pushed_at: '2026-12-01T10:00:00Z', private: false,
		visibility: 'public', archived: false, stargazers_count: 3, ...extra,
	};
}

function issue(n, state, extra = {}) {
	return {
		number: n, title: `Issue ${n}`, body: `Body of **issue ${n}**`, state,
		html_url: `https://github.com/octo/hello/issues/${n}`,
		created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z',
		closed_at: state === 'closed' ? '2026-11-03T00:00:00Z' : null, labels: [], ...extra,
	};
}

function standardHandler(state) {
	return (call) => {
		const u = new URL(call.url);
		const inm = call.headers['If-None-Match'];
		if (u.pathname === '/repos/octo/hello') {
			return inm === '"r1"' ? response(304, null, RL) : response(200, repoPayload(), { ...RL, etag: '"r1"' });
		}
		if (u.pathname === '/repos/octo/hello/releases/latest') {
			return state.release ?
				response(200, { tag_name: state.release, name: 'Rel', html_url: 'https://github.com/octo/hello/releases/tag/x', published_at: '2026-11-20T00:00:00Z' }, RL) :
				response(404, {}, RL);
		}
		if (u.pathname === '/repos/octo/hello/issues') {
			const st = u.searchParams.get('state');
			const list = st === 'open' ? state.open : state.closed;
			if (inm === `"${st}1"` && !state.changed) {
				return response(304, null, RL);
			}
			return response(200, list, { ...RL, etag: `"${st}1"` });
		}
		return response(500, {}, RL);
	};
}

test.beforeEach(() => github.resetRateLimit());

test('first sync fills the cache: repo, release, issues (PRs dropped), closed reasons', async () => {
	const state = {
		release: 'v1.0.0',
		open: [issue(1, 'open'), issue(2, 'open', { pull_request: { url: 'x' } }), issue(3, 'open')],
		closed: [
			issue(4, 'closed', { state_reason: 'completed' }),
			issue(5, 'closed', { state_reason: 'not_planned' }),
			issue(6, 'closed', { state_reason: 'duplicate' }),
			issue(7, 'closed', { state_reason: null }),
			issue(8, 'closed', { state_reason: 'completed', pull_request: { url: 'x' } }),
		],
	};
	const calls = mockFetch(standardHandler(state));
	await store.ensureRepo(parseRepoKey('octo/hello'));

	const res = await sync.syncRepo('octo/hello');
	assert.equal(res.status, 'ok');

	const rec = await store.getRepo('octo/hello');
	assert.equal(rec.syncStatus, 'ok');
	assert.equal(typeof rec.lastSync, 'number');
	assert.ok(rec.lastSync > 0);
	assert.equal(rec.fullName, 'octo/hello');
	assert.equal(rec.description, 'A test project');
	assert.equal(rec.pushedAt, Date.parse('2026-12-01T10:00:00Z'));
	assert.equal(rec.release.tag, 'v1.0.0');
	assert.equal(rec.etagRepo, '"r1"');

	const issues = await store.getIssues('octo/hello');
	assert.deepEqual(issues.open.map(i => i.number), [1, 3]);
	assert.deepEqual(issues.closed.map(i => [i.number, i.reason]), [[4, 'fixed'], [5, 'wontfix'], [6, 'duplicate'], [7, 'other']]);
	assert.equal(issues.open[0].summary, 'Body of issue 1');

	// requests: only constructed api.github.com URLs, no token header configured
	assert.ok(calls.length >= 4);
	for (const c of calls) {
		assert.ok(c.url.startsWith('https://api.github.com/repos/octo/hello'), c.url);
		assert.equal(c.opts.redirect, 'manual');
		assert.equal(c.headers.Authorization, undefined);
	}
	assert.equal(env.fired.length, 0, 'no change hook on the very first sync');
});

test('second sync uses ETags (304) and keeps the cached issues', async () => {
	const state = { release: 'v1.0.0', open: [issue(1, 'open')], closed: [issue(4, 'closed', { state_reason: 'completed' })] };
	const calls = mockFetch(standardHandler(state));
	await sync.syncRepo('octo/hello');
	const cond = calls.filter(c => c.headers['If-None-Match']);
	assert.equal(cond.length, 3, 'repo, open and closed pages are conditional');
	const issues = await store.getIssues('octo/hello');
	assert.deepEqual(issues.open.map(i => i.number), [1, 3], 'cached open issues were kept');
	assert.equal((await store.getRepo('octo/hello')).syncStatus, 'ok');
});

test('force refresh bypasses ETags', async () => {
	const state = { release: 'v1.0.0', open: [issue(1, 'open')], closed: [issue(4, 'closed', { state_reason: 'completed' })] };
	const calls = mockFetch(standardHandler(state));
	await sync.syncRepo('octo/hello', { force: true });
	assert.equal(calls.filter(c => c.headers['If-None-Match']).length, 0);
	assert.deepEqual((await store.getIssues('octo/hello')).open.map(i => i.number), [1]);
});

test('later changes fire action:repoview.changed (hook for future notifications)', async () => {
	env.fired.length = 0;
	const state = {
		changed: true,
		release: 'v1.1.0',
		open: [issue(9, 'open')],
		closed: [issue(1, 'closed', { state_reason: 'completed' }), issue(4, 'closed', { state_reason: 'completed' })],
	};
	mockFetch(standardHandler(state));
	await sync.syncRepo('octo/hello', { force: true });
	assert.equal(env.fired.length, 1);
	const { name, payload } = env.fired[0];
	assert.equal(name, 'action:repoview.changed');
	assert.deepEqual(payload.openedIssues.map(i => i.number), [9]);
	assert.deepEqual(payload.resolvedIssues.map(i => i.number), [1]);
	assert.equal(payload.newRelease.tag, 'v1.1.0');
});

test('a repo without releases is fine', async () => {
	await store.ensureRepo(parseRepoKey('octo/hello'));
	mockFetch(standardHandler({ release: null, open: [], closed: [] }));
	await sync.syncRepo('octo/hello', { force: true });
	assert.equal((await store.getRepo('octo/hello')).release, null);
});

test('rate limit: status recorded, cache untouched, no more requests until reset', async () => {
	const before = await store.getIssues('octo/hello');
	const reset = Math.floor(Date.now() / 1000) + 600;
	const calls = mockFetch(() => response(403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }));
	const res = await sync.syncRepo('octo/hello', { force: true });
	assert.equal(res.status, 'rate_limited');
	const rec = await store.getRepo('octo/hello');
	assert.equal(rec.syncStatus, 'rate_limited');
	assert.equal(rec.nextRetry, reset * 1000);
	assert.deepEqual(await store.getIssues('octo/hello'), before);
	assert.ok(rec.lastSync > 0, 'last good sync time is kept');

	const n = calls.length;
	assert.equal((await sync.syncRepo('octo/hello', { force: true })).status, 'rate_limited');
	assert.equal(calls.length, n, 'no request is sent while rate limited');
	assert.equal(sync.isDue(rec, Date.now(), 60000), false);
});

test('network errors are recorded and keep the cached data', async () => {
	const before = await store.getIssues('octo/hello');
	mockFetch(() => { throw new Error('ECONNRESET'); });
	const res = await sync.syncRepo('octo/hello', { force: true });
	assert.equal(res.status, 'error');
	const rec = await store.getRepo('octo/hello');
	assert.match(rec.syncError, /network/);
	assert.deepEqual(await store.getIssues('octo/hello'), before);
});

test('private repositories are never stored, even when the API returns them', async () => {
	await store.ensureRepo(parseRepoKey('secret/stuff'));
	mockFetch(() => response(200, repoPayload({ full_name: 'secret/stuff', private: true, visibility: 'private' }), RL));
	const res = await sync.syncRepo('secret/stuff');
	assert.equal(res.status, 'not_found');
	const rec = await store.getRepo('secret/stuff');
	assert.equal(rec.lastSync, 0);
	assert.equal(rec.description, '');
	assert.deepEqual(await store.getIssues('secret/stuff'), { open: [], closed: [] });
});

test('redirects: followed only inside https://api.github.com', async () => {
	await store.ensureRepo(parseRepoKey('old/name'));
	for (const location of ['https://evil.example/steal', 'http://api.github.com/x', 'https://api.github.com.evil.example/x']) {
		const calls = mockFetch((call) => {
			// if the plugin ever followed the redirect it would get a perfectly valid answer
			if (call.url !== 'https://api.github.com/repos/old/name') {
				return response(200, repoPayload(), RL);
			}
			return response(301, null, { location });
		});
		assert.equal((await sync.syncRepo('old/name', { force: true })).status, 'error', location);
		assert.match((await store.getRepo('old/name')).syncError, /bad_redirect/, location);
		assert.deepEqual(calls.map(c => c.url), ['https://api.github.com/repos/old/name'], `${location} was not requested`);
	}

	// a legitimate rename redirect stays on api.github.com
	const seen = [];
	mockFetch((call) => {
		seen.push(call.url);
		if (call.url === 'https://api.github.com/repos/old/name') {
			return response(301, null, { location: 'https://api.github.com/repositories/123' });
		}
		if (call.url === 'https://api.github.com/repositories/123') {
			return response(200, repoPayload({ full_name: 'new/name', name: 'name', owner: { login: 'new' }, html_url: 'https://github.com/new/name' }), RL);
		}
		return response(404, {}, RL); // no release / no issues endpoints in this fake
	});
	await sync.syncRepo('old/name', { force: true });
	assert.ok(seen.includes('https://api.github.com/repositories/123'));
});

test('404 from GitHub marks the repo not_found', async () => {
	await store.ensureRepo(parseRepoKey('gone/repo'));
	mockFetch(() => response(404, {}, RL));
	assert.equal((await sync.syncRepo('gone/repo')).status, 'not_found');
});

test('pagination follows full pages up to maxPages and drops pull requests', async () => {
	await store.ensureRepo(parseRepoKey('big/repo'));
	const page = (start, n) => Array.from({ length: n }, (_, i) => issue(start + i, 'open'));
	const calls = mockFetch((call) => {
		const u = new URL(call.url);
		if (u.pathname === '/repos/big/repo') {
			return response(200, repoPayload({ full_name: 'big/repo', name: 'repo', html_url: 'https://github.com/big/repo' }), RL);
		}
		if (u.pathname.endsWith('/releases/latest')) {
			return response(404, {}, RL);
		}
		if (u.searchParams.get('state') === 'closed') {
			return response(200, [], RL);
		}
		const p = Number(u.searchParams.get('page'));
		return response(200, p === 1 ? page(1, 100) : p === 2 ? page(101, 100) : page(201, 50), RL);
	});
	await sync.syncRepo('big/repo');
	const issues = await store.getIssues('big/repo');
	assert.equal(issues.open.length, 200, 'stops at maxPages (2)');
	assert.equal(calls.filter(c => c.url.includes('state=open')).length, 2);
});

test('concurrent syncs of the same repo share one run', async () => {
	await store.ensureRepo(parseRepoKey('octo/hello'));
	const calls = mockFetch(standardHandler({ release: null, open: [], closed: [] }));
	const [a, b] = await Promise.all([sync.syncRepo('octo/hello', { force: true }), sync.syncRepo('octo/hello', { force: true })]);
	assert.deepEqual(a, b);
	assert.equal(calls.filter(c => c.url.endsWith('/repos/octo/hello')).length, 1);
});

test('a configured token is sent to GitHub only', async () => {
	const e2 = install({ settings: { githubToken: 'ghp_abc-123 \n' } });
	assert.ok(e2);
	// fresh settings cache via a fresh module graph
	for (const k of Object.keys(require.cache)) {
		if (k.includes('/lib/')) {
			delete require.cache[k];
		}
	}
	const gh = require('../lib/github');
	const calls = mockFetch(() => response(200, repoPayload(), RL));
	await gh.getRepo(parseRepoKey('octo/hello'));
	assert.equal(calls[0].headers.Authorization, 'Bearer ghp_abc-123');
});
