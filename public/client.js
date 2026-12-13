'use strict';

/* global $, require, config, app */

(function () {
	const API = '/plugins/repoview';

	function esc(value) {
		// "[" is escaped too, so user content can never be read as a [[translation]] key
		return String(value == null ? '' : value).replace(/[&<>"'[]/g, c => ({
			'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;', '[': '&#91;',
		}[c]));
	}

	function safeUrl(url) {
		try {
			const u = new URL(url);
			return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
		} catch (e) {
			return '';
		}
	}

	function fmtDate(ms) {
		if (!ms) {
			return '';
		}
		const lang = (window.config && config.userLang) || undefined;
		try {
			return new Date(ms).toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' });
		} catch (e) {
			return new Date(ms).toDateString();
		}
	}

	function fmtDateTime(ms) {
		if (!ms) {
			return '';
		}
		const lang = (window.config && config.userLang) || undefined;
		try {
			return new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
		} catch (e) {
			return new Date(ms).toString();
		}
	}

	// NodeBB's webpack build refuses require() calls with a non-literal module list,
	// so modules are loaded through app.require() (a Promise), like the core plugins do.
	// Rejects (instead of hanging forever) when a module cannot be loaded.
	function load(deps) {
		return Promise.all(deps.map(dep => app.require(dep)));
	}

	async function translate(text) {
		const [translator] = await load(['translator']);
		return new Promise((resolve) => {
			translator.translate(text, resolve);
		});
	}

	/**
	 * Dialogs: NodeBB 4 exposes them through the "modals" module (a wrapper around
	 * bootbox); older versions expose "bootbox" directly. Both accept the same options.
	 */
	async function dialogImpl(method) {
		try {
			const [modals] = await load(['modals']);
			if (modals && typeof modals[method] === 'function') {
				return modals;
			}
		} catch (err) {
			console.warn('[repoview] "modals" module not available, trying "bootbox"', err);
		}
		const [bootbox] = await load(['bootbox']);
		return bootbox;
	}

	async function openDialog(opts) {
		const impl = await dialogImpl('dialog');
		return await impl.dialog(opts);
	}

	async function confirmDialog(message) {
		const impl = await dialogImpl('confirm');
		return new Promise((resolve) => {
			impl.confirm({ message, callback: resolve });
		});
	}

	async function showError(err) {
		console.error('[repoview]', err);
		try {
			const [alerts] = await load(['alerts']);
			alerts.error(err && err.message ? err.message : String(err));
		} catch (e) {
			// nothing else we can do
		}
	}

	/* ------------------------------------------------------------------ *
	 * Content translation (the reader picks English or Hebrew; the server does the work)
	 * ------------------------------------------------------------------ */

	const LANG_KEY = 'repoview:lang';
	const LANG_NAMES = { en: 'English', he: 'עברית' };

	function readLang() {
		try {
			const v = window.localStorage.getItem(LANG_KEY);
			return v === 'en' || v === 'he' ? v : '';
		} catch (e) {
			return '';
		}
	}

	function saveLang(lang) {
		try {
			if (lang) {
				window.localStorage.setItem(LANG_KEY, lang);
			} else {
				window.localStorage.removeItem(LANG_KEY);
			}
		} catch (e) {
			// storage can be unavailable: the choice is simply not remembered
		}
	}

	// what the server translated (nothing when the text was already in the chosen language)
	function tIssue(state, number, field, original) {
		const t = state.lang && state.trIssues[number];
		return t && t[field] ? t[field] : original;
	}

	function tManual(state, id, field, original) {
		const t = state.lang && state.trManual[id];
		return t && t[field] ? t[field] : original;
	}

	const scopeFor = tab => (tab === 'details' ? 'details' : tab === 'open' ? 'open' : 'closed');

	function translateMenuHtml(lang) {
		const item = (code, label) => `<li><button type="button" class="dropdown-item d-flex justify-content-between align-items-center gap-3" data-rv-lang="${code}"><span>${label}</span>${lang === code ? '<i class="fa fa-check"></i>' : ''}</button></li>`;
		return `<div class="dropdown repoview-translate">
			<button type="button" class="btn btn-sm btn-outline-secondary dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false"><i class="fa fa-language"></i> [[repoview:translate-button]]</button>
			<ul class="dropdown-menu dropdown-menu-end">
				${item('en', LANG_NAMES.en)}
				${item('he', LANG_NAMES.he)}
				<li><hr class="dropdown-divider"></li>
				${item('', '[[repoview:translate-original]]')}
			</ul>
		</div>`;
	}

	function translateBar(state) {
		if (!state.lang) {
			return '';
		}
		return `<div class="repoview-translate-bar small text-muted d-flex flex-wrap align-items-center gap-2 mt-2">
			<i class="fa ${state.translating ? 'fa-spinner fa-spin' : 'fa-language'}"></i>
			<span>${state.translating ? '[[repoview:translating]]' : '[[repoview:translated-note]]'} (${esc(LANG_NAMES[state.lang])})</span>
			<a href="#" data-rv="lang-off">[[repoview:show-original]]</a>
		</div>`;
	}

	/* ------------------------------------------------------------------ *
	 * Project status modal
	 * ------------------------------------------------------------------ */

	function linkButton(url) {
		const href = safeUrl(url);
		return href ?
			`<a class="btn btn-sm btn-outline-secondary" href="${esc(href)}" target="_blank" rel="noopener noreferrer">[[repoview:open-on-github]] <i class="fa fa-external-link"></i></a>` :
			'';
	}

	function fullButton(number) {
		return `<button type="button" class="btn btn-sm btn-outline-secondary" data-rv="view-issue" data-number="${Number(number)}"><i class="fa fa-expand"></i> [[repoview:issue-view-full]]</button>`;
	}

	function summaryButton(number) {
		return `<button type="button" class="btn btn-sm btn-outline-secondary" data-rv="summarize-issue" data-number="${Number(number)}"><i class="fa fa-wand-magic-sparkles"></i> [[repoview:summary-button]]</button>`;
	}

	// the language of the reader's NodeBB account: summaries are written in it
	const userLang = () => (window.config && config.userLang) || 'en-GB';

	/** The bell: which events of the project the reader wants to hear about (or a login prompt for guests). */
	function bellMenuHtml(d) {
		const rel = (window.config && config.relative_path) || '';
		const sub = d.subscription;
		if (!sub) {
			return `<div class="dropdown repoview-bell">
				<button type="button" class="btn btn-sm btn-outline-secondary" data-bs-toggle="dropdown" data-bs-auto-close="outside" aria-expanded="false" title="[[repoview:notify-button]]"><i class="fa-regular fa-bell"></i></button>
				<div class="dropdown-menu dropdown-menu-end p-3">
					<p class="small mb-2">[[repoview:notify-login]]</p>
					<a class="btn btn-sm btn-dark" href="${esc(`${rel}/login`)}">[[repoview:notify-login-button]]</a>
				</div>
			</div>`;
		}
		const slug = typeof app !== 'undefined' && app.user && app.user.userslug;
		const box = (name, label) => `<div class="form-check mb-1">
				<input class="form-check-input" type="checkbox" id="rv-n-${name}" data-rv-notify="${name}"${sub[name] ? ' checked' : ''}>
				<label class="form-check-label" for="rv-n-${name}">[[repoview:${label}]]</label>
			</div>`;
		const any = Object.values(sub).some(Boolean);
		return `<div class="dropdown repoview-bell">
			<button type="button" class="btn btn-sm btn-outline-secondary" data-bs-toggle="dropdown" data-bs-auto-close="outside" aria-expanded="false" title="[[repoview:notify-button]]"><i class="${any ? 'fa-solid' : 'fa-regular'} fa-bell"></i></button>
			<div class="dropdown-menu dropdown-menu-end p-3 repoview-bell-menu">
				<div class="fw-semibold small mb-2">[[repoview:notify-heading]]</div>
				${box('opened', 'notify-opened')}
				${box('resolved', 'notify-resolved')}
				${box('declined', 'notify-declined')}
				${box('release', 'notify-release')}
				${slug ? `<hr class="my-2"><a class="small" href="${esc(`${rel}/user/${slug}/settings`)}">[[repoview:notify-settings]]</a>` : ''}
			</div>
		</div>`;
	}

	function syncNotice(d) {
		const s = d.sync.status;
		if (!d.sync.lastSync) {
			if (s === 'not_found') {
				return '<div class="alert alert-warning">[[repoview:sync-not-found]]</div>';
			}
			return '<div class="alert alert-info d-flex justify-content-between align-items-center gap-2">' +
				'<span>[[repoview:sync-pending]]</span>' +
				'<button type="button" class="btn btn-sm btn-outline-secondary" data-rv="reload">[[repoview:reload]]</button></div>';
		}
		if (s === 'rate_limited') {
			return '<div class="alert alert-warning">[[repoview:sync-rate-limited]]</div>';
		}
		if (s === 'not_found') {
			return '<div class="alert alert-warning">[[repoview:sync-not-found]]</div>';
		}
		if (s === 'error') {
			return '<div class="alert alert-warning">[[repoview:sync-stale]]</div>';
		}
		return '';
	}

	function detailsTab(d, state) {
		const r = d.repo;
		const row = (label, value) => `<dt class="col-sm-4">[[repoview:${label}]]</dt><dd class="col-sm-8 mb-2">${value}</dd>`;
		const repoLink = safeUrl(r.url);
		let rel = '<span class="text-muted">[[repoview:no-release]]</span>';
		if (d.release) {
			const relUrl = safeUrl(d.release.url);
			const name = esc(d.release.name || d.release.tag);
			rel = (relUrl ? `<a href="${esc(relUrl)}" target="_blank" rel="noopener noreferrer">${name}</a>` : name) +
				(d.release.publishedAt ? ` <span class="text-muted">· ${esc(fmtDate(d.release.publishedAt))}</span>` : '');
		}
		let html = syncNotice(d);
		html += '<dl class="row mb-0">';
		html += row('field-name', `<strong>${esc(r.name)}</strong>`);
		const description = state.lang && state.trDesc ? state.trDesc : r.description;
		const aiButton = d.ai && d.ai.enabled ?
			'<div class="mt-2"><button type="button" class="btn btn-sm btn-outline-primary" data-rv="summarize-repo"><i class="fa fa-wand-magic-sparkles"></i> [[repoview:summary-repo-button]]</button></div>' : '';
		html += row('field-description', (description ? esc(description) : '<span class="text-muted">[[repoview:no-description]]</span>') + aiButton);
		html += row('field-owner', esc(r.owner));
		html += row('field-repo', `<span dir="ltr">${esc(r.fullName)}</span>`);
		html += row('field-link', repoLink ? `<a href="${esc(repoLink)}" dir="ltr" target="_blank" rel="noopener noreferrer">${esc(repoLink)}</a>` : '');
		html += row('field-updated', r.updatedAt ? esc(fmtDate(r.updatedAt)) : '—');
		const relHref = d.release ? safeUrl(d.release.url) : '';
		const download = relHref ?
			` <a class="btn btn-sm btn-dark ms-2" href="${esc(relHref)}" target="_blank" rel="noopener noreferrer"><i class="fa fa-download"></i> [[repoview:release-download]]</a>` : '';
		html += row('field-release', rel + download);
		html += '</dl>';
		html += '<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mt-3 pt-3 border-top">';
		html += `<small class="text-muted">${d.sync.lastSync ? `[[repoview:last-synced]] ${esc(fmtDateTime(d.sync.lastSync))}` : ''}</small>`;
		if (d.canManage) {
			html += '<button type="button" class="btn btn-sm btn-outline-secondary" data-rv="refresh"><i class="fa fa-refresh"></i> [[repoview:refresh]]</button>';
		}
		html += '</div>';
		return html;
	}

	function openTab(d, state) {
		const head = '<div class="mb-3"><button type="button" class="btn btn-sm btn-primary" data-rv="new-issue"><i class="fa fa-plus"></i> [[repoview:issue-new]]</button></div>';
		if (!d.open.length) {
			return `${head}<p class="text-center text-muted py-4">[[repoview:empty-open]]</p>`;
		}
		return head + d.open.map(i => `<div class="repoview-card repoview-card-open">
			<div class="d-flex justify-content-between align-items-start gap-2">
				<h6 class="mb-1" dir="auto">${esc(tIssue(state, i.number, 'title', i.title))}</h6>
				<span class="badge text-bg-secondary flex-shrink-0">[[repoview:issue-number, ${Number(i.number)}]]</span>
			</div>
			${i.summary ? `<p class="mb-2 text-muted small" dir="auto">${esc(tIssue(state, i.number, 'summary', i.summary))}</p>` : ''}
			<div class="d-flex flex-wrap align-items-center gap-2">
				${fullButton(i.number)}
				${summaryButton(i.number)}
				${linkButton(i.url)}
			</div>
		</div>`).join('');
	}

	const BADGES = {
		fixed: ['text-bg-success', 'badge-fixed'],
		duplicate: ['text-bg-secondary', 'badge-duplicate'],
		wontfix: ['text-bg-secondary', 'badge-wontfix'],
		other: ['text-bg-light border', 'badge-other'],
	};

	function resolvedCard(item, canManage, state) {
		if (item.type === 'manual') {
			const links = [];
			if (item.issueUrl) {
				links.push(linkButton(item.issueUrl).replace('[[repoview:open-on-github]]', `[[repoview:issue-number, ${Number(item.issueNumber)}]]`));
			}
			if (item.link && safeUrl(item.link)) {
				links.push(`<a class="btn btn-sm btn-outline-secondary" href="${esc(safeUrl(item.link))}" target="_blank" rel="noopener noreferrer" dir="ltr">[[repoview:open-link]] <i class="fa fa-external-link"></i></a>`);
			}
			return `<div class="repoview-card repoview-card-manual">
				<div class="d-flex justify-content-between align-items-start gap-2">
					<h6 class="mb-1" dir="auto">${esc(tManual(state, item.id, 'title', item.title))}</h6>
					<span class="badge text-bg-info flex-shrink-0">[[repoview:badge-manual]]</span>
				</div>
				${item.description ? `<p class="mb-2 text-muted small" dir="auto">${esc(tManual(state, item.id, 'description', item.description))}</p>` : ''}
				<div class="d-flex flex-wrap align-items-center gap-2">
					<small class="text-muted me-auto">${esc(fmtDate(item.date))}</small>
					${links.join('')}
					${canManage ? `<button type="button" class="btn btn-sm btn-outline-primary" data-rv="edit" data-id="${Number(item.id)}">[[repoview:manual-edit]]</button>
					<button type="button" class="btn btn-sm btn-outline-danger" data-rv="delete" data-id="${Number(item.id)}">[[repoview:manual-delete]]</button>` : ''}
				</div>
			</div>`;
		}
		const badge = BADGES[item.reason] || BADGES.other;
		return `<div class="repoview-card repoview-card-${esc(item.reason in BADGES ? item.reason : 'other')}">
			<div class="d-flex justify-content-between align-items-start gap-2">
				<h6 class="mb-1" dir="auto">${esc(tIssue(state, item.number, 'title', item.title))}</h6>
				<span class="badge ${badge[0]} flex-shrink-0">[[repoview:${badge[1]}]]</span>
			</div>
			${item.summary ? `<p class="mb-2 text-muted small" dir="auto">${esc(tIssue(state, item.number, 'summary', item.summary))}</p>` : ''}
			<div class="d-flex flex-wrap align-items-center gap-2">
				<small class="text-muted me-auto">${esc(fmtDate(item.date))} · [[repoview:issue-number, ${Number(item.number)}]]</small>
				${fullButton(item.number)}
				${summaryButton(item.number)}
				${linkButton(item.url)}
			</div>
		</div>`;
	}

	// Only used to edit an existing manual item (new items cannot be added from the dialog any more).
	function formHtml(item) {
		const v = item || {};
		const date = v.date ? new Date(v.date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
		return `<div class="repoview-form" data-id="${v.id ? Number(v.id) : ''}">
			<h6 class="mb-3">[[repoview:manual-edit]]</h6>
			<div class="mb-3"><label class="form-label">[[repoview:manual-title]]</label>
				<input type="text" class="form-control" data-f="title" maxlength="120" value="${esc(v.title || '')}"></div>
			<div class="mb-3"><label class="form-label">[[repoview:manual-desc]]</label>
				<textarea class="form-control" data-f="description" rows="3" maxlength="500">${esc(v.description || '')}</textarea></div>
			<div class="row g-3 mb-3">
				<div class="col-sm-6"><label class="form-label">[[repoview:manual-date]]</label>
					<input type="date" class="form-control" data-f="date" value="${esc(date)}"></div>
				<div class="col-sm-6"><label class="form-label">[[repoview:manual-issue]]</label>
					<input type="number" min="1" class="form-control" data-f="issueNumber" value="${v.issueNumber ? Number(v.issueNumber) : ''}"></div>
			</div>
			<div class="mb-3"><label class="form-label">[[repoview:manual-link]]</label>
				<input type="url" dir="ltr" class="form-control" data-f="link" maxlength="500" value="${esc(v.link || '')}" placeholder="https://"></div>
			<div class="d-flex gap-2">
				<button type="button" class="btn btn-primary" data-rv="save">[[repoview:manual-save]]</button>
				<button type="button" class="btn btn-link" data-rv="cancel">[[repoview:manual-cancel]]</button>
			</div>
		</div>`;
	}

	function resolvedTab(d, state) {
		if (state.editing !== null) {
			return formHtml(state.editing);
		}
		return d.resolved.length ?
			d.resolved.map(i => resolvedCard(i, d.canManage, state)).join('') :
			'<p class="text-center text-muted py-4">[[repoview:empty-done]]</p>';
	}

	function declinedTab(d, state) {
		return d.declined.length ?
			d.declined.map(i => resolvedCard(i, d.canManage, state)).join('') :
			'<p class="text-center text-muted py-4">[[repoview:empty-declined]]</p>';
	}

	function modalHtml(d, state) {
		const tab = (id, label, count) => `<li class="nav-item" role="presentation">
			<button type="button" class="nav-link${state.tab === id ? ' active' : ''}" data-bs-toggle="tab" data-bs-target="#rv-${id}" data-tab="${id}" role="tab">
				[[repoview:${label}]]${count === null ? '' : ` <span class="badge rounded-pill text-bg-secondary">${count}</span>`}
			</button></li>`;
		const pane = (id, body) => `<div class="tab-pane fade${state.tab === id ? ' show active' : ''}" id="rv-${id}" role="tabpanel">${body}</div>`;
		return `<ul class="nav nav-tabs repoview-tabs flex-nowrap" role="tablist">
				${tab('details', 'tab-details', null)}
				${tab('open', 'tab-open', d.open.length)}
				${tab('done', 'tab-done', d.resolved.length)}
				${tab('declined', 'tab-declined', d.declined.length)}
			</ul>
			${translateBar(state)}
			<div class="tab-content pt-3">
				${pane('details', detailsTab(d, state))}
				${pane('open', openTab(d, state))}
				${pane('done', resolvedTab(d, state))}
				${pane('declined', declinedTab(d, state))}
			</div>`;
	}

	/* ---------- full text of one issue ---------- */

	const ROLES = {
		OWNER: ['text-bg-dark', 'role-owner'],
		MEMBER: ['text-bg-primary', 'role-member'],
		COLLABORATOR: ['text-bg-primary', 'role-member'],
		CONTRIBUTOR: ['text-bg-secondary', 'role-contributor'],
	};

	function commentHtml(c, view) {
		const tr = view.showTr && view.commentsTr && view.commentsTr[c.id];
		const text = tr && tr.body ? tr.body : c.body;
		const role = c.bot ? ['text-bg-light border', 'role-bot'] : ROLES[c.association];
		const link = safeUrl(c.url);
		return `<div class="repoview-comment">
			<div class="d-flex flex-wrap align-items-center gap-2 mb-1">
				<i class="fa-regular fa-comment text-muted"></i>
				<strong dir="ltr">${esc(c.author)}</strong>
				${role ? `<span class="badge ${role[0]}">[[repoview:${role[1]}]]</span>` : ''}
				<small class="text-muted ms-auto">${esc(fmtDate(c.createdAt))}</small>
			</div>
			${text ? `<div class="repoview-fulltext repoview-comment-body" dir="auto">${esc(text)}</div>` : ''}
			${link ? `<a class="small" href="${esc(link)}" target="_blank" rel="noopener noreferrer" dir="ltr">GitHub <i class="fa fa-external-link"></i></a>` : ''}
		</div>`;
	}

	function commentsHtml(view) {
		const i = view.issue;
		if (!i.comments) {
			return '';
		}
		const c = view.comments;
		let html = `<h6 class="mt-4 mb-3"><i class="fa-regular fa-comments"></i> [[repoview:comments-title, ${Number(i.comments)}]]</h6>`;
		if (!c) {
			return `${html}<p class="text-muted small"><i class="fa fa-spinner fa-spin"></i> [[repoview:comments-loading]]</p>`;
		}
		if (c.error) {
			return `${html}<div class="alert alert-warning small">${esc(c.error)}</div>`;
		}
		if (c.stale) {
			html += '<div class="alert alert-warning small">[[repoview:comments-stale]]</div>';
		}
		html += c.items.map(x => commentHtml(x, view)).join('');
		if (c.truncated) {
			html += `<p class="small text-muted">[[repoview:comments-truncated, ${c.items.length}, ${Number(c.total)}]] ${linkButton(i.url).replace('[[repoview:open-on-github]]', '[[repoview:comments-view-all]]')}</p>`;
		}
		return html;
	}

	function issueDetailHtml(view) {
		const i = view.issue;
		const hasTr = Boolean(view.tr || view.commentsTr);
		const t = view.showTr && view.tr ? view.tr : null;
		const title = t && t.title ? t.title : i.title;
		const text = t && t.body ? t.body : i.body;
		const stateBadge = i.state === 'closed' ? (BADGES[i.reason] || BADGES.other) : ['text-bg-warning', 'issue-state-open'];
		const dates = [`[[repoview:issue-opened]] ${esc(fmtDate(i.createdAt))}`];
		if (i.state === 'closed' && i.closedAt) {
			dates.push(`[[repoview:issue-closed]] ${esc(fmtDate(i.closedAt))}`);
		}
		const labels = (i.labels || []).map(l => `<span class="badge text-bg-light border">${esc(l)}</span>`).join(' ');
		const body = text ?
			`<div class="repoview-fulltext" dir="auto">${esc(text)}</div>` :
			'<p class="text-muted">[[repoview:issue-no-body]]</p>';
		const bar = hasTr ? `<div class="small text-muted d-flex flex-wrap align-items-center gap-2 mb-2">
				<i class="fa fa-language"></i>
				<span>${view.showTr ? `[[repoview:translated-note]] (${esc(LANG_NAMES[view.lang])})` : ''}</span>
				<a href="#" data-rv="toggle-original">${view.showTr ? '[[repoview:show-original]]' : '[[repoview:show-translation]]'}</a>
			</div>` : '';
		return `<div class="d-flex justify-content-between align-items-start gap-2 mb-1">
				<h5 class="mb-0" dir="auto">${esc(title)}</h5>
				<span class="badge ${stateBadge[0]} flex-shrink-0">[[repoview:${stateBadge[1]}]]</span>
			</div>
			<div class="small text-muted mb-2">[[repoview:issue-number, ${Number(i.number)}]] \u00b7 ${dates.join(' \u00b7 ')}</div>
			${bar}
			${labels ? `<div class="mb-3">${labels}</div>` : ''}
			${body}
			<div class="mt-3 d-flex flex-wrap gap-2">${summaryButton(i.number)} ${linkButton(i.url)}</div>
			${commentsHtml(view)}`;
	}

	/* ---------- short summary (AI engine when connected, otherwise the beginning of the text) ---------- */

	function summaryHtml(r) {
		return `<div class="mb-2"><span class="badge ${r.ai ? 'text-bg-primary' : 'text-bg-secondary'}"><i class="fa fa-wand-magic-sparkles"></i> [[repoview:${r.ai ? 'summary-ai-badge' : 'summary-basic-badge'}]]</span></div>
			<div class="repoview-summary-text" dir="auto">${esc(r.text)}</div>
			<p class="small text-muted mt-3 mb-0">[[repoview:${r.ai ? 'summary-ai-note' : 'summary-basic-note'}]]</p>`;
	}

	async function openSummaryDialog(key, scope, number) {
		const [api] = await load(['api']);
		const [title, loading] = await Promise.all([
			translate(scope === 'repo' ? '[[repoview:summary-repo-title]]' : '[[repoview:summary-issue-title]]'),
			translate('[[repoview:summarizing]]'),
		]);
		const dlg = await openDialog({
			title: esc(title),
			message: `<div class="repoview-summary-body"><p class="text-center text-muted py-4"><i class="fa fa-spinner fa-spin"></i> ${esc(loading)}</p></div>`,
			className: 'repoview-modal',
			onEscape: true,
			backdrop: true,
		});
		const target = dlg.find('.repoview-summary-body');
		try {
			const r = await api.post(`${API}/${key}/summary`, { scope, number, lang: userLang() });
			target.html(await translate(summaryHtml(r)));
		} catch (err) {
			target.html(`<div class="alert alert-danger">${esc(await translate(err.message || String(err)))}</div>`);
		}
	}

	async function openIssueDialog(key, number, lang) {
		const [api] = await load(['api']);
		const [title, loading] = await Promise.all([
			translate('[[repoview:issue-full-title]]'),
			translate('[[repoview:loading]]'),
		]);
		const dlg = await openDialog({
			title: esc(title),
			message: `<div class="repoview-issue-body"><p class="text-center text-muted py-4">${esc(loading)}</p></div>`,
			size: 'large',
			className: 'repoview-modal repoview-issue-modal',
			onEscape: true,
			backdrop: true,
		});
		const target = dlg.find('.repoview-issue-body');
		const view = {
			issue: null, tr: null, showTr: false, lang, comments: null, commentsTr: null,
		};
		const paint = async () => {
			target.html(await translate(issueDetailHtml(view)));
		};
		try {
			view.issue = await api.get(`${API}/${key}/issue/${number}`, {});
		} catch (err) {
			target.html(`<div class="alert alert-danger">${esc(await translate(err.message || String(err)))}</div>`);
			return;
		}
		await paint();
		dlg.on('click', '[data-rv="toggle-original"]', (e) => {
			e.preventDefault();
			view.showTr = !view.showTr;
			paint().catch(showError);
		});
		dlg.on('click', '[data-rv="summarize-issue"]', () => {
			openSummaryDialog(key, 'issue', number).catch(showError);
		});

		const translateIssue = async () => {
			try {
				const r = await api.post(`${API}/${key}/translate`, { lang, scope: 'issue', number });
				const t = r && r.issues && r.issues[number];
				if (t && (t.title || t.body)) {
					view.tr = t;
					view.showTr = true;
					await paint();
				}
			} catch (err) {
				showError(err); // the original text stays visible
			}
		};
		const loadComments = async () => {
			try {
				const r = await api.get(`${API}/${key}/issue/${number}/comments`, {});
				view.comments = {
					items: r.comments, total: r.total, truncated: r.truncated, stale: r.stale,
				};
			} catch (err) {
				view.comments = { items: [], error: await translate(err.message || String(err)) };
			}
			await paint();
			if (lang && view.comments.items.length) {
				try {
					const r = await api.post(`${API}/${key}/translate`, { lang, scope: 'comments', number });
					if (r && r.comments && Object.keys(r.comments).length) {
						view.commentsTr = r.comments;
						view.showTr = true;
						await paint();
					}
				} catch (err) {
					showError(err);
				}
			}
		};
		const tasks = [];
		if (lang) {
			tasks.push(translateIssue());
		}
		if (view.issue.comments) {
			tasks.push(loadComments());
		}
		await Promise.all(tasks);
	}

	/* ---------- report a new issue (prepared here, sent from the reader's own GitHub account) ---------- */

	const MAX_ISSUE_URL = 7000; // GitHub rejects very long URLs

	function buildNewIssueUrl(base, title, body) {
		const u = new URL(`${base.replace(/\/+$/, '')}/issues/new`);
		u.searchParams.set('title', title);
		if (body) {
			u.searchParams.set('body', body);
		}
		return u.href;
	}

	async function openNewIssueDialog(repoUrl) {
		const base = safeUrl(repoUrl);
		if (!base || !base.startsWith('https://github.com/')) {
			throw new Error('invalid repository URL');
		}
		const [alerts] = await load(['alerts']);
		// everything is translated before the click, so that window.open() runs inside the user's gesture
		const [title, message, footer, errTitle, truncatedMsg] = await Promise.all([
			translate('[[repoview:new-issue-title]]'),
			translate(`<div class="repoview-newissue">
				<p class="text-muted">[[repoview:new-issue-intro]]</p>
				<div class="mb-3"><label class="form-label" for="rv-ni-title">[[repoview:new-issue-field-title]]</label>
					<input id="rv-ni-title" type="text" class="form-control" maxlength="200" dir="auto" autocomplete="off"></div>
				<div class="mb-3"><label class="form-label" for="rv-ni-body">[[repoview:new-issue-field-body]]</label>
					<textarea id="rv-ni-body" class="form-control" rows="7" maxlength="4000" dir="auto"></textarea></div>
				<div class="alert alert-info small">[[repoview:new-issue-note]]</div>
				<div class="repoview-ni-error text-danger small mb-2" aria-live="polite"></div>
				<div class="d-flex justify-content-end gap-2">
					<button type="button" class="btn btn-link" data-rv="ni-cancel">[[repoview:insert-cancel]]</button>
					<button type="button" class="btn btn-dark" data-rv="ni-continue"><i class="fa fa-brands fa-github"></i> [[repoview:new-issue-continue]]</button>
				</div>
			</div>`),
			translate('[[repoview:new-issue-footer]]'),
			translate('[[repoview:new-issue-error-title]]'),
			translate('[[repoview:new-issue-truncated]]'),
		]);

		const dlg = await openDialog({
			title: esc(title),
			message,
			onEscape: true,
			backdrop: true,
		});

		dlg.on('click', '[data-rv="ni-cancel"]', () => dlg.modal('hide'));
		dlg.on('click', '[data-rv="ni-continue"]', () => {
			const issueTitle = $.trim(dlg.find('#rv-ni-title').val());
			const text = $.trim(dlg.find('#rv-ni-body').val());
			const $err = dlg.find('.repoview-ni-error');
			$err.text('');
			if (!issueTitle) {
				$err.text(errTitle);
				dlg.find('#rv-ni-title').trigger('focus');
				return;
			}

			const tail = `\n\n---\n${footer}: ${window.location.origin}${window.location.pathname}`;
			const fullBody = text + tail;
			let url = buildNewIssueUrl(base, issueTitle, fullBody);
			let truncated = false;
			if (url.length > MAX_ISSUE_URL) {
				truncated = true;
				let keep = text;
				while (url.length > MAX_ISSUE_URL && keep.length > 0) {
					keep = keep.slice(0, Math.floor(keep.length * 0.8));
					url = buildNewIssueUrl(base, issueTitle, `${keep}…${tail}`);
				}
			}

			window.open(url, '_blank', 'noopener,noreferrer');

			if (truncated) {
				// keep the dialog open so the full text can still be copied from the form
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(`${issueTitle}\n\n${fullBody}`).catch(() => {});
				}
				alerts.alert({
					type: 'info', title: '', message: esc(truncatedMsg), timeout: 12000,
				});
			} else {
				dlg.modal('hide');
			}
		});
		setTimeout(() => dlg.find('#rv-ni-title').trigger('focus'), 400);
	}

	/* ---------- the project modal ---------- */

	async function openProject(key) {
		const [api, alerts] = await load(['api', 'alerts']);
		const [title, loading] = await Promise.all([
			translate('[[repoview:modal-title]]'),
			translate('[[repoview:loading]]'),
		]);
		const state = {
			data: null, tab: 'details', editing: null, lang: readLang(), trDesc: null, trIssues: {}, trManual: {}, loaded: {}, translating: false, seq: 0,
		};
		const dlg = await openDialog({
			title: esc(title),
			message: `<div class="repoview-body"><p class="text-center text-muted py-4">${esc(loading)}</p></div>`,
			size: 'large',
			className: 'repoview-modal',
			onEscape: true,
			backdrop: true,
		});
		const body = () => dlg.find('.repoview-body');

		async function render() {
			body().html(await translate(modalHtml(state.data, state)));
		}

		function resetTranslations() {
			state.seq += 1;
			state.trDesc = null;
			state.trIssues = {};
			state.trManual = {};
			state.loaded = {};
			state.translating = false;
		}

		// the translate menu and the bell sit in the dialog header, next to the close button
		async function mountHeaderControls() {
			dlg.find('.repoview-translate, .repoview-bell').remove();
			const d = state.data;
			if (!d) {
				return;
			}
			const $close = dlg.find('.modal-header .btn-close, .modal-header .bootbox-close-button, .modal-header [data-bs-dismiss="modal"]').first();
			const place = ($anchor, html) => {
				if ($anchor.length) {
					$anchor.before(html);
				} else {
					dlg.find('.modal-header').append(html);
				}
			};
			if (d.translate && d.translate.enabled) {
				place($close, await translate(translateMenuHtml(state.lang)));
			}
			// the bell goes next to the translate menu, or next to the close button when there is no translation
			const $translate = dlg.find('.repoview-translate');
			place($translate.length ? $translate : $close, await translate(bellMenuHtml(d)));
		}

		async function loadTranslation(scope) {
			if (!state.lang || state.loaded[scope] || !state.data || !state.data.translate || !state.data.translate.enabled) {
				return;
			}
			const { lang, seq } = { lang: state.lang, seq: state.seq };
			state.loaded[scope] = true;
			state.translating = true;
			await render();
			try {
				const r = await api.post(`${API}/${key}/translate`, { lang, scope });
				if (seq !== state.seq) {
					return; // the language was changed meanwhile
				}
				if (typeof r.description === 'string') {
					state.trDesc = r.description;
				}
				Object.entries(r.issues || {}).forEach(([n, fields]) => {
					state.trIssues[n] = { ...(state.trIssues[n] || {}), ...fields };
				});
				Object.entries(r.manual || {}).forEach(([n, fields]) => {
					state.trManual[n] = { ...(state.trManual[n] || {}), ...fields };
				});
			} catch (err) {
				if (seq === state.seq) {
					state.loaded[scope] = false;
					showError(err);
				}
			}
			if (seq === state.seq) {
				state.translating = false;
				await render();
			}
		}

		async function setLang(code) {
			state.lang = code === 'en' || code === 'he' ? code : '';
			saveLang(state.lang);
			resetTranslations();
			await render();
			await mountHeaderControls();
			await loadTranslation(scopeFor(state.tab));
		}

		async function reload() {
			try {
				state.data = await api.get(`${API}/${key}`, {});
				if (!state.data.translate || !state.data.translate.enabled) {
					state.lang = '';
				}
				await render();
				await mountHeaderControls();
				await loadTranslation(scopeFor(state.tab));
			} catch (err) {
				body().html(`<div class="alert alert-danger">${esc(await translate(err.message || String(err)))}</div>`);
			}
		}

		const run = async (fn) => {
			try {
				await fn();
			} catch (err) {
				alerts.error(err);
			}
		};

		dlg.on('shown.bs.tab', '[data-bs-toggle="tab"]', (e) => {
			state.tab = $(e.target).attr('data-tab') || 'details';
			run(() => loadTranslation(scopeFor(state.tab)));
		});
		dlg.on('click', '[data-rv-lang]', (e) => {
			const code = $(e.currentTarget).attr('data-rv-lang');
			run(() => setLang(code));
		});
		dlg.on('click', '[data-rv="lang-off"]', (e) => {
			e.preventDefault();
			run(() => setLang(''));
		});
		dlg.on('click', '[data-rv="reload"]', () => run(reload));
		dlg.on('click', '[data-rv="refresh"]', () => run(async () => {
			state.data = await api.post(`${API}/${key}/refresh`, {});
			resetTranslations(); // the texts may have changed
			await render();
			await loadTranslation(scopeFor(state.tab));
		}));
		dlg.on('click', '[data-rv="view-issue"]', (e) => {
			const number = parseInt($(e.currentTarget).attr('data-number'), 10);
			openIssueDialog(key, number, state.lang).catch(showError);
		});
		dlg.on('click', '[data-rv="summarize-repo"]', () => {
			openSummaryDialog(key, 'repo').catch(showError);
		});
		dlg.on('click', '[data-rv="summarize-issue"]', (e) => {
			const number = parseInt($(e.currentTarget).attr('data-number'), 10);
			openSummaryDialog(key, 'issue', number).catch(showError);
		});
		dlg.on('change', '[data-rv-notify]', async (e) => {
			const box = $(e.currentTarget);
			const next = {};
			dlg.find('[data-rv-notify]').each(function () {
				next[$(this).attr('data-rv-notify')] = $(this).prop('checked');
			});
			try {
				const r = await api.put(`${API}/${key}/subscription`, next);
				state.data.subscription = r.subscription;
				const any = Object.values(r.subscription).some(Boolean);
				dlg.find('.repoview-bell .fa-bell').attr('class', `${any ? 'fa-solid' : 'fa-regular'} fa-bell`);
			} catch (err) {
				box.prop('checked', !box.prop('checked')); // the choice was not saved
				showError(err);
			}
		});
		dlg.on('click', '[data-rv="new-issue"]', () => {
			openNewIssueDialog(state.data && state.data.repo && state.data.repo.url).catch(showError);
		});
		dlg.on('click', '[data-rv="edit"]', (e) => run(async () => {
			const id = parseInt($(e.currentTarget).attr('data-id'), 10);
			state.editing = state.data.resolved.find(i => i.type === 'manual' && i.id === id) || null;
			state.tab = 'done';
			await render();
		}));
		dlg.on('click', '[data-rv="cancel"]', () => run(async () => {
			state.editing = null;
			await render();
		}));
		dlg.on('click', '[data-rv="save"]', () => run(async () => {
			const form = dlg.find('.repoview-form');
			const payload = {};
			form.find('[data-f]').each(function () {
				payload[$(this).attr('data-f')] = $(this).val();
			});
			const id = parseInt(form.attr('data-id'), 10);
			if (!id) {
				return;
			}
			state.data = await api.put(`${API}/${key}/manual/${id}`, payload);
			state.editing = null;
			await render();
		}));
		dlg.on('click', '[data-rv="delete"]', (e) => {
			const id = parseInt($(e.currentTarget).attr('data-id'), 10);
			translate('[[repoview:manual-delete-confirm]]')
				.then(msg => confirmDialog(esc(msg)))
				.then((ok) => {
					if (!ok) {
						return null;
					}
					return run(async () => {
						state.data = await api.del(`${API}/${key}/manual/${id}`, {});
						await render();
					});
				})
				.catch(showError);
		});

		await reload();
	}

	/* ------------------------------------------------------------------ *
	 * Composer: "add GitHub project" dialog
	 * ------------------------------------------------------------------ */

	function insertToken(textarea, key) {
		const token = `[repoview:${key}]`;
		if (textarea.value.includes(token)) {
			return false;
		}
		const start = textarea.selectionStart == null ? textarea.value.length : textarea.selectionStart;
		const end = textarea.selectionEnd == null ? start : textarea.selectionEnd;
		const before = textarea.value.slice(0, start);
		const after = textarea.value.slice(end);
		let prefix = '';
		if (before && !before.endsWith('\n\n')) {
			prefix = before.endsWith('\n') ? '\n' : '\n\n';
		}
		const suffix = after && !after.startsWith('\n') ? '\n\n' : '';
		const insert = prefix + token + suffix;
		textarea.value = before + insert + after;
		const caret = (before + insert).length;
		textarea.setSelectionRange(caret, caret);
		$(textarea).trigger('input').trigger('focus');
		return true;
	}

	async function openInsertDialog(textarea) {
		const [api, alerts] = await load(['api', 'alerts']);
		const [title, message] = await Promise.all([
			translate('[[repoview:insert-title]]'),
			translate(`<div class="repoview-insert">
				<label class="form-label" for="repoview-url">[[repoview:insert-url-label]]</label>
				<div class="input-group">
					<input id="repoview-url" type="url" dir="ltr" class="form-control" placeholder="https://github.com/owner/repository" autocomplete="off">
					<button type="button" class="btn btn-outline-secondary" data-rv="check">[[repoview:insert-check]]</button>
				</div>
				<div class="repoview-preview mt-3" aria-live="polite"></div>
				<div class="d-flex justify-content-end gap-2 mt-4">
					<button type="button" class="btn btn-link" data-rv="insert-cancel">[[repoview:insert-cancel]]</button>
					<button type="button" class="btn btn-dark" data-rv="insert-confirm" disabled>[[repoview:insert-confirm]]</button>
				</div>
			</div>`),
		]);

		let verified = null;
		const dlg = await openDialog({
			title: esc(title),
			message,
			onEscape: true,
			backdrop: true,
		});

		const $url = dlg.find('#repoview-url');
		const $preview = dlg.find('.repoview-preview');
		const $confirm = dlg.find('[data-rv="insert-confirm"]');

		function setVerified(info) {
			verified = info;
			$confirm.prop('disabled', !info);
		}

		async function check() {
			setVerified(null);
			$preview.html(`<span class="text-muted">${esc(await translate('[[repoview:insert-checking]]'))}</span>`);
			try {
				const info = await api.post(`${API}/preview`, { url: $url.val() });
				setVerified(info);
				$preview.html(await translate(`<div class="repoview-card repoview-card-fixed">
					<div class="text-success small mb-1"><i class="fa fa-check"></i> [[repoview:insert-ok]]</div>
					<h6 class="mb-1">${esc(info.name)}</h6>
					<div class="small text-muted mb-1">[[repoview:insert-by, ${esc(info.owner)}]]</div>
					${info.description ? `<div class="small">${esc(info.description)}</div>` : ''}
				</div>`));
			} catch (err) {
				$preview.html(`<div class="alert alert-danger mb-0">${esc(await translate(err.message || String(err)))}</div>`);
			}
		}

		dlg.on('click', '[data-rv="check"]', () => {
			check().catch(showError);
		});
		dlg.on('click', '[data-rv="insert-cancel"]', () => dlg.modal('hide'));
		dlg.on('click', '[data-rv="insert-confirm"]', () => {
			if (!verified) {
				return;
			}
			const inserted = insertToken(textarea, verified.key);
			dlg.modal('hide');
			if (!inserted) {
				translate('[[repoview:insert-already]]').then(msg => alerts.alert({
					type: 'info', title: '', message: esc(msg), timeout: 4000,
				}));
			}
		});
		$url.on('input', () => {
			if (verified) {
				setVerified(null);
				$preview.empty();
			}
		});
		$url.on('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				check().catch(showError);
			}
		});
		dlg.on('shown.bs.modal', () => $url.trigger('focus'));
		setTimeout(() => $url.trigger('focus'), 400);
	}

	/* ------------------------------------------------------------------ *
	 * Wiring
	 * ------------------------------------------------------------------ */

	$(document).on('click', '[data-repoview-open]', function (e) {
		e.preventDefault();
		const key = $(this).attr('data-repoview-open');
		openProject(key).catch(showError);
	});

	function localizeButtons() {
		const $labels = $('.repoview-label:not([data-rv-t])');
		if (!$labels.length) {
			return;
		}
		$labels.attr('data-rv-t', '1');
		translate('[[repoview:view-status]]').then((text) => {
			if (text && !text.startsWith('[[') && text !== 'repoview:view-status') {
				$labels.text(text);
			}
		}).catch(() => {});
	}

	// The composer calls this with (textarea, selectionStart, selectionEnd, event).
	function registerComposerButton() {
		require(['composer/formatting'], (formatting) => {
			formatting.addButtonDispatch('repoview', (textarea) => {
				openInsertDialog(textarea).catch(showError);
			});
		}, showError);
	}

	// The default composer fires this as a jQuery event on window (same as the Poll plugin uses).
	$(window).on('action:composer.enhanced', registerComposerButton);
	$(window).on('action:composer.loaded', registerComposerButton);
	$(window).on('action:ajaxify.end', localizeButtons);
	$(window).on('action:posts.loaded', localizeButtons);

	// lets the automated tests reach the rendering functions (nothing happens in production)
	if (window.__RV_TEST__) {
		window.__RV_TEST__.fns = {
			modalHtml, issueDetailHtml, bellMenuHtml, summaryHtml, buildNewIssueUrl, esc,
		};
	}
}());
