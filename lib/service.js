'use strict';

const nbb = require('./nbb');

const db = nbb('./src/database');

const TIMEOUT_MS = 30000;

/** Error from an outside service (translation or AI). `code` is machine readable; the message is safe to log. */
class ServiceError extends Error {
	constructor(code, message) {
		super(message || code);
		this.name = 'ServiceError';
		this.code = code;
	}
}

/**
 * POSTs JSON and returns the parsed answer. Error messages are generic on purpose:
 * they must never contain the URL or the headers (they can hold API keys).
 */
async function postJson(url, body, headers = {}) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
	let res;
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'User-Agent': 'nodebb-plugin-repoview', ...headers },
			body: JSON.stringify(body),
			redirect: 'manual',
			signal: ctrl.signal,
		});
	} catch (err) {
		throw new ServiceError('network', err.name === 'AbortError' ? 'timeout' : 'network error');
	} finally {
		clearTimeout(timer);
	}
	if (!res.ok) {
		throw new ServiceError('http', `HTTP ${res.status}`);
	}
	try {
		return await res.json();
	} catch (e) {
		throw new ServiceError('bad_response', 'invalid JSON from the service');
	}
}

/** Monthly cap on characters sent to a service (0 = unlimited). */
async function reserve(usageKey, chars, cap) {
	if (!cap) {
		return;
	}
	const month = new Date().toISOString().slice(0, 7);
	const used = parseInt(await db.getObjectField(usageKey, month), 10) || 0;
	if (used + chars > cap) {
		throw new ServiceError('limit', 'monthly limit reached');
	}
	await db.incrObjectFieldBy(usageKey, month, chars);
}

module.exports = { ServiceError, postJson, reserve };
