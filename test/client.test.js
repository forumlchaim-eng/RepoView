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
	release: null,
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

test('new-issue link: filled-in GitHub URL', () => {
	const url = fns.buildNewIssueUrl('https://github.com/octo/hello/', '\u05db\u05d5\u05ea\u05e8\u05ea & test', 'line1\nline2');
	const u = new URL(url);
	assert.equal(u.origin + u.pathname, 'https://github.com/octo/hello/issues/new');
	assert.equal(u.searchParams.get('title'), '\u05db\u05d5\u05ea\u05e8\u05ea & test');
	assert.equal(u.searchParams.get('body'), 'line1\nline2');
});
