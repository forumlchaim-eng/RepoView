'use strict';

/* global define, $ */

define('admin/plugins/repoview', ['settings', 'alerts', 'api'], function (Settings, alerts, api) {
	const ACP = {};

	// shows a field only for the chosen engine: data-show="field:value1,value2" (a checkbox counts as "on")
	function updateVisibility(form) {
		form.find('[data-show]').each(function () {
			const [field, values] = $(this).attr('data-show').split(':');
			const input = form.find(`[name="${field}"]`);
			const current = input.is(':checkbox') ? (input.prop('checked') ? 'on' : '') : String(input.val() || '');
			$(this).toggle(values.split(',').includes(current));
		});
	}

	ACP.init = function () {
		const form = $('.repoview-settings');
		Settings.load('repoview', form, () => updateVisibility(form));
		form.on('change input', () => updateVisibility(form));
		updateVisibility(form);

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
