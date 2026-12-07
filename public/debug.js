'use strict';

/* global $, require */

// Temporary diagnostics: prints to the browser console what the plugin can see.
// Remove this file (and its entry in plugin.json) once everything works.
(function () {
	console.info('[repoview] client script loaded');

	$(window).on('action:composer.enhanced', () => {
		console.info('[repoview] composer enhanced');
		require(['composer/formatting'], (f) => {
			console.info('[repoview] composer/formatting module:', typeof f, f && typeof f.addButtonDispatch);
		}, err => console.error('[repoview] composer/formatting failed to load', err));
	});

	function translationTest() {
		require(['translator'], (translator) => {
			translator.translate('[[repoview:view-status]]').then((s) => {
				console.info('[repoview] translation test (he: "צפייה במצב הפרויקט", en: "View project status"):', s);
			});
		}, err => console.error('[repoview] translator failed to load', err));
	}

	$(window).on('action:ajaxify.end', (ev, data) => {
		if (data && /plugins\/repoview/.test(String(data.url || ''))) {
			console.info('[repoview] ACP page opened');
			translationTest();
		}
	});

	if (/plugins\/repoview/.test(window.location.pathname)) {
		translationTest();
	}
}());
