'use strict';

// Test doubles for the parts of NodeBB that lib/ talks to. The fake database
// mimics Redis by returning every value as a string, which catches missing
// number parsing.

function makeDb() {
	const objs = new Map();
	const sets = new Map();
	const zsets = new Map();
	const asList = v => (Array.isArray(v) ? v : [v]);
	const zget = k => zsets.get(k) || new Map();

	return {
		async getObject(k) {
			const o = objs.get(k);
			return o ? { ...o } : null;
		},
		async getObjects(keys) {
			return keys.map((k) => {
				const o = objs.get(k);
				return o ? { ...o } : null;
			});
		},
		async setObject(k, data) {
			const cur = objs.get(k) || {};
			Object.entries(data).forEach(([f, v]) => {
				cur[f] = String(v);
			});
			objs.set(k, cur);
		},
		async incrObjectField(k, f) {
			const cur = objs.get(k) || {};
			cur[f] = String((parseInt(cur[f], 10) || 0) + 1);
			objs.set(k, cur);
			return parseInt(cur[f], 10);
		},
		async getObjectField(k, f) {
			const o = objs.get(k);
			return o && o[f] !== undefined ? o[f] : null;
		},
		async getObjectFields(k, fields) {
			const o = objs.get(k) || {};
			const out = {};
			fields.forEach((f) => {
				out[f] = o[f] !== undefined ? o[f] : null;
			});
			return out;
		},
		async incrObjectFieldBy(k, f, v) {
			const cur = objs.get(k) || {};
			cur[f] = String((parseInt(cur[f], 10) || 0) + v);
			objs.set(k, cur);
			return parseInt(cur[f], 10);
		},
		async deleteObjectField(k, f) {
			const o = objs.get(k);
			if (o) {
				delete o[f];
			}
		},
		async delete(k) {
			objs.delete(k);
			sets.delete(k);
			zsets.delete(k);
		},
		async setAdd(k, v) {
			const s = sets.get(k) || new Set();
			asList(v).forEach(x => s.add(String(x)));
			sets.set(k, s);
		},
		async setRemove(k, v) {
			const s = sets.get(k);
			if (s) {
				asList(v).forEach(x => s.delete(String(x)));
			}
		},
		async getSetMembers(k) {
			return [...(sets.get(k) || [])];
		},
		async sortedSetAdd(k, score, value) {
			const z = zsets.get(k) || new Map();
			z.set(String(value), score);
			zsets.set(k, z);
		},
		async sortedSetRemove(k, value) {
			zget(k).delete(String(value));
		},
		async sortedSetCard(k) {
			return zget(k).size;
		},
		async getSortedSetRevRange(k, start, stop) {
			const all = [...zget(k).entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
			return all.slice(start, stop === -1 ? undefined : stop + 1);
		},
	};
}

function install({ settings = {} } = {}) {
	const fired = [];
	const db = makeDb();
	const modules = {
		'./src/database': db,
		'./src/meta': { settings: { get: async () => settings } },
		winston: { info() {}, warn() {}, error() {}, verbose() {} },
		'./src/plugins': { hooks: { fire: async (name, payload) => { fired.push({ name, payload }); } } },
	};
	global.__repoviewRequire = (id) => {
		if (!modules[id]) {
			throw new Error(`test double missing for ${id}`);
		}
		return modules[id];
	};
	return { db, fired, modules };
}

function response(status, body, headers = {}) {
	const lower = {};
	Object.entries(headers).forEach(([k, v]) => {
		lower[k.toLowerCase()] = String(v);
	});
	return {
		status,
		ok: status >= 200 && status < 300,
		headers: { get: name => (lower[name.toLowerCase()] !== undefined ? lower[name.toLowerCase()] : null) },
		json: async () => body,
	};
}

/** Installs a fake global fetch; returns the list of requests it saw. */
function mockFetch(handler) {
	const calls = [];
	global.fetch = async (url, opts) => {
		const call = { url: String(url), headers: (opts && opts.headers) || {}, opts };
		calls.push(call);
		return handler(call);
	};
	return calls;
}

module.exports = { install, mockFetch, response };
