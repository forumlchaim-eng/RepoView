'use strict';

const settings = require('./settings');
const { normalizeIssue, normalizeComment } = require('./classify');

const BASE = 'https://api.github.com';
const TIMEOUT_MS = 15000;
const PER_PAGE = 100;
const COMMENT_LIMIT = 50;

class GithubError extends Error {
	constructor(code, message, extra) {
		super(message || code);
		this.name = 'GithubError';
		this.code = code;
		Object.assign(this, extra);
	}
}

const rate = { remaining: null, resetAt: 0, blockedUntil: 0 };

function rateLimitResetAt() {
	return Math.max(rate.blockedUntil, rate.remaining === 0 ? rate.resetAt : 0);
}

function isRateLimited() {
	return rateLimitResetAt() > Date.now();
}

async function fetchOnce(url, headers) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
	try {
		return await fetch(url, { headers, redirect: 'manual', signal: ctrl.signal });
	} catch (err) {
		throw new GithubError('network', err.name === 'AbortError' ? 'timeout' : err.message);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The request URL is always https://api.github.com + a path built by this
 * module from validated owner/repo values. Redirects (e.g. a renamed repo)
 * are followed only when they stay on api.github.com over https.
 */
async function request(path, {
	query, etag, accept, text,
} = {}) {
	if (isRateLimited()) {
		throw new GithubError('rate_limited', 'rate limited', { retryAt: rateLimitResetAt() });
	}
	const cfg = await settings.get();
	const headers = {
		Accept: accept || 'application/vnd.github+json',
		'X-GitHub-Api-Version': '2022-11-28',
		'User-Agent': 'nodebb-plugin-repoview',
	};
	if (cfg.githubToken) {
		headers.Authorization = `Bearer ${cfg.githubToken}`;
	}
	if (etag) {
		headers['If-None-Match'] = etag;
	}

	let url = new URL(BASE + path);
	Object.entries(query || {}).forEach(([k, v]) => url.searchParams.set(k, String(v)));

	let res;
	for (let hop = 0; ; hop += 1) {
		res = await fetchOnce(url, headers);
		if (![301, 302, 307, 308].includes(res.status)) {
			break;
		}
		let next;
		try {
			next = new URL(res.headers.get('location') || '', url);
		} catch (e) {
			throw new GithubError('bad_redirect', 'invalid redirect');
		}
		if (hop >= 2 || next.protocol !== 'https:' || next.hostname !== 'api.github.com') {
			throw new GithubError('bad_redirect', 'unexpected redirect');
		}
		url = next;
	}

	const remaining = res.headers.get('x-ratelimit-remaining');
	const reset = res.headers.get('x-ratelimit-reset');
	if (remaining !== null) {
		rate.remaining = parseInt(remaining, 10);
		rate.resetAt = (parseInt(reset, 10) || 0) * 1000;
	}

	if (res.status === 304) {
		return { notModified: true };
	}
	if (res.status === 404) {
		throw new GithubError('not_found', 'not found');
	}
	if (res.status === 401) {
		throw new GithubError('bad_token', 'GitHub rejected the configured token');
	}
	if (res.status === 403 || res.status === 429) {
		const retryAfter = parseInt(res.headers.get('retry-after'), 10);
		if (retryAfter > 0) {
			rate.blockedUntil = Date.now() + (retryAfter * 1000);
		} else if (res.status === 429) {
			rate.blockedUntil = Date.now() + 60000;
		}
		if (retryAfter > 0 || res.status === 429 || remaining === '0') {
			throw new GithubError('rate_limited', 'rate limited', { retryAt: rateLimitResetAt() });
		}
		throw new GithubError('forbidden', 'forbidden');
	}
	if (!res.ok) {
		throw new GithubError('http', `HTTP ${res.status}`);
	}
	let data;
	try {
		data = text ? await res.text() : await res.json();
	} catch (e) {
		throw new GithubError('bad_response', 'invalid JSON from GitHub');
	}
	return { data, etag: res.headers.get('etag') || '' };
}

const repoPath = ({ owner, repo }) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
const githubUrl = u => (typeof u === 'string' && u.startsWith('https://github.com/') ? u : '');

/** Returns { notModified: true } or { etag, info }. Only public repositories are accepted. */
async function getRepo(parsed, etag) {
	const r = await request(repoPath(parsed), { etag });
	if (r.notModified) {
		return r;
	}
	const d = r.data || {};
	if (d.private === true || (d.visibility && d.visibility !== 'public')) {
		throw new GithubError('not_found', 'repository is not public');
	}
	if (!d.full_name || !d.owner || !d.owner.login || !githubUrl(d.html_url)) {
		throw new GithubError('bad_response', 'unexpected repository payload');
	}
	return {
		etag: r.etag,
		info: {
			fullName: d.full_name,
			name: d.name,
			owner: d.owner.login,
			description: d.description || '',
			url: d.html_url,
			pushedAt: Date.parse(d.pushed_at || d.updated_at) || 0,
			archived: d.archived ? 1 : 0,
			stars: d.stargazers_count || 0,
		},
	};
}

async function getLatestRelease(parsed) {
	let r;
	try {
		r = await request(`${repoPath(parsed)}/releases/latest`);
	} catch (err) {
		if (err.code === 'not_found') {
			return null; // no releases
		}
		throw err;
	}
	const d = r.data || {};
	if (!d.tag_name) {
		return null;
	}
	return {
		tag: String(d.tag_name).slice(0, 100),
		name: String(d.name || d.tag_name).slice(0, 200),
		url: githubUrl(d.html_url),
		publishedAt: Date.parse(d.published_at) || 0,
	};
}

/**
 * Lists issues (pull requests are dropped), newest activity first.
 * Returns { notModified: true } when page 1 is unchanged (ETag), else { items, etag }.
 */
async function listIssues(parsed, state, { etag, maxPages = 3 } = {}) {
	const items = [];
	let firstEtag = '';
	for (let page = 1; page <= maxPages; page += 1) {
		// eslint-disable-next-line no-await-in-loop
		const r = await request(`${repoPath(parsed)}/issues`, {
			query: { state, per_page: PER_PAGE, page, sort: 'updated', direction: 'desc' },
			etag: page === 1 ? etag : undefined,
		});
		if (r.notModified) {
			return { notModified: true };
		}
		if (page === 1) {
			firstEtag = r.etag;
		}
		const list = Array.isArray(r.data) ? r.data : [];
		list.filter(i => i && !i.pull_request).forEach(i => items.push(normalizeIssue(i)));
		if (list.length < PER_PAGE) {
			break;
		}
	}
	return { items, etag: firstEtag };
}

/** README as plain text (first 8000 characters), or '' when the repository has none. */
async function getReadme(parsed) {
	try {
		const r = await request(`${repoPath(parsed)}/readme`, { accept: 'application/vnd.github.raw+json', text: true });
		return typeof r.data === 'string' ? r.data.slice(0, 8000) : '';
	} catch (err) {
		if (err.code === 'not_found') {
			return '';
		}
		throw err;
	}
}

/** Comments of one issue (the first COMMENT_LIMIT of them). Returns { notModified: true } or { items, etag }. */
async function listComments(parsed, number, { etag } = {}) {
	const r = await request(`${repoPath(parsed)}/issues/${Number(number)}/comments`, { query: { per_page: PER_PAGE }, etag });
	if (r.notModified) {
		return r;
	}
	const list = Array.isArray(r.data) ? r.data : [];
	return { items: list.slice(0, COMMENT_LIMIT).map(normalizeComment), etag: r.etag };
}

function resetRateLimit() {
	rate.remaining = null;
	rate.resetAt = 0;
	rate.blockedUntil = 0;
}

module.exports = {
	GithubError, getRepo, getLatestRelease, listIssues, getReadme, listComments, isRateLimited, rateLimitResetAt, resetRateLimit,
};
