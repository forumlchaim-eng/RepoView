'use strict';

// What a reader can follow in a project. Stored as a bit mask per reader.
const BITS = {
	opened: 1, // a new issue was opened
	resolved: 2, // an issue was resolved
	declined: 4, // it was decided not to handle an issue
	release: 8, // a new release was published
};

function toMask(obj) {
	obj = obj || {};
	return Object.keys(BITS).reduce((mask, name) => (obj[name] === true || obj[name] === 'true' ? mask | BITS[name] : mask), 0);
}

function fromMask(mask) {
	return Object.keys(BITS).reduce((obj, name) => {
		obj[name] = (mask & BITS[name]) !== 0;
		return obj;
	}, {});
}

module.exports = { BITS, toMask, fromMask };
