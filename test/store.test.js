'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('./helpers');

install();
const store = require('../lib/store');
const { parseRepoKey } = require('../lib/validate');

test('ensureRepo creates once and never duplicates (case-insensitive key)', async () => {
	assert.equal(await store.ensureRepo(parseRepoKey('Octo/Hello')), true);
	assert.equal(await store.ensureRepo(parseRepoKey('octo/HELLO')), false);
	assert.deepEqual(await store.listRepos(), ['octo/hello']);
	const rec = await store.getRepo('octo/hello');
	assert.equal(rec.syncStatus, 'pending');
	assert.equal(rec.lastSync, 0);
	assert.equal(await store.getRepo('nope/nope'), null);
});

test('manual items: add, list (newest date first), update, delete', async () => {
	const key = 'octo/hello';
	const a = await store.addManual(key, { title: 'A', description: 'a', link: '', issueNumber: 0, date: 1000, uid: 5 });
	const b = await store.addManual(key, { title: 'B', description: '', link: 'https://x.test', issueNumber: 3, date: 2000, uid: 6 });
	assert.equal(typeof a.id, 'number');
	assert.notEqual(a.id, b.id);
	assert.equal(b.issueNumber, 3);
	assert.equal(b.uid, 6);

	assert.deepEqual((await store.getManual(key)).map(m => m.title), ['B', 'A']);
	assert.equal(await store.countManual(key), 2);

	const upd = await store.updateManual(key, a.id, { title: 'A2', description: 'x', link: '', issueNumber: 9, date: 3000 });
	assert.equal(upd.title, 'A2');
	assert.equal(upd.issueNumber, 9);
	assert.equal(upd.uid, 5, 'author is preserved');
	assert.deepEqual((await store.getManual(key)).map(m => m.title), ['A2', 'B'], 'order follows the new date');

	assert.equal(await store.updateManual('other/repo', a.id, { title: 'x', description: '', link: '', issueNumber: 0, date: 1 }), null, 'cannot edit another repo item');
	assert.equal(await store.deleteManual('other/repo', a.id), false, 'cannot delete another repo item');
	assert.equal(await store.deleteManual(key, a.id), true);
	assert.equal(await store.deleteManual(key, a.id), false);
	assert.deepEqual((await store.getManual(key)).map(m => m.title), ['B']);
});

test('post links: add, change, remove; unused repos leave the sync schedule but keep data', async () => {
	await store.ensureRepo(parseRepoKey('a/one'));
	await store.ensureRepo(parseRepoKey('b/two'));

	let r = await store.syncPostLinks(10, ['a/one', 'b/two']);
	assert.deepEqual(r.added.sort(), ['a/one', 'b/two']);
	await store.syncPostLinks(11, ['a/one']);
	assert.deepEqual((await store.getPostPids('a/one')).sort(), [10, 11]);
	assert.equal((await store.getPostPids('a/one')).length, 2);

	r = await store.syncPostLinks(10, ['a/one']);
	assert.deepEqual(r.removed, ['b/two']);
	assert.deepEqual(await store.getPostPids('b/two'), []);
	assert.ok(!(await store.listRepos()).includes('b/two'), 'no posts left: not synced any more');
	assert.ok(await store.getRepo('b/two'), 'but its record is kept');

	await store.syncPostLinks(10, []);
	await store.syncPostLinks(11, []);
	assert.ok(!(await store.listRepos()).includes('a/one'));

	assert.equal(await store.ensureRepo(parseRepoKey('b/two')), false);
	assert.ok((await store.listRepos()).includes('b/two'), 're-embedding puts it back on the schedule');
});
