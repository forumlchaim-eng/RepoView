'use strict';

const { parseRepoKey } = require('./validate');

// The embed is stored in the post as a short text token: [repoview:owner/repo]
// The token lives in the post content itself, so it survives edits, refreshes
// and different devices. It is turned into a button when the post is parsed.
const TOKEN_SRC = '\\[repoview:([A-Za-z0-9-]{1,39})\\/([A-Za-z0-9._-]{1,100})\\]';
const CODE_SPLIT = /(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/i;

function esc(s) {
	return String(s).replace(/[&<>"']/g, c => ({
		'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;',
	}[c]));
}

/** Distinct, valid repo keys referenced by tokens in raw post content (code spans ignored). */
function extractKeys(raw, max = 3) {
	if (typeof raw !== 'string' || !raw.includes('[repoview:')) {
		return [];
	}
	const text = raw.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, ' ');
	const re = new RegExp(TOKEN_SRC, 'g');
	const keys = [];
	let m = re.exec(text);
	while (m) {
		const parsed = parseRepoKey(`${m[1]}/${m[2]}`);
		if (parsed && !keys.includes(parsed.key)) {
			keys.push(parsed.key);
			if (keys.length >= max) {
				break;
			}
		}
		m = re.exec(text);
	}
	return keys;
}

/** Replaces tokens in parsed post HTML with the "view project status" button. */
function renderEmbeds(html, { label }) {
	if (typeof html !== 'string' || !html.includes('[repoview:')) {
		return html;
	}
	const seen = new Set();
	const re = new RegExp(`(<p>\\s*)?${TOKEN_SRC}(\\s*<\\/p>)?`, 'g');
	return html.split(CODE_SPLIT).map((part, idx) => {
		if (idx % 2 === 1) {
			return part; // inside <pre>/<code>: leave untouched
		}
		return part.replace(re, (all, pOpen, owner, repo, pClose) => {
			const parsed = parseRepoKey(`${owner}/${repo}`);
			if (!parsed) {
				return all;
			}
			const block = Boolean(pOpen && pClose);
			const keep = (!block ? (pOpen || '') : '');
			const keepEnd = (!block ? (pClose || '') : '');
			if (seen.has(parsed.key)) {
				return keep + keepEnd; // the same repo is embedded once per post
			}
			seen.add(parsed.key);
			const k = esc(parsed.key);
			const btn = `<button type="button" class="repoview-open btn btn-dark" data-repoview-open="${k}">` +
				`<i class="fa fa-brands fa-github" aria-hidden="true"></i> <span class="repoview-label">${esc(label)}</span></button>`;
			const wrapper = block ?
				`<div class="repoview-embed my-2" data-repoview="${k}">${btn}</div>` :
				`<span class="repoview-embed" data-repoview="${k}">${btn}</span>`;
			return keep + wrapper + keepEnd;
		});
	}).join('');
}

module.exports = { extractKeys, renderEmbeds, TOKEN_SRC };
