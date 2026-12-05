'use strict';

/** Turns a Markdown/HTML issue body into a short plain-text summary. */
function summarize(body, max = 200) {
	if (!body || typeof body !== 'string') {
		return '';
	}
	let t = body.replace(/\r/g, '');
	t = t.replace(/```[\s\S]*?```/g, ' ');
	t = t.replace(/~~~[\s\S]*?~~~/g, ' ');
	t = t.replace(/<!--[\s\S]*?-->/g, ' ');
	t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
	t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
	t = t.replace(/<[^>]+>/g, ' ');
	t = t.replace(/`([^`]*)`/g, '$1');
	t = t.replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '');
	t = t.replace(/https?:\/\/\S+/g, ' ');
	t = t.replace(/(\*\*|__|~~)/g, '');
	t = t.replace(/\s+/g, ' ').trim();

	const chars = Array.from(t);
	if (chars.length <= max) {
		return t;
	}
	let cut = chars.slice(0, max).join('');
	const lastSpace = cut.lastIndexOf(' ');
	if (lastSpace > max * 0.6) {
		cut = cut.slice(0, lastSpace);
	}
	return `${cut.replace(/[\s.,;:!?-]+$/, '')}…`;
}

module.exports = { summarize };
