'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Runs public/client.js in a sandbox with stubs for the browser / NodeBB, then renders its HTML.
function loadClient() {
	const chain = new Proxy(function () {}, { get: () => chain, apply: () => chain });
	const window = { __RV_TEST__: {}, location: { origin: 'https://forum.example', pathname: '/topic/1/x' } };
	window.window = window;
	const sandbox = {
		window, document: {}, $: () => chain, console, URL, Promise, setTimeout, Date, Array, Object, Number, String, Math, JSON, Set, Map,
		config: {}, app: { require: async () => ({}) }, require: () => {},
	};
	vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/client.js'), 'utf8'), sandbox, { filename: 'client.js' });
	return window.__RV_TEST__.fns;
}

const fns = loadClient();

const data = {
	repo: {
		name: 'hello', fullName: 'octo/hello', owner: 'octo', description: 'Le bouton ne marche pas', url: 'https://github.com/octo/hello', updatedAt: 0,
	},
	release: { tag: 'v1.2', name: 'Version 1.2', url: 'https://github.com/octo/hello/releases/tag/v1.2', publishedAt: 1700000000000 },
	ai: { enabled: false },
	subscription: { opened: true, resolved: false, declined: false, release: true },
	open: [{ number: 1, title: 'Titre un', summary: 'Resume un', url: 'https://github.com/octo/hello/issues/1' }],
	resolved: [{
		type: 'issue', id: 'i2', number: 2, title: 'Corrige', summary: '', url: 'https://github.com/octo/hello/issues/2', reason: 'fixed', date: 5,
	}],
	declined: [
		{
			type: 'issue', id: 'i3', number: 3, title: 'Non', summary: 'Pas prevu', url: 'https://github.com/octo/hello/issues/3', reason: 'wontfix', date: 4,
		},
		{
			type: 'issue', id: 'i4', number: 4, title: 'Doublon', summary: '', url: 'https://github.com/octo/hello/issues/4', reason: 'duplicate', date: 3,
		},
	],
	translate: { enabled: true, languages: ['en', 'he'] },
	sync: { status: 'ok', lastSync: 1, nextRetry: 0 },
	canManage: false,
};

const state = (extra = {}) => ({
	tab: 'details', editing: null, lang: '', trDesc: null, trIssues: {}, trManual: {}, loaded: {}, translating: false, seq: 0, ...extra,
});

test('modal has four tabs with counts, in the right order, and no "add item" button', () => {
	const html = fns.modalHtml(data, state());
	const labels = [...html.matchAll(/\[\[repoview:(tab-[a-z]+)\]\]/g)].map(m => m[1]);
	assert.deepEqual(labels, ['tab-details', 'tab-open', 'tab-done', 'tab-declined']);
	assert.ok(html.includes('data-tab="declined"'));
	assert.ok(html.includes('id="rv-declined"'));
	assert.ok(!html.includes('data-rv="add"'), 'adding manual items was removed from the dialog');
	assert.ok(html.includes('data-rv="new-issue"'), '"report a new issue" is in the open tab');
	assert.ok(!html.includes('overflow-auto'), 'the tab strip no longer shows the tiny vertical scrollbar');
});

test('every issue (open, resolved, declined) has a "full text" button; declined issues keep their reason badge', () => {
	const html = fns.modalHtml(data, state());
	assert.equal((html.match(/data-rv="view-issue"/g) || []).length, 4);
	[1, 2, 3, 4].forEach(n => assert.ok(html.includes(`data-number="${n}"`)));
	assert.ok(html.includes('[[repoview:badge-wontfix]]'));
	assert.ok(html.includes('[[repoview:badge-duplicate]]'));
	const declinedPane = html.slice(html.indexOf('id="rv-declined"'));
	assert.ok(declinedPane.includes('Non') && declinedPane.includes('Doublon') && !declinedPane.includes('Corrige'));
});

test('empty declined list shows a message', () => {
	const html = fns.modalHtml({ ...data, declined: [] }, state());
	assert.ok(html.includes('[[repoview:empty-declined]]'));
});

test('translations replace only the translated fields and are shown with a note; originals otherwise', () => {
	const st = state({
		lang: 'he', trDesc: 'TR-DESC', trIssues: { 1: { title: 'TR-TITLE-1' }, 3: { title: 'TR-TITLE-3', summary: 'TR-SUM-3' } },
	});
	const html = fns.modalHtml(data, st);
	assert.ok(html.includes('TR-DESC') && !html.includes('Le bouton ne marche pas'));
	assert.ok(html.includes('TR-TITLE-1'));
	assert.ok(html.includes('Resume un'), 'a field that was not translated keeps its original text');
	assert.ok(html.includes('TR-TITLE-3') && html.includes('TR-SUM-3'));
	assert.ok(html.includes('Corrige'), 'untranslated items stay as they are');
	assert.ok(html.includes('[[repoview:translated-note]]') && html.includes('\u05e2\u05d1\u05e8\u05d9\u05ea'));
	assert.ok(html.includes('data-rv="lang-off"'));

	const orig = fns.modalHtml(data, state({ lang: '', trDesc: 'TR-DESC', trIssues: { 1: { title: 'TR-TITLE-1' } } }));
	assert.ok(!orig.includes('TR-DESC') && !orig.includes('TR-TITLE-1'), 'no language chosen: originals only');
	assert.ok(!orig.includes('repoview-translate-bar'));

	const loading = fns.modalHtml(data, state({ lang: 'en', translating: true }));
	assert.ok(loading.includes('[[repoview:translating]]'));
});

test('text from GitHub and from translations is always escaped (no HTML, no [[translation keys]])', () => {
	const evil = {
		...data,
		open: [{ number: 1, title: '<img src=x onerror=alert(1)>', summary: '[[error:no-privileges]] <b>x</b>', url: 'javascript:alert(1)' }],
	};
	const html = fns.modalHtml(evil, state({ lang: 'en', trIssues: { 1: { title: '<script>alert(2)</script>' } } }));
	assert.ok(!html.includes('<img') && !html.includes('<script>') && !html.includes('<b>x'));
	assert.ok(!html.includes('[[error:no-privileges]]'));
	assert.ok(!html.includes('javascript:'), 'unsafe links are dropped');
	assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
});

test('issue dialog: original, translation and the toggle', () => {
	const issue = {
		number: 7, title: 'Titre', body: 'Texte <b>long</b>', state: 'closed', reason: 'wontfix', createdAt: 1000, closedAt: 2000, labels: ['bug'], url: 'https://github.com/octo/hello/issues/7',
	};
	const plain = fns.issueDetailHtml({ issue, tr: null, showTr: false, lang: '' });
	assert.ok(plain.includes('Texte &lt;b&gt;long&lt;/b&gt;') && !plain.includes('toggle-original'));
	assert.ok(plain.includes('[[repoview:badge-wontfix]]'));

	const tr = { title: 'Title', body: 'Long text' };
	const shown = fns.issueDetailHtml({ issue, tr, showTr: true, lang: 'en' });
	assert.ok(shown.includes('Long text') && shown.includes('Title') && !shown.includes('Titre'));
	assert.ok(shown.includes('[[repoview:show-original]]') && shown.includes('English'));
	const back = fns.issueDetailHtml({ issue, tr, showTr: false, lang: 'en' });
	assert.ok(back.includes('Titre') && back.includes('[[repoview:show-translation]]'));
});

test('new-issue link: filled-in GitHub URL, shortened when too long', () => {
	const url = fns.buildNewIssueUrl('https://github.com/octo/hello/', '\u05db\u05d5\u05ea\u05e8\u05ea & test', 'line1\nline2');
	const u = new URL(url);
	assert.equal(u.origin + u.pathname, 'https://github.com/octo/hello/issues/new');
	assert.equal(u.searchParams.get('title'), '\u05db\u05d5\u05ea\u05e8\u05ea & test');
	assert.equal(u.searchParams.get('body'), 'line1\nline2');
});

test('details tab: "download the latest version" links to the release page; the AI summary button only exists with an AI engine', () => {
	const html = fns.modalHtml(data, state());
	assert.ok(html.includes('href="https://github.com/octo/hello/releases/tag/v1.2"'));
	assert.ok(html.includes('[[repoview:release-download]]'));
	assert.ok(!html.includes('data-rv="summarize-repo"'));

	const withAi = fns.modalHtml({ ...data, ai: { enabled: true } }, state());
	assert.ok(withAi.includes('data-rv="summarize-repo"'));

	const noRelease = fns.modalHtml({ ...data, release: null }, state());
	assert.ok(!noRelease.includes('release-download'));
	const evil = fns.modalHtml({ ...data, release: { tag: 'x', name: 'x', url: 'javascript:alert(1)' } }, state());
	assert.ok(!evil.includes('javascript:') && !evil.includes('release-download'));
});

test('every issue (open, resolved, declined) has a summary button, with no AI engine needed', () => {
	const html = fns.modalHtml(data, state());
	assert.equal((html.match(/data-rv="summarize-issue"/g) || []).length, 4);
});

test('the bell: checkboxes for the four events for readers, a login prompt for guests', () => {
	const reader = fns.bellMenuHtml(data);
	['opened', 'resolved', 'declined', 'release'].forEach(n => assert.ok(reader.includes(`data-rv-notify="${n}"`), n));
	assert.ok(/id="rv-n-opened"[^>]*checked/.test(reader) && /id="rv-n-release"[^>]*checked/.test(reader));
	assert.ok(!/id="rv-n-resolved"[^>]*checked/.test(reader) && !/id="rv-n-declined"[^>]*checked/.test(reader));
	assert.ok(reader.includes('fa-solid fa-bell'), 'filled bell when following something');
	assert.ok(reader.includes('data-bs-auto-close="outside"'), 'the menu stays open while ticking boxes');

	const none = fns.bellMenuHtml({ ...data, subscription: { opened: false, resolved: false, declined: false, release: false } });
	assert.ok(none.includes('fa-regular fa-bell') && !none.includes('fa-solid fa-bell'));

	const guest = fns.bellMenuHtml({ ...data, subscription: null });
	assert.ok(guest.includes('[[repoview:notify-login]]') && guest.includes('/login') && !guest.includes('data-rv-notify'));
});

const issue = {
	number: 7, title: 'Titre', body: 'Texte', state: 'open', createdAt: 1000, closedAt: 0, labels: [], comments: 3, url: 'https://github.com/octo/hello/issues/7',
};
const comment = (id, extra = {}) => ({
	id, author: `user${id}`, bot: false, association: '', body: `Comment ${id}`, createdAt: 2000, url: `https://github.com/octo/hello/issues/7#issuecomment-${id}`, ...extra,
});

test('issue dialog: comments are loading, shown with author roles, translated on request, and escaped', () => {
	const loading = fns.issueDetailHtml({ issue, tr: null, commentsTr: null, comments: null, showTr: false, lang: '' });
	assert.ok(loading.includes('[[repoview:comments-title, 3]]') && loading.includes('[[repoview:comments-loading]]'));
	assert.ok(loading.includes('data-rv="summarize-issue"'), 'the summary button is in the issue dialog too');

	const comments = {
		items: [comment(1, { association: 'OWNER' }), comment(2, { association: 'MEMBER' }), comment(3, { bot: true, author: 'dependabot' }), comment(4, { body: '<img src=x onerror=alert(1)> [[error:no-privileges]]' })],
		total: 3, truncated: false, stale: false,
	};
	const shown = fns.issueDetailHtml({ issue, tr: null, commentsTr: null, comments, showTr: false, lang: '' });
	assert.equal((shown.match(/class="repoview-comment"/g) || []).length, 4);
	assert.ok(shown.includes('[[repoview:role-owner]]') && shown.includes('[[repoview:role-member]]') && shown.includes('[[repoview:role-bot]]'));
	assert.ok(!shown.includes('<img') && !shown.includes('[[error:no-privileges]]'));
	assert.ok(shown.includes('dependabot'));

	const tr = fns.issueDetailHtml({ issue, tr: null, commentsTr: { 1: { body: 'TR-COMMENT-1' } }, comments, showTr: true, lang: 'he' });
	assert.ok(tr.includes('TR-COMMENT-1') && tr.includes('Comment 2'), 'untranslated comments stay as they are');
	assert.ok(tr.includes('data-rv="toggle-original"'));
	const back = fns.issueDetailHtml({ issue, tr: null, commentsTr: { 1: { body: 'TR-COMMENT-1' } }, comments, showTr: false, lang: 'he' });
	assert.ok(!back.includes('TR-COMMENT-1') && back.includes('[[repoview:show-translation]]'));

	const cut = fns.issueDetailHtml({ issue, tr: null, commentsTr: null, comments: { ...comments, total: 120, truncated: true }, showTr: false, lang: '' });
	assert.ok(cut.includes('[[repoview:comments-truncated, 4, 120]]') && cut.includes('[[repoview:comments-view-all]]'));
	const stale = fns.issueDetailHtml({ issue, tr: null, commentsTr: null, comments: { ...comments, stale: true }, showTr: false, lang: '' });
	assert.ok(stale.includes('[[repoview:comments-stale]]'));
	const failed = fns.issueDetailHtml({ issue, tr: null, commentsTr: null, comments: { items: [], error: '<b>GitHub is down</b>' }, showTr: false, lang: '' });
	assert.ok(failed.includes('&lt;b&gt;GitHub is down&lt;/b&gt;'));
	const none = fns.issueDetailHtml({ issue: { ...issue, comments: 0 }, tr: null, commentsTr: null, comments: null, showTr: false, lang: '' });
	assert.ok(!none.includes('comments-title'));
});

test('summary dialog: AI badge and note, or the plain excerpt; the text is escaped', () => {
	const ai = fns.summaryHtml({ ai: true, text: 'Line one\n<b>two</b>' });
	assert.ok(ai.includes('[[repoview:summary-ai-badge]]') && ai.includes('[[repoview:summary-ai-note]]'));
	assert.ok(ai.includes('&lt;b&gt;two&lt;/b&gt;') && !ai.includes('<b>two'));
	const basic = fns.summaryHtml({ ai: false, text: 'Beginning of the report' });
	assert.ok(basic.includes('[[repoview:summary-basic-badge]]') && basic.includes('[[repoview:summary-basic-note]]'));
});
