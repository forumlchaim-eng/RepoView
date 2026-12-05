'use strict';

function fail(message) {
	const err = new Error(message);
	err.status = 400;
	return err;
}

function clean(s, max) {
	if (typeof s !== 'string') {
		return '';
	}
	// eslint-disable-next-line no-control-regex
	return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

function validLink(value) {
	if (typeof value !== 'string' || value.length > 500) {
		return '';
	}
	try {
		const u = new URL(value.trim());
		if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) {
			return '';
		}
		return u.href;
	} catch (e) {
		return '';
	}
}

/** Validates the body of a manual "resolved" item. Throws a translatable error. */
function sanitizeManual(input, { now = Date.now() } = {}) {
	input = input || {};
	const title = clean(input.title, 120);
	if (!title) {
		throw fail('[[repoview:error-manual-title]]');
	}
	const description = clean(input.description, 500);

	let link = '';
	if (input.link) {
		link = validLink(input.link);
		if (!link) {
			throw fail('[[repoview:error-manual-link]]');
		}
	}

	let issueNumber = 0;
	if (input.issueNumber !== undefined && input.issueNumber !== null && input.issueNumber !== '') {
		const n = Number(input.issueNumber);
		if (!Number.isInteger(n) || n < 1 || n > 1e9) {
			throw fail('[[repoview:error-manual-issue]]');
		}
		issueNumber = n;
	}

	let date = now;
	if (input.date) {
		const d = typeof input.date === 'number' ? input.date : Date.parse(input.date);
		if (!Number.isFinite(d) || d < 0 || d > now + 86400000) {
			throw fail('[[repoview:error-manual-date]]');
		}
		date = d;
	}
	return { title, description, link, issueNumber, date };
}

module.exports = { sanitizeManual };
