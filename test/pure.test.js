'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseRepoUrl, parseRepoKey } = require('../lib/validate');
const { summarize } = require('../lib/text');
const { classifyClosed, normalizeIssue } = require('../lib/classify');
const { sanitizeManual } = require('../lib/manual');
const { extractKeys, renderEmbeds } = require('../lib/embed');

test('parseRepoUrl accepts the main URL of a repository', () => {
	const ok = [
		'https://github.com/octo/hello',
		'https://github.com/octo/hello/',
		'  https://github.com/Octo/Hello.git ',
		'https://www.github.com/octo/hello?tab=readme-ov-file#readme',
		'https://github.com/octo/hello.js',
		'https://github.com/octo/my_repo-1.0',
	];
	for (const u of ok) {
		const p = parseRepoUrl(u);
		assert.ok(p, u);
		assert.equal(p.owner, 'octo');
	}
	assert.equal(parseRepoUrl('https://github.com/Octo/Hello.git').key, 'octo/hello');
	assert.equal(parseRepoUrl('https://github.com/octo/hello.js').repo, 'hello.js');
});

test('parseRepoUrl rejects everything else (SSRF / junk)', () => {
	const bad = [
		'', '   ', null, undefined, 42, {},
		'http://github.com/octo/hello',
		'ftp://github.com/octo/hello',
		'https://github.com.evil.com/octo/hello',
		'https://evil.com/github.com/octo/hello',
		'https://github.com@evil.com/octo/hello',
		'https://user:pw@github.com/octo/hello',
		'https://github.com:8443/octo/hello',
		'https://api.github.com/repos/octo/hello',
		'https://gist.github.com/octo/hello',
		'https://localhost/octo/hello',
		'https://127.0.0.1/octo/hello',
		'https://[::1]/octo/hello',
		'https://169.254.169.254/latest/meta-data',
		'https://github.com/octo',
		'https://github.com/',
		'https://github.com/octo/hello/issues',
		'https://github.com/octo/hello/tree/main',
		'https://github.com/octo/..',
		'https://github.com/../hello',
		'https://github.com/octo/%2e%2e',
		'https://github.com/oc to/hello',
		'https://github.com/-octo/hello',
		'https://github.com/octo/he<llo>',
		`https://github.com/octo/${'a'.repeat(101)}`,
		`https://github.com/${'a'.repeat(40)}/hello`,
		`https://github.com/octo/hello${'x'.repeat(400)}`,
		'javascript:alert(1)',
		'octo/hello',
	];
	for (const u of bad) {
		assert.equal(parseRepoUrl(u), null, String(u));
	}
});

test('parseRepoKey', () => {
	assert.deepEqual(parseRepoKey('Octo/Hello'), {
		owner: 'octo', repo: 'hello', key: 'octo/hello', url: 'https://github.com/Octo/Hello',
	});
	for (const k of ['octo', 'octo/', '/hello', 'a/b/c', '../x', 'octo/..', 'octo/he llo', '', null, 5]) {
		assert.equal(parseRepoKey(k), null, String(k));
	}
});

test('summarize strips markdown and truncates on a word boundary', () => {
	const body = [
		'### Describe the bug',
		'',
		'The **login** button <b>fails</b> on [Safari](https://example.com/x) ![shot](http://x/y.png)',
		'```js',
		'console.log("noise")',
		'```',
		'<!-- template comment -->',
		'See https://example.com/very/long/url for details',
	].join('\n');
	assert.equal(summarize(body), 'Describe the bug The login button fails on Safari See for details');
	assert.equal(summarize(''), '');
	assert.equal(summarize(null), '');
	const long = summarize('word '.repeat(100), 50);
	assert.ok(long.endsWith('…'));
	assert.ok(Array.from(long).length <= 51);
	assert.ok(!long.includes('wor…'));
	assert.equal(summarize('שלום עולם, זו בעיה בעברית'), 'שלום עולם, זו בעיה בעברית');
});

test('classifyClosed does not treat every closed issue as a fix', () => {
	assert.equal(classifyClosed({ state_reason: 'completed' }), 'fixed');
	assert.equal(classifyClosed({ state_reason: 'not_planned' }), 'wontfix');
	assert.equal(classifyClosed({ state_reason: 'duplicate' }), 'duplicate');
	assert.equal(classifyClosed({ state_reason: 'completed', labels: [{ name: 'Duplicate' }] }), 'duplicate');
	assert.equal(classifyClosed({ state_reason: 'completed', labels: [{ name: "won't fix" }] }), 'wontfix');
	assert.equal(classifyClosed({ labels: ['invalid'] }), 'wontfix');
	assert.equal(classifyClosed({ state_reason: null }), 'other');
	assert.equal(classifyClosed({}), 'other');
});

test('normalizeIssue keeps a safe, small shape', () => {
	const n = normalizeIssue({
		number: 7,
		title: 'T',
		body: 'Body text',
		html_url: 'https://github.com/o/r/issues/7',
		state: 'closed',
		state_reason: 'completed',
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-02T00:00:00Z',
		closed_at: '2026-01-03T00:00:00Z',
		labels: [{ name: 'bug' }],
	});
	assert.equal(n.reason, 'fixed');
	assert.equal(n.summary, 'Body text');
	assert.equal(n.closedAt, Date.parse('2026-01-03T00:00:00Z'));
	assert.equal(normalizeIssue({ number: 1, html_url: 'https://evil.example/x' }).url, '');
	assert.equal(normalizeIssue({ number: 1, state: 'open' }).reason, undefined);
});

test('sanitizeManual validates and normalises', () => {
	const now = Date.parse('2026-12-04T12:00:00Z');
	const ok = sanitizeManual({
		title: '  Fixed login  ', description: 'd', link: 'https://example.com/a', issueNumber: '12', date: '2026-12-01',
	}, { now });
	assert.deepEqual(ok, {
		title: 'Fixed login', description: 'd', link: 'https://example.com/a', issueNumber: 12, date: Date.parse('2026-12-01'),
	});
	assert.equal(sanitizeManual({ title: 'x' }, { now }).date, now);
	assert.equal(sanitizeManual({ title: 'x' }, { now }).issueNumber, 0);
	assert.equal(sanitizeManual({ title: 'x'.repeat(500) }, { now }).title.length, 120);

	const throwsWith = (input, msg) => assert.throws(() => sanitizeManual(input, { now }), e => e.message === msg && e.status === 400);
	throwsWith({}, '[[repoview:error-manual-title]]');
	throwsWith({ title: '   ' }, '[[repoview:error-manual-title]]');
	throwsWith({ title: 5 }, '[[repoview:error-manual-title]]');
	throwsWith({ title: 'x', link: 'javascript:alert(1)' }, '[[repoview:error-manual-link]]');
	throwsWith({ title: 'x', link: 'https://u:p@example.com' }, '[[repoview:error-manual-link]]');
	throwsWith({ title: 'x', issueNumber: 0 }, '[[repoview:error-manual-issue]]');
	throwsWith({ title: 'x', issueNumber: 1.5 }, '[[repoview:error-manual-issue]]');
	throwsWith({ title: 'x', issueNumber: 'abc' }, '[[repoview:error-manual-issue]]');
	throwsWith({ title: 'x', date: 'not a date' }, '[[repoview:error-manual-date]]');
	throwsWith({ title: 'x', date: '2030-01-01' }, '[[repoview:error-manual-date]]');
});

test('extractKeys finds valid tokens, ignores code, dedupes and caps', () => {
	assert.deepEqual(extractKeys('hi\n\n[repoview:Octo/Hello]\n\nbye [repoview:octo/hello] [repoview:a/b]'), ['octo/hello', 'a/b']);
	assert.deepEqual(extractKeys('`[repoview:a/b]` and\n```\n[repoview:c/d]\n```\n'), []);
	assert.deepEqual(extractKeys('[repoview:a/..] [repoview:a/b/c] [repoview:-a/b] [repoview:a]'), []);
	assert.deepEqual(extractKeys('[repoview:a/1] [repoview:a/2] [repoview:a/3] [repoview:a/4]', 3), ['a/1', 'a/2', 'a/3']);
	assert.deepEqual(extractKeys(null), []);
	assert.deepEqual(extractKeys('no token'), []);
});

test('renderEmbeds turns tokens into buttons, safely', () => {
	const html = renderEmbeds('<p>text</p>\n<p>[repoview:octo/hello]</p>\n<p>inline [repoview:a/b] here</p>', { label: 'צפייה <במצב>' });
	assert.match(html, /<div class="repoview-embed my-2" data-repoview="octo\/hello"><button type="button" class="repoview-open btn btn-dark" data-repoview-open="octo\/hello">/);
	assert.match(html, /<span class="repoview-label">צפייה &lt;במצב&gt;<\/span>/);
	assert.match(html, /<p>inline <span class="repoview-embed" data-repoview="a\/b">.*<\/span> here<\/p>/);
	assert.ok(!html.includes('[repoview:'));
	assert.equal((html.match(/<p>/g) || []).length, (html.match(/<\/p>/g) || []).length, 'paragraph tags stay balanced');

	// paragraph tags are kept when the token shares a paragraph with other text
	const mixed = renderEmbeds('<p>[repoview:a/b] and more</p>', { label: 'L' });
	assert.ok(mixed.startsWith('<p><span') && mixed.endsWith('and more</p>'));

	// code is never touched; the same repo renders once per post; invalid tokens stay text
	const code = renderEmbeds('<pre><code>[repoview:a/b]</code></pre><p>`x`</p><p>[repoview:a/b]</p><p>[repoview:a/b]</p><p>[repoview:a/..]</p>', { label: 'L' });
	assert.ok(code.startsWith('<pre><code>[repoview:a/b]</code></pre>'));
	assert.equal((code.match(/data-repoview-open/g) || []).length, 1);
	assert.ok(code.includes('[repoview:a/..]'));

	assert.equal(renderEmbeds('<p>nothing</p>', { label: 'L' }), '<p>nothing</p>');
});
