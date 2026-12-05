'use strict';

const { summarize } = require('./text');

function labelNames(issue) {
	return (issue.labels || [])
		.map(l => (typeof l === 'string' ? l : (l && l.name) || ''))
		.filter(Boolean);
}

/**
 * A closed issue is not necessarily a fix. Returns one of:
 * 'fixed' | 'duplicate' | 'wontfix' | 'other' (closed without a stated reason).
 */
function classifyClosed(issue) {
	const labels = labelNames(issue).map(l => l.toLowerCase());
	const reason = String(issue.state_reason || '').toLowerCase();
	if (reason === 'duplicate' || labels.some(l => l.includes('duplicate'))) {
		return 'duplicate';
	}
	if (reason === 'not_planned' || labels.some(l => /won'?t[ -]?fix|invalid|not[ -]planned/.test(l))) {
		return 'wontfix';
	}
	if (reason === 'completed') {
		return 'fixed';
	}
	return 'other';
}

function githubUrl(u) {
	return typeof u === 'string' && u.startsWith('https://github.com/') ? u : '';
}

/** Keeps only what the UI needs (no full issue bodies are stored). */
function normalizeIssue(raw) {
	const issue = {
		number: raw.number,
		title: String(raw.title || '').slice(0, 300),
		summary: summarize(raw.body, 200),
		url: githubUrl(raw.html_url),
		state: raw.state === 'closed' ? 'closed' : 'open',
		createdAt: Date.parse(raw.created_at) || 0,
		updatedAt: Date.parse(raw.updated_at) || 0,
		closedAt: Date.parse(raw.closed_at) || 0,
		comments: raw.comments || 0,
		labels: labelNames(raw).slice(0, 5),
	};
	if (issue.state === 'closed') {
		issue.reason = classifyClosed(raw);
	}
	return issue;
}

module.exports = { classifyClosed, normalizeIssue };
