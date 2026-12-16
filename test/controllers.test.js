'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install, mockFetch, response } = require('./helpers');

const env = install({ settings: {} });

// NodeBB modules used by access.js / controllers.js
const api = { calls: [] };
Object.assign(env.modules, {
	'./src/user': { isAdminOrGlobalMod: async () => false, isAdministrator: async () => false },
	'./src/groups': { isMemberOfAny: async () => false },
	'./src/posts': { getPostsFields: async pids => pids.map(() => ({ uid: 7 })) },
	'./src/privileges': { posts: { filter: async (priv, pids) => pids } },
	'./src/controllers/helpers': {
		formatApiResponse: async (status, res, payload) => {
			api.calls.push({ status, payload });
		},
	},
});

const store = require('../lib/store');
const settings = require('../lib/settings');
const controllers = require('../lib/controllers');
const { parseRepoKey } = require('../lib/validate');

function use(cfg) {
	env.modules['./src/meta'].settings.get = async () => cfg;
	settings.invalidate();
}

const issue = (number, state, extra = {}) => ({
	number, title: `Issue ${number}`, summary: `Summary ${number}`, body: `Full body ${number}`, url: `https://github.com/octo/hello/issues/${number}`,
	state, createdAt: 1000, updatedAt: 2000, closedAt: state === 'closed' ? 3000 + number : 0, comments: 0, labels: ['bug'], ...extra,
});

async function last(fn, req) {
	api.calls.length = 0;
	await fn({ params: { owner: 'octo', repo: 'hello' }, uid: 7, body: {}, ...req }, {});
	return api.calls[api.calls.length - 1];
}

test.before(async () => {
	await store.ensureRepo(parseRepoKey('octo/hello'));
	await store.saveRepo('octo/hello', { description: 'Le bouton ne marche pas sur Safari', lastSync: Date.now(), syncStatus: 'ok' });
	await store.saveIssues('octo/hello', {
		open: [issue(1, 'open')],
		closed: [
			issue(2, 'closed', { reason: 'fixed' }),
			issue(3, 'closed', { reason: 'wontfix' }),
			issue(4, 'closed', { reason: 'duplicate' }),
			issue(5, 'closed', { reason: 'other' }),
		],
	});
	await store.syncPostLinks(10, ['octo/hello']);
});

test('project payload: open issues have no body; closed ones are split into resolved / declined', async () => {
	use({ translateProvider: '' });
	const r = await last(controllers.getProject);
	assert.equal(r.status, 200);
	const p = r.payload;
	assert.deepEqual(p.open.map(i => i.number), [1]);
	assert.equal(p.open[0].body, undefined, 'bodies are served by the issue endpoint only');
	assert.deepEqual(p.resolved.map(i => i.number).sort(), [2, 5]);
	assert.deepEqual(p.declined.map(i => [i.number, i.reason]).sort(), [[3, 'wontfix'], [4, 'duplicate']]);
	assert.deepEqual(p.translate, { enabled: false, languages: ['en', 'he'] });
	assert.equal(p.canManage, true, 'the author of a post that embeds the project can manage it');
});

test('a manual item attached to a closed issue replaces it (also in the declined list)', async () => {
	use({ translateProvider: '' });
	await store.addManual('octo/hello', {
		title: 'Decided', description: '', link: '', issueNumber: 3, date: 5000, uid: 7,
	});
	const p = (await last(controllers.getProject)).payload;
	assert.deepEqual(p.declined.map(i => i.number), [4]);
	assert.ok(p.resolved.some(i => i.type === 'manual' && i.issueNumber === 3));
});

test('issue endpoint returns the full text, or 404', async () => {
	const ok = await last(controllers.getIssue, { params: { owner: 'octo', repo: 'hello', number: '3' } });
	assert.equal(ok.status, 200);
	assert.equal(ok.payload.body, 'Full body 3');
	assert.equal(ok.payload.reason, 'wontfix');
	const missing = await last(controllers.getIssue, { params: { owner: 'octo', repo: 'hello', number: '99' } });
	assert.equal(missing.status, 404);
	const bad = await last(controllers.getIssue, { params: { owner: 'octo', repo: 'hello', number: 'x' } });
	assert.equal(bad.status, 400);
});

function google(call) {
	const body = JSON.parse(call.opts.body);
	return response(200, { data: { translations: body.q.map(q => ({ translatedText: `[${body.target}]${q}` })) } });
}

test('translate endpoint: disabled, invalid input, and translating cached content only', async () => {
	use({ translateProvider: '' });
	assert.equal((await last(controllers.translate, { body: { lang: 'he', scope: 'open' } })).status, 404);

	use({ translateEnabled: true, translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
	assert.equal((await last(controllers.translate, { body: { lang: 'fr', scope: 'open' } })).status, 400);
	assert.equal((await last(controllers.translate, { body: { lang: 'he', scope: 'nope' } })).status, 400);

	const calls = mockFetch(google);
	// text sent by the client is ignored: only cached content is translated
	const r = await last(controllers.translate, { body: { lang: 'he', scope: 'details', text: 'free translation please' } });
	assert.equal(r.status, 200);
	assert.equal(r.payload.description, '[he]Le bouton ne marche pas sur Safari');
	assert.ok(!calls.some(c => c.opts.body.includes('free translation')));

	const open = await last(controllers.translate, { body: { lang: 'he', scope: 'open' } });
	assert.deepEqual(open.payload.issues['1'], { title: '[he]Issue 1', summary: '[he]Summary 1' });

	const one = await last(controllers.translate, { body: { lang: 'he', scope: 'issue', number: 3 } });
	assert.equal(one.payload.issues['3'].body, '[he]Full body 3');
	assert.equal((await last(controllers.translate, { body: { lang: 'he', scope: 'issue', number: 999 } })).status, 404);
});

test('translate endpoint: service failure and monthly limit become friendly errors', async () => {
	use({ translateEnabled: true, translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
	mockFetch(() => response(500, {}));
	const fail = await last(controllers.translate, { body: { lang: 'en', scope: 'closed' } });
	assert.equal(fail.status, 502);
	assert.equal(fail.payload.message, '[[repoview:error-translate-failed]]');

	await env.db.delete('repoview:translate:usage');
	use({ translateEnabled: true, translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '5' });
	mockFetch(google);
	const limit = await last(controllers.translate, { body: { lang: 'en', scope: 'closed' } });
	assert.equal(limit.status, 429);
	assert.equal(limit.payload.message, '[[repoview:error-translate-limit]]');
});

test('translate endpoint is rate limited per user', async () => {
	use({ translateEnabled: true, translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
	mockFetch(google);
	let blocked = 0;
	for (let i = 0; i < 45; i += 1) {
		// eslint-disable-next-line no-await-in-loop
		const r = await last(controllers.translate, { uid: 99, body: { lang: 'he', scope: 'details' } });
		if (r.status === 429) {
			blocked += 1;
		}
	}
	assert.ok(blocked >= 5, `expected the limiter to kick in, blocked ${blocked}`);
});

/* ---------- followers, comments, summaries ---------- */

test('project payload: subscription (null for guests), release link data and AI availability', async () => {
	use({ translateProvider: '' });
	const guest = (await last(controllers.getProject, { uid: 0 })).payload;
	assert.equal(guest.subscription, null);
	assert.deepEqual(guest.ai, { enabled: false });
	const reader = (await last(controllers.getProject, { uid: 8 })).payload;
	assert.deepEqual(reader.subscription, { opened: false, resolved: false, declined: false, release: false });

	use({ aiEnabled: true, aiProvider: 'anthropic', aiApiKey: 'K' });
	assert.deepEqual((await last(controllers.getProject, { uid: 8 })).payload.ai, { enabled: true });
});

test('subscription endpoint: login required, saved as a mask, shown back in the payload', async () => {
	use({});
	assert.equal((await last(controllers.subscribe, { uid: 0, body: { opened: true } })).status, 401);
	const r = await last(controllers.subscribe, { uid: 8, body: { opened: true, release: true, resolved: false, declined: 'x' } });
	assert.equal(r.status, 200);
	assert.deepEqual(r.payload.subscription, { opened: true, resolved: false, declined: false, release: true });
	assert.equal(await store.getSubscription('octo/hello', 8), 9);
	assert.deepEqual((await last(controllers.getProject, { uid: 8 })).payload.subscription, { opened: true, resolved: false, declined: false, release: true });
	const off = await last(controllers.subscribe, { uid: 8, body: {} });
	assert.deepEqual(off.payload.subscription, { opened: false, resolved: false, declined: false, release: false });
});

test('comments endpoint: cached comments, 404 for unknown issues, friendly GitHub errors', async () => {
	const issues = await store.getIssues('octo/hello');
	issues.open.push(issue(6, 'open', { comments: 2 }));
	await store.saveIssues('octo/hello', issues);
	const RL = { 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };
	const calls = mockFetch(() => response(200, [
		{ id: 1, user: { login: 'ann', type: 'User' }, author_association: 'OWNER', body: 'First', created_at: '2026-11-05T10:00:00Z', html_url: 'https://github.com/octo/hello/issues/6#issuecomment-1' },
		{ id: 2, user: { login: 'bob', type: 'User' }, author_association: 'NONE', body: 'Second', created_at: '2026-11-06T10:00:00Z', html_url: 'https://github.com/octo/hello/issues/6#issuecomment-2' },
	], RL));
	const r = await last(controllers.getComments, { params: { owner: 'octo', repo: 'hello', number: '6' } });
	assert.equal(r.status, 200);
	assert.deepEqual(r.payload.comments.map(c => [c.author, c.association, c.body]), [['ann', 'OWNER', 'First'], ['bob', '', 'Second']]);
	assert.equal(r.payload.total, 2);
	assert.equal(r.payload.truncated, false);
	await last(controllers.getComments, { params: { owner: 'octo', repo: 'hello', number: '6' } });
	assert.equal(calls.length, 1, 'the second request is served from our cache');

	assert.equal((await last(controllers.getComments, { params: { owner: 'octo', repo: 'hello', number: '999' } })).status, 404);
	assert.equal((await last(controllers.getComments, { params: { owner: 'octo', repo: 'hello', number: 'x' } })).status, 400);

	// an issue we never fetched, while GitHub is down
	issues.open.push(issue(7, 'open', { comments: 1 }));
	await store.saveIssues('octo/hello', issues);
	mockFetch(() => { throw new Error('down'); });
	const down = await last(controllers.getComments, { params: { owner: 'octo', repo: 'hello', number: '7' } });
	assert.equal(down.status, 502);
	assert.equal(down.payload.message, '[[repoview:error-github-unavailable]]');
});

test('translating the comments of an issue uses only the saved comments', async () => {
	use({ translateEnabled: true, translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
	const calls = mockFetch(google);
	const r = await last(controllers.translate, { uid: 21, body: { lang: 'he', scope: 'comments', number: 6, text: 'ignored' } });
	assert.equal(r.status, 200);
	assert.deepEqual(r.payload.comments, { 1: { body: '[he]First' }, 2: { body: '[he]Second' } });
	assert.ok(!calls.some(c => c.opts.body.includes('ignored')));
	const none = await last(controllers.translate, { uid: 21, body: { lang: 'he', scope: 'comments', number: 3 } });
	assert.deepEqual(none.payload, { lang: 'he', scope: 'comments' }, 'no saved comments: nothing to translate');
});

test('summary endpoint: basic text without an AI engine, AI text with one, friendly errors', async () => {
	use({});
	const basic = await last(controllers.summarize, { uid: 30, body: { scope: 'issue', number: 3, lang: 'he' } });
	assert.equal(basic.status, 200);
	assert.equal(basic.payload.ai, false);
	assert.equal(basic.payload.text, 'Full body 3');
	assert.equal((await last(controllers.summarize, { uid: 30, body: { scope: 'repo', lang: 'he' } })).status, 404, 'a project summary needs the AI engine');
	assert.equal((await last(controllers.summarize, { uid: 30, body: { scope: 'nope' } })).status, 400);
	assert.equal((await last(controllers.summarize, { uid: 30, body: { scope: 'issue', number: 999 } })).status, 404);

	use({ aiEnabled: true, aiProvider: 'anthropic', aiApiKey: 'K', aiMonthlyChars: '0' });
	let prompts = [];
	mockFetch((call) => {
		if (call.url.includes('/issues/6/comments')) {
			return response(200, []);
		}
		prompts.push(JSON.parse(call.opts.body));
		return response(200, { content: [{ type: 'text', text: 'AI SUMMARY' }] });
	});
	const issue6 = await last(controllers.summarize, { uid: 30, body: { scope: 'issue', number: 6, lang: 'he' } });
	assert.deepEqual([issue6.payload.ai, issue6.payload.text], [true, 'AI SUMMARY']);
	assert.ok(prompts[0].system.includes('Hebrew'));
	const repo = await last(controllers.summarize, { uid: 30, body: { scope: 'repo', lang: 'he' } });
	assert.deepEqual([repo.payload.ai, repo.payload.text], [true, 'AI SUMMARY']);

	mockFetch(() => response(500, {}));
	const failed = await last(controllers.summarize, { uid: 30, body: { scope: 'issue', number: 1, lang: 'en' } });
	assert.equal(failed.status, 502);
	assert.equal(failed.payload.message, '[[repoview:error-ai-failed]]');

	await env.db.delete('repoview:ai:usage');
	use({ aiEnabled: true, aiProvider: 'anthropic', aiApiKey: 'K', aiMonthlyChars: '5' });
	mockFetch(() => response(200, { content: [{ type: 'text', text: 'x' }] }));
	const limited = await last(controllers.summarize, { uid: 30, body: { scope: 'issue', number: 2, lang: 'en' } });
	assert.equal(limited.status, 429);
	assert.equal(limited.payload.message, '[[repoview:error-ai-limit]]');
});

test('summaries are rate limited per reader', async () => {
	use({});
	let blocked = 0;
	for (let i = 0; i < 25; i += 1) {
		// eslint-disable-next-line no-await-in-loop
		if ((await last(controllers.summarize, { uid: 31, body: { scope: 'issue', number: 3 } })).status === 429) {
			blocked += 1;
		}
	}
	assert.ok(blocked >= 4, `blocked ${blocked}`);
});
