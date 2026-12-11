'use strict';

const nconf = require.main.require('nconf');
const winston = require.main.require('winston');
const meta = require.main.require('./src/meta');
const translator = require.main.require('./src/translator');
const routeHelpers = require.main.require('./src/routes/helpers');

const controllers = require('./lib/controllers');
const store = require('./lib/store');
const sync = require('./lib/sync');
const settings = require('./lib/settings');
const embed = require('./lib/embed');
const { parseRepoKey } = require('./lib/validate');

const MAX_REPOS_PER_POST = 3;
const API = '/api/v3/plugins/repoview';

const Plugin = {};

Plugin.init = async function (params) {
	const { router, middleware } = params;

	routeHelpers.setupAdminPageRoute(router, '/admin/plugins/repoview', [], controllers.renderAdmin);

	const loggedIn = [middleware.ensureLoggedIn];
	routeHelpers.setupApiRoute(router, 'post', `${API}/preview`, loggedIn, controllers.preview);
	routeHelpers.setupApiRoute(router, 'get', `${API}/:owner/:repo`, [], controllers.getProject);
	routeHelpers.setupApiRoute(router, 'get', `${API}/:owner/:repo/issue/:number`, [], controllers.getIssue);
	routeHelpers.setupApiRoute(router, 'get', `${API}/:owner/:repo/issue/:number/comments`, [], controllers.getComments);
	routeHelpers.setupApiRoute(router, 'post', `${API}/:owner/:repo/translate`, [], controllers.translate);
	routeHelpers.setupApiRoute(router, 'post', `${API}/:owner/:repo/summary`, [], controllers.summarize);
	routeHelpers.setupApiRoute(router, 'put', `${API}/:owner/:repo/subscription`, loggedIn, controllers.subscribe);
	routeHelpers.setupApiRoute(router, 'post', `${API}/:owner/:repo/refresh`, loggedIn, controllers.refresh);
	routeHelpers.setupApiRoute(router, 'post', `${API}/:owner/:repo/manual`, loggedIn, controllers.addManual);
	routeHelpers.setupApiRoute(router, 'put', `${API}/:owner/:repo/manual/:id`, loggedIn, controllers.updateManual);
	routeHelpers.setupApiRoute(router, 'delete', `${API}/:owner/:repo/manual/:id`, loggedIn, controllers.deleteManual);

	// Polling runs on one process only (NodeBB's convention for background jobs).
	if (nconf.get('runJobs')) {
		sync.start();
	}
	winston.info('[plugin/repoview] initialised');
};

Plugin.addAdminNav = async function (header) {
	header.plugins.push({
		route: '/plugins/repoview',
		icon: 'fa-github',
		name: 'RepoView',
	});
	return header;
};

// readers choose in their settings page whether they get these as forum notifications and/or emails
Plugin.notificationTypes = async function (data) {
	data.types.push(
		'notificationType_repoview-release',
		'notificationType_repoview-opened',
		'notificationType_repoview-resolved',
		'notificationType_repoview-declined'
	);
	return data;
};

Plugin.composerFormatting = async function (data) {
	data.options.push({
		name: 'repoview',
		className: 'fa fa-brands fa-github',
		title: '[[repoview:composer-button]]',
		mobile: true,
		visibility: {
			main: true, reply: true, desktop: true, mobile: true,
		},
	});
	return data;
};

/** Turns [repoview:owner/repo] tokens into the "view project status" button. */
Plugin.parsePost = async function (data) {
	const post = data && data.postData;
	if (!post || typeof post.content !== 'string' || !post.content.includes('[repoview:')) {
		return data;
	}
	const label = await translator.translate('[[repoview:view-status]]', meta.config.defaultLang || 'en-GB');
	post.content = embed.renderEmbeds(post.content, { label });
	return data;
};

async function indexPost(post) {
	if (!post || !post.pid || typeof post.content !== 'string') {
		return;
	}
	const keys = embed.extractKeys(post.content, MAX_REPOS_PER_POST);
	const cfg = await settings.get();
	const known = new Set(await store.listRepos());

	const allowed = [];
	for (const key of keys) {
		if (known.has(key) || known.size < cfg.maxRepos) {
			allowed.push(key);
			known.add(key);
		}
	}
	for (const key of allowed) {
		// eslint-disable-next-line no-await-in-loop
		if (await store.ensureRepo(parseRepoKey(key))) {
			sync.enqueue(key);
		}
	}
	await store.syncPostLinks(post.pid, allowed);
}

function safely(fn) {
	return async function (data) {
		try {
			await fn(data);
		} catch (err) {
			winston.error(`[plugin/repoview] ${err.stack || err}`);
		}
	};
}

Plugin.onPostSave = safely(data => indexPost(data.post));
Plugin.onPostEdit = safely(data => indexPost(data.post));
Plugin.onPostPurge = safely(data => store.syncPostLinks(data.post.pid, []));
Plugin.onSettingsSet = async function (data) {
	if (data && data.plugin === 'repoview') {
		settings.invalidate();
	}
};

module.exports = Plugin;
