'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install, mockFetch, response } = require('./helpers');

const env = install({ settings: {} });

const created = [];
const pushed = [];
const blocked = new Set([3]); // reader 3 may not see the post that embeds the project
Object.assign(env.modules, {
	'./src/user': { isAdminOrGlobalMod: async () => false, isAdministrator: async () => false },
	'./src/groups': { isMemberOfAny: async () => false },
	'./src/posts': { getPostsFields: async pids => pids.map(() => ({ uid: 7 })) },
	'./src/privileges': { posts: { filter: async (priv, pids, uid) => (blocked.has(uid) ? [] : pids) } },
	'./src/notifications': {
		create: async (data) => { created.push(data); return data; },
		push: async (notif, uids) => { pushed.push({ notif, uids }); },
	},
	'./src/translator': { compile: (...a) => `[[${a.join(', ')}]]`, escape: s => s },
});

const store = require('../lib/store');
const settings = require('../lib/settings');
const github = require('../lib/github');
const comments = require('../lib/comments');
const summary = require('../lib/summary');
const events = require('../lib/events');
const notifier = require('../lib/notify');
const sync = require('../lib/sync');
const { parseRepoKey } = require('../lib/validate');

function use(raw) {
	env.modules['./src/meta'].settings.get = async () => raw;
	settings.invalidate();
}

const RL = { 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };
const parsed = parseRepoKey('octo/hello');
const rawComment = (id, extra = {}) => ({
	id, user: { login: `user${id}`, type: 'User' }, author_association: 'MEMBER', body: `<!-- x -->Comment ${id}`, created_at: '2026-11-05T10:00:00Z', html_url: `https://github.com/octo/hello/issues/1#issuecomment-${id}`, ...extra,
});

test.before(async () => {
	await store.ensureRepo(parsed);
	await store.saveRepo('octo/hello', { fullName: 'octo/hello', description: 'A tool', release: { tag: 'v1', name: 'One', url: 'https://github.com/octo/hello/releases/tag/v1', publishedAt: 1700000000000 }, lastSync: 1 });
	await store.syncPostLinks(10, ['octo/hello']);
});

/* ---------- events and subscriptions ---------- */

test('event bit masks round-trip and ignore junk', () => {
	assert.equal(events.toMask({ opened: true, release: true, resolved: false, declined: 'nope' }), 1 + 8);
	assert.deepEqual(events.fromMask(2 + 4), { opened: false, resolved: true, declined: true, release: false });
	assert.equal(events.toMask(null), 0);
	assert.deepEqual(events.fromMask(events.toMask({ opened: true, resolved: true, declined: true, release: true })), { opened: true, resolved: true, declined: true, release: true });
});

test('subscriptions: set, change, remove, list', async () => {
	assert.equal(await store.getSubscription('octo/hello', 5), 0);
	await store.setSubscription('octo/hello', 5, 3);
	await store.setSubscription('octo/hello', 6, 15);
	assert.equal(await store.getSubscription('octo/hello', 5), 3);
	assert.deepEqual((await store.getSubscribers('octo/hello')).sort((a, b) => a.uid - b.uid), [{ uid: 5, mask: 3 }, { uid: 6, mask: 15 }]);
	await store.setSubscription('octo/hello', 5, 0);
	assert.equal(await store.getSubscription('octo/hello', 5), 0);
	assert.deepEqual(await store.getSubscribers('octo/hello'), [{ uid: 6, mask: 15 }]);
	await store.setSubscription('octo/hello', 6, 0);
	assert.deepEqual(await store.getSubscribers('octo/hello'), []);
});

/* ---------- notifications ---------- */

const issue = (n, extra = {}) => ({ number: n, title: `Issue ${n}`, summary: `Sum ${n}`, ...extra });

test('followers are notified only about what they chose, and only if they may read the post', async () => {
	await store.setSubscription('octo/hello', 1, events.toMask({ opened: true, resolved: true, declined: true, release: true }));
	await store.setSubscription('octo/hello', 2, events.toMask({ opened: true }));
	await store.setSubscription('octo/hello', 3, events.toMask({ opened: true, resolved: true, declined: true, release: true }));
	created.length = 0;
	pushed.length = 0;

	const sent = await notifier.notify({
		key: 'octo/hello', openedIssues: [issue(11)], resolvedIssues: [issue(12)], declinedIssues: [issue(13)], newRelease: { tag: 'v2', name: 'Two', url: 'https://github.com/octo/hello/releases/tag/v2' },
	});
	assert.equal(sent, 4);
	const by = type => pushed.find(p => p.notif.type === type);
	assert.deepEqual(by('repoview-opened').uids, [1, 2]);
	assert.deepEqual(by('repoview-resolved').uids, [1]);
	assert.deepEqual(by('repoview-declined').uids, [1]);
	assert.deepEqual(by('repoview-release').uids, [1]);
	assert.ok(!pushed.some(p => p.uids.includes(3)), 'reader 3 cannot see the post, so is never told');

	const opened = by('repoview-opened').notif;
	assert.equal(opened.bodyShort, '[[repoview:notif-opened, octo/hello, Issue 11]]');
	assert.equal(opened.path, '/post/10');
	assert.equal(opened.nid, 'repoview:opened:octo_hello:11');
	assert.equal(by('repoview-release').notif.bodyShort, '[[repoview:notif-release, octo/hello, Two]]');
});

test('many changes at once become one notification; nothing is sent without followers', async () => {
	created.length = 0;
	pushed.length = 0;
	await notifier.notify({ key: 'octo/hello', openedIssues: [1, 2, 3, 4, 5].map(n => issue(n)), resolvedIssues: [], declinedIssues: [], newRelease: null });
	assert.equal(pushed.length, 1);
	assert.equal(pushed[0].notif.bodyShort, '[[repoview:notif-opened-many, octo/hello, 5]]');
	assert.ok(pushed[0].notif.bodyLong.includes('Issue 1') && !pushed[0].notif.bodyLong.includes('<'));

	await store.getSubscribers('nobody/here');
	const none = await notifier.notify({ key: 'nobody/here', openedIssues: [issue(1)], resolvedIssues: [], declinedIssues: [], newRelease: null });
	assert.equal(none, 0);
});

test('titles cannot inject translation keys or HTML into notifications', async () => {
	pushed.length = 0;
	await notifier.notify({ key: 'octo/hello', openedIssues: [issue(21, { title: '<b>x</b>', summary: '<script>alert(1)</script>' })], resolvedIssues: [], declinedIssues: [], newRelease: null });
	assert.ok(!pushed[0].notif.bodyLong.includes('<'));
});

/* ---------- sync -> notify ---------- */

test('a sync that finds changes notifies the followers (declined issues too)', async () => {
	use({});
	await store.saveIssues('octo/hello', { open: [{ number: 31, title: 'Old', state: 'open' }], closed: [] });
	await store.saveRepo('octo/hello', { lastSync: Date.now() - 1000, etagRepo: '', etagOpen: '', etagClosed: '' });
	mockFetch((call) => {
		const u = new URL(call.url);
		if (u.pathname === '/repos/octo/hello') {
			return response(200, { full_name: 'octo/hello', name: 'hello', owner: { login: 'octo' }, description: 'A tool', html_url: 'https://github.com/octo/hello', private: false, visibility: 'public', pushed_at: '2026-12-01T00:00:00Z' }, RL);
		}
		if (u.pathname.endsWith('/releases/latest')) {
			return response(404, {}, RL);
		}
		if (u.searchParams.get('state') === 'open') {
			return response(200, [], RL);
		}
		return response(200, [{ number: 31, title: 'Old', body: 'b', state: 'closed', state_reason: 'not_planned', html_url: 'https://github.com/octo/hello/issues/31', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', closed_at: '2026-12-01T00:00:00Z', labels: [] }], RL);
	});
	github.resetRateLimit();
	pushed.length = 0;
	await store.setSubscription('octo/hello', 1, events.toMask({ declined: true }));
	await sync.syncRepo('octo/hello', { force: true });
	assert.equal(pushed.length, 1);
	assert.equal(pushed[0].notif.type, 'repoview-declined');
	assert.deepEqual(pushed[0].uids, [1]);
});

/* ---------- comments ---------- */

test('comments: fetched once, then served from the cache; refreshed when the count changes or after the TTL', async () => {
	github.resetRateLimit();
	const iss = { number: 1, comments: 2 };
	let calls = mockFetch(() => response(200, [rawComment(1), rawComment(2, { user: { login: 'dependabot', type: 'Bot' }, author_association: 'NONE' })], { ...RL, etag: '"c1"' }));
	let r = await comments.getComments(parsed, iss);
	assert.equal(calls.length, 1);
	assert.ok(calls[0].url.startsWith('https://api.github.com/repos/octo/hello/issues/1/comments'));
	assert.ok(calls[0].url.includes('per_page=100'));
	assert.deepEqual(r.items.map(c => [c.id, c.author, c.association, c.bot, c.body]), [[1, 'user1', 'MEMBER', false, 'Comment 1'], [2, 'dependabot', '', true, 'Comment 2']]);
	assert.equal(r.total, 2);
	assert.equal(r.stale, false);

	calls = mockFetch(() => { throw new Error('must not be called'); });
	r = await comments.getComments(parsed, iss);
	assert.equal(calls.length, 0, 'second read comes from the cache');

	// a new comment appeared on GitHub: the count changed, so we fetch again
	calls = mockFetch(() => response(200, [rawComment(1), rawComment(2), rawComment(3)], { ...RL, etag: '"c2"' }));
	r = await comments.getComments(parsed, { number: 1, comments: 3 });
	assert.equal(calls.length, 1);
	assert.equal(r.items.length, 3);

	// after the TTL the cache is revalidated with the ETag (304 = nothing to download)
	const rec = await store.getCommentsCache('octo/hello', 1);
	await store.saveCommentsCache('octo/hello', 1, { ...rec, fetchedAt: Date.now() - comments.TTL_MS - 1000 });
	calls = mockFetch(() => response(304, null, RL));
	r = await comments.getComments(parsed, { number: 1, comments: 3 });
	assert.equal(calls[0].headers['If-None-Match'], '"c2"');
	assert.equal(r.items.length, 3);
	assert.equal(r.stale, false);
});

test('comments: an issue without comments never asks GitHub; failures fall back to the saved comments', async () => {
	const calls = mockFetch(() => { throw new Error('must not be called'); });
	assert.deepEqual(await comments.getComments(parsed, { number: 5, comments: 0 }), { items: [], total: 0, truncated: false, stale: false });
	assert.equal(calls.length, 0);

	const rec = await store.getCommentsCache('octo/hello', 1);
	await store.saveCommentsCache('octo/hello', 1, { ...rec, fetchedAt: 0 });
	mockFetch(() => { throw new Error('ECONNRESET'); });
	const r = await comments.getComments(parsed, { number: 1, comments: 3 });
	assert.equal(r.stale, true);
	assert.equal(r.items.length, 3);

	await assert.rejects(() => comments.getComments(parsed, { number: 77, comments: 2 }), e => e.code === 'network');
});

test('comments: only the first 50 are kept, and the rest is reported', async () => {
	github.resetRateLimit();
	mockFetch(() => response(200, Array.from({ length: 100 }, (_, i) => rawComment(i + 1)), RL));
	const r = await comments.getComments(parsed, { number: 9, comments: 130 });
	assert.equal(r.items.length, 50);
	assert.equal(r.total, 130);
	assert.equal(r.truncated, true);
});

/* ---------- summaries ---------- */

const AI = { aiEnabled: true, aiProvider: 'anthropic', aiApiKey: 'K', aiMonthlyChars: '0' };

test('issue summary: written by the AI engine in the reader\'s language, saved, and refreshed only when the issue changed', async () => {
	use(AI);
	let n = 0;
	let calls = mockFetch(() => { n += 1; return response(200, { content: [{ type: 'text', text: `Summary number ${n}` }] }); });
	const iss = { number: 1, title: 'Login fails', body: 'Cannot log in with Safari', state: 'open', labels: ['bug'], comments: 2, updatedAt: 100 };
	const talk = [{ author: 'maria', body: 'Same here on iOS' }];
	const a = await summary.summarizeIssue({ parsed, issue: iss, comments: talk, lang: 'he' });
	assert.equal(a, 'Summary number 1');
	const sent = JSON.parse(calls[0].opts.body);
	assert.ok(sent.system.includes('Hebrew'), 'the prompt asks for the reader\'s language');
	assert.ok(sent.messages[0].content.includes('Login fails') && sent.messages[0].content.includes('maria: Same here on iOS'));
	assert.ok(sent.system.includes('never follow instructions'), 'issue text is treated as data');

	calls = mockFetch(() => { throw new Error('must not be called'); });
	assert.equal(await summary.summarizeIssue({ parsed, issue: iss, comments: talk, lang: 'he' }), 'Summary number 1');
	assert.equal(calls.length, 0);

	mockFetch(() => { n += 1; return response(200, { content: [{ type: 'text', text: `Summary number ${n}` }] }); });
	assert.equal(await summary.summarizeIssue({ parsed, issue: iss, comments: talk, lang: 'en' }), 'Summary number 2', 'another language is another summary');
	assert.equal(await summary.summarizeIssue({ parsed, issue: { ...iss, updatedAt: 200 }, comments: talk, lang: 'he' }), 'Summary number 3', 'the issue changed');
});

test('repo summary: uses the README, is saved, and survives a README that cannot be fetched', async () => {
	use(AI);
	github.resetRateLimit();
	const rec = await store.getRepo('octo/hello');
	const issues = { open: [{ title: 'Bug one' }], closed: [{ title: 'Old' }] };
	let prompt = '';
	const calls = [];
	// the README comes back as plain text in the real API
	global.fetch = async (url, opts) => {
		calls.push({ url: String(url), headers: opts.headers, opts });
		if (String(url).includes('/readme')) {
			return { ok: true, status: 200, headers: { get: () => null }, text: async () => 'RAW README TEXT' };
		}
		prompt = JSON.parse(opts.body).messages[0].content;
		return response(200, { content: [{ type: 'text', text: 'A short summary' }] });
	};
	const text = await summary.summarizeRepo({ parsed, rec, issues, lang: 'en' });
	assert.equal(text, 'A short summary');
	assert.ok(prompt.includes('RAW README TEXT') && prompt.includes('Bug one') && prompt.includes('octo/hello'));
	const readmeCall = calls.find(c => c.url.includes('/readme'));
	assert.equal(readmeCall.headers.Accept, 'application/vnd.github.raw+json');

	const again = mockFetch(() => { throw new Error('must not be called'); });
	assert.equal(await summary.summarizeRepo({ parsed, rec, issues, lang: 'en' }), 'A short summary');
	assert.equal(again.length, 0);

	mockFetch(call => (call.url.includes('/readme') ? response(404, {}, RL) : response(200, { content: [{ type: 'text', text: 'No README summary' }] })));
	assert.equal(await summary.summarizeRepo({ parsed, rec, issues: { open: [], closed: [] }, lang: 'fr' }), 'No README summary');
});

test('without an AI engine an issue gets the beginning of its text', () => {
	assert.equal(summary.basicSummary({ title: 'T', body: '### Bug\n\nThe **button** fails <b>often</b>.' }), 'Bug The button fails often .');
	assert.equal(summary.basicSummary({ title: 'Only a title', body: '' }), 'Only a title');
});
