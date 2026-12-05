'use strict';

const nbb = require('./nbb');
const store = require('./store');
const settings = require('./settings');

const user = nbb('./src/user');
const groups = nbb('./src/groups');
const posts = nbb('./src/posts');
const privileges = nbb('./src/privileges');

/**
 * Who may manage manual items / force a refresh:
 * forum admins and global moderators, members of the groups configured in the
 * ACP, and the author of a post that embeds the repository.
 */
async function canManage(uid, key) {
	uid = parseInt(uid, 10) || 0;
	if (!uid) {
		return false;
	}
	if (await user.isAdminOrGlobalMod(uid)) {
		return true;
	}
	const cfg = await settings.get();
	if (cfg.allowedGroups.length && await groups.isMemberOfAny(uid, cfg.allowedGroups)) {
		return true;
	}
	const pids = await store.getPostPids(key, 200);
	if (!pids.length) {
		return false;
	}
	const fields = await posts.getPostsFields(pids, ['uid']);
	return fields.some(p => p && parseInt(p.uid, 10) === uid);
}

/** A viewer may read the project if they can read at least one post that embeds it. */
async function canRead(uid, key) {
	uid = parseInt(uid, 10) || 0;
	if (uid && await user.isAdministrator(uid)) {
		return true;
	}
	const pids = await store.getPostPids(key, 50);
	if (!pids.length) {
		return false;
	}
	const allowed = await privileges.posts.filter('topics:read', pids, uid);
	return allowed.length > 0;
}

module.exports = { canManage, canRead };
