'use strict';

/* global define, $ */

define('admin/plugins/repoview', ['settings', 'alerts', 'api'], function (Settings, alerts, api) {
	const ACP = {};

	ACP.init = function () {
		const form = $('.repoview-settings');
		Settings.load('repoview', form);

		$('#save').on('click', () => {
			Settings.save('repoview', form, () => {
				alerts.success('[[admin/admin:changes-saved]]');
			});
		});

		$('.repoview-sync-now').on('click', function () {
			const btn = $(this);
			btn.prop('disabled', true);
			api.post(`/plugins/repoview/${btn.attr('data-owner')}/${btn.attr('data-repo')}/refresh`, {})
				.then(() => alerts.success('[[repoview:refreshed]]'))
				.catch(alerts.error)
				.finally(() => btn.prop('disabled', false));
		});
	};

	return ACP;
});
