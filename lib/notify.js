'use strict';

const nbb = require('./nbb');
const store = require('./store');
const { BITS } = require('./events');

// NodeBB notification types (readers choose "forum" and/or "email" for each in their settings)
const GROUPS = [
	{ name: 'opened', type: 'repoview-opened', field: 'openedIssues' },
	{ name: 'resolved', type: 'repoview-resolved', field: 'resolvedIssues' },
	{ name: 'declined', type: 'repoview-declined', field: 'declinedIssues' },
	{ name: 'release', type: 'repoview-release', field: null },
];

const MAX_SEPARATE = 3; // more changes than this at once are sent as one notification
const plain = s => String(s || '').replace(/[<>]/g, '').slice(0, 300);
const safe = s => String(s).replace(/[^\w.-]/g, '_').slice(0, 80);

/**
 * Tells the followers of a project about what a sync found. `changes` is what sync.js produces:
 * { key, openedIssues, resolvedIssues, declinedIssues, newRelease }. Returns how many notifications were sent.
 */
async function notify(changes) {
	const { key } = changes;
	const subs = await store.getSubscribers(key);
	if (!subs.length) {
		return 0;
	}
	const notifications = nbb('./src/notifications');
	const tx = nbb('./src/translator');
	const access = require('./access');

	const rec = await store.getRepo(key);
	const name = rec ? rec.fullName : key;
	const pids = await store.getPostPids(key, 1);
	const path = pids.length ? `/post/${pids[0]}` : '/';
	const now = Date.now();
	let sent = 0;

	for (const group of GROUPS) {
		const items = group.name === 'release' ? (changes.newRelease ? [changes.newRelease] : []) : (changes[group.field] || []);
		if (!items.length) {
			continue;
		}
		// only readers who may see a post that embeds the project are told about it
		const uids = [];
		for (const s of subs.filter(x => x.mask & BITS[group.name])) {
			// eslint-disable-next-line no-await-in-loop
			if (await access.canRead(s.uid, key)) {
				uids.push(s.uid);
			}
		}
		if (!uids.length) {
			continue;
		}

		const aggregate = items.length > MAX_SEPARATE;
		for (const item of aggregate ? [null] : items) {
			let bodyShort;
			let bodyLong;
			let id;
			if (aggregate) {
				bodyShort = tx.compile(`repoview:notif-${group.name}-many`, tx.escape(name), items.length);
				bodyLong = items.map(i => plain(i.title)).join('\n');
				id = now;
			} else if (group.name === 'release') {
				bodyShort = tx.compile('repoview:notif-release', tx.escape(name), tx.escape(item.name || item.tag));
				bodyLong = plain(item.url);
				id = item.tag;
			} else {
				bodyShort = tx.compile(`repoview:notif-${group.name}`, tx.escape(name), tx.escape(item.title));
				bodyLong = plain(item.summary || item.title);
				id = item.number;
			}
			// eslint-disable-next-line no-await-in-loop
			const notif = await notifications.create({
				type: group.type, nid: `repoview:${group.name}:${safe(key)}:${safe(id)}`, bodyShort, bodyLong, path, importance: 5,
			});
			if (notif) {
				// eslint-disable-next-line no-await-in-loop
				await notifications.push(notif, uids);
				sent += 1;
			}
		}
	}
	return sent;
}

module.exports = { notify, GROUPS };
