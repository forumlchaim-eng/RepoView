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

	use({ translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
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
	use({ translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
	mockFetch(() => response(500, {}));
	const fail = await last(controllers.translate, { body: { lang: 'en', scope: 'closed' } });
	assert.equal(fail.status, 502);
	assert.equal(fail.payload.message, '[[repoview:error-translate-failed]]');

	await env.db.delete('repoview:translate:usage');
	use({ translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '5' });
	mockFetch(google);
	const limit = await last(controllers.translate, { body: { lang: 'en', scope: 'closed' } });
	assert.equal(limit.status, 429);
	assert.equal(limit.payload.message, '[[repoview:error-translate-limit]]');
});

test('translate endpoint is rate limited per user', async () => {
	use({ translateProvider: 'google', translateApiKey: 'K', translateMonthlyChars: '0' });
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
