'use strict';

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

function validOwner(s) {
	return typeof s === 'string' && OWNER_RE.test(s);
}

function validRepo(s) {
	return typeof s === 'string' && REPO_RE.test(s) && s !== '.' && s !== '..' && !s.endsWith('.git');
}

function make(owner, repo) {
	return {
		owner: owner.toLowerCase(),
		repo: repo.toLowerCase(),
		key: `${owner}/${repo}`.toLowerCase(),
		url: `https://github.com/${owner}/${repo}`,
	};
}

/**
 * Accepts only the main URL of a repository on github.com,
 * e.g. https://github.com/owner/repository (a trailing slash, ".git",
 * a query string or a hash are tolerated and ignored).
 * Returns { owner, repo, key, url } or null.
 * The user's input is never used as a request URL: the GitHub API URL is
 * always built from the validated owner/repo (see github.js).
 */
function parseRepoUrl(input) {
	if (typeof input !== 'string') {
		return null;
	}
	const raw = input.trim();
	if (!raw || raw.length > 300) {
		return null;
	}
	let url;
	try {
		url = new URL(raw);
	} catch (e) {
		return null;
	}
	if (url.protocol !== 'https:') {
		return null;
	}
	if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
		return null;
	}
	if (url.username || url.password || url.port) {
		return null;
	}
	const parts = url.pathname.split('/').filter(Boolean);
	if (parts.length !== 2) {
		return null;
	}
	const owner = parts[0];
	let repo = parts[1];
	if (repo.endsWith('.git')) {
		repo = repo.slice(0, -4);
	}
	if (!validOwner(owner) || !validRepo(repo)) {
		return null;
	}
	return make(owner, repo);
}

/** Parses an "owner/repo" key (as stored in post tokens and the database). */
function parseRepoKey(key) {
	if (typeof key !== 'string' || key.length > 200) {
		return null;
	}
	const m = /^([^/]+)\/([^/]+)$/.exec(key);
	if (!m || !validOwner(m[1]) || !validRepo(m[2])) {
		return null;
	}
	return make(m[1], m[2]);
}

module.exports = { parseRepoUrl, parseRepoKey, validOwner, validRepo };
