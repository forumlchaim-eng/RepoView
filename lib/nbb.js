'use strict';

// Single indirection to NodeBB internals, so the logic in lib/ can be
// unit-tested outside of a running NodeBB (see test/helpers.js).
module.exports = function nbb(id) {
	if (global.__repoviewRequire) {
		return global.__repoviewRequire(id);
	}
	return require.main.require(id);
};
