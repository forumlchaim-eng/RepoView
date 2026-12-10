'use strict';

const nbb = require('./nbb');

const db = nbb('./src/database');

// Key layout. Everything is keyed by the lower-cased "owner/repo", so the same
// repository can never be stored twice. `followers` is reserved for the
// future follow/notification feature (nothing writes to it yet).
const K = {
	repos: 'repoview:repos',
	repo: key => `repoview:repo:${key}`,
	issues: key => `repoview:repo:${key}:issues`,
	manualSet: key => `repoview:repo:${key}:manual`,
	manual: id => `repoview:manual:${id}`,
	posts: key => `repoview:repo:${key}:posts`,
	postRepos: pid => `repoview:post:${pid}:repos`,
	followers: key => `repoview:repo:${key}:followers`,
	comments: key => `repoview:repo:${key}:comments`,
	subs: key => `repoview:repo:${key}:subs`,
	userSubs: uid => `repoview:user:${uid}:subs`,
};

const int = v => parseInt(v, 10) || 0;

function parseJson(s, fallback) {
	try {
		return s ? JSON.parse(s) : fallback;
	} catch (e) {
		return fallback;
	}
}

function toStored(fields) {
	const out = {};
	Object.entries(fields).forEach(([k, v]) => {
		if (v === undefined || v === null) {
			return;
		}
		out[k] = typeof v === 'object' ? JSON.stringify(v) : v;
	});
	return out;
}

async function getRepo(key) {
	const h = await db.getObject(K.repo(key));
	if (!h || !h.key) {
		return null;
	}
	return {
		key: h.key,
		owner: h.owner,
		name: h.name || '',
		fullName: h.fullName || h.key,
		description: h.description || '',
		url: h.url,
		pushedAt: int(h.pushedAt),
		archived: int(h.archived) === 1,
		stars: int(h.stars),
		release: parseJson(h.release, null),
		etagRepo: h.etagRepo || '',
		etagOpen: h.etagOpen || '',
		etagClosed: h.etagClosed || '',
		lastSync: int(h.lastSync),
		lastAttempt: int(h.lastAttempt),
		nextRetry: int(h.nextRetry),
		syncStatus: h.syncStatus || 'pending',
		syncError: h.syncError || '',
		createdAt: int(h.createdAt),
	};
}

/** Creates the record if missing. Returns true when it was created. */
async function ensureRepo(parsed) {
	const existing = await db.getObject(K.repo(parsed.key));
	await db.setAdd(K.repos, parsed.key);
	if (existing && existing.key) {
		return false;
	}
	await db.setObject(K.repo(parsed.key), toStored({
		key: parsed.key,
		owner: parsed.owner,
		name: parsed.repo,
		fullName: parsed.key,
		url: parsed.url,
		lastSync: 0,
		lastAttempt: 0,
		syncStatus: 'pending',
		createdAt: Date.now(),
	}));
	return true;
}

async function saveRepo(key, fields) {
	await db.setObject(K.repo(key), toStored(fields));
}

async function listRepos() {
	return await db.getSetMembers(K.repos);
}

async function getIssues(key) {
	const h = await db.getObject(K.issues(key));
	return {
		open: parseJson(h && h.open, []),
		closed: parseJson(h && h.closed, []),
	};
}

async function saveIssues(key, { open, closed }) {
	await db.setObject(K.issues(key), { open: JSON.stringify(open), closed: JSON.stringify(closed) });
}

/* ---------- cached comments of an issue ---------- */

async function getCommentsCache(key, number) {
	return parseJson(await db.getObjectField(K.comments(key), String(number)), null);
}

async function saveCommentsCache(key, number, rec) {
	await db.setObject(K.comments(key), { [number]: JSON.stringify(rec) });
}

/* ---------- who follows a project (bit mask of events, see events.js) ---------- */

async function getSubscription(key, uid) {
	return int(await db.getObjectField(K.subs(key), String(uid)));
}

async function setSubscription(key, uid, mask) {
	if (mask > 0) {
		await db.setObject(K.subs(key), { [uid]: mask });
		await db.setAdd(K.userSubs(uid), key);
	} else {
		await db.deleteObjectField(K.subs(key), String(uid));
		await db.setRemove(K.userSubs(uid), key);
	}
}

async function getSubscribers(key) {
	const all = await db.getObject(K.subs(key));
	return Object.entries(all || {})
		.map(([uid, mask]) => ({ uid: int(uid), mask: int(mask) }))
		.filter(s => s.uid > 0 && s.mask > 0);
}

/* ---------- manual "resolved" items ---------- */

function normalizeManual(h) {
	return {
		id: int(h.id),
		repo: h.repo,
		title: h.title || '',
		description: h.description || '',
		link: h.link || '',
		issueNumber: int(h.issueNumber),
		date: int(h.date),
		uid: int(h.uid),
		created: int(h.created),
		updated: int(h.updated),
	};
}

async function getManual(key) {
	const ids = await db.getSortedSetRevRange(K.manualSet(key), 0, -1);
	if (!ids.length) {
		return [];
	}
	const objs = await db.getObjects(ids.map(K.manual));
	return objs.filter(o => o && o.id && o.repo === key).map(normalizeManual);
}

async function countManual(key) {
	return await db.sortedSetCard(K.manualSet(key));
}

async function getManualItem(key, id) {
	const h = await db.getObject(K.manual(id));
	if (!h || !h.id || h.repo !== key) {
		return null;
	}
	return normalizeManual(h);
}

async function addManual(key, item) {
	const id = await db.incrObjectField('global', 'nextRepoviewManualId');
	const now = Date.now();
	const rec = {
		id,
		repo: key,
		title: item.title,
		description: item.description,
		link: item.link,
		issueNumber: item.issueNumber,
		date: item.date,
		uid: item.uid,
		created: now,
		updated: now,
	};
	await db.setObject(K.manual(id), toStored(rec));
	await db.sortedSetAdd(K.manualSet(key), item.date, id);
	return normalizeManual({ ...rec });
}

async function updateManual(key, id, item) {
	const current = await getManualItem(key, id);
	if (!current) {
		return null;
	}
	const patch = {
		title: item.title,
		description: item.description,
		link: item.link,
		issueNumber: item.issueNumber,
		date: item.date,
		updated: Date.now(),
	};
	await db.setObject(K.manual(id), toStored(patch));
	await db.sortedSetAdd(K.manualSet(key), item.date, id);
	return await getManualItem(key, id);
}

async function deleteManual(key, id) {
	const current = await getManualItem(key, id);
	if (!current) {
		return false;
	}
	await db.delete(K.manual(id));
	await db.sortedSetRemove(K.manualSet(key), id);
	return true;
}

/* ---------- which posts embed which repo ---------- */

async function getPostPids(key, limit = 50) {
	const pids = await db.getSortedSetRevRange(K.posts(key), 0, limit - 1);
	return pids.map(int).filter(Boolean);
}

/**
 * Records that post `pid` embeds exactly `keys`; removes stale links.
 * A repo with no remaining posts leaves the sync schedule (its cache and
 * manual items are kept in case it is embedded again).
 */
async function syncPostLinks(pid, keys) {
	const current = await db.getSetMembers(K.postRepos(pid));
	const toAdd = keys.filter(k => !current.includes(k));
	const toRemove = current.filter(k => !keys.includes(k));

	for (const key of toAdd) {
		// eslint-disable-next-line no-await-in-loop
		await db.sortedSetAdd(K.posts(key), Date.now(), pid);
		// eslint-disable-next-line no-await-in-loop
		await db.setAdd(K.postRepos(pid), key);
	}
	for (const key of toRemove) {
		// eslint-disable-next-line no-await-in-loop
		await db.sortedSetRemove(K.posts(key), pid);
		// eslint-disable-next-line no-await-in-loop
		await db.setRemove(K.postRepos(pid), key);
		// eslint-disable-next-line no-await-in-loop
		if (await db.sortedSetCard(K.posts(key)) === 0) {
			// eslint-disable-next-line no-await-in-loop
			await db.setRemove(K.repos, key);
		}
	}
	return { added: toAdd, removed: toRemove };
}

module.exports = {
	K,
	getRepo,
	ensureRepo,
	saveRepo,
	listRepos,
	getIssues,
	saveIssues,
	getCommentsCache,
	saveCommentsCache,
	getSubscription,
	setSubscription,
	getSubscribers,
	getManual,
	countManual,
	getManualItem,
	addManual,
	updateManual,
	deleteManual,
	getPostPids,
	syncPostLinks,
};
