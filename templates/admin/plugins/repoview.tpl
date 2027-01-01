<div class="acp-page-container">
	<div component="settings/main/header" class="row border-bottom py-2 m-0 sticky-top acp-page-main-header align-items-center">
		<div class="col-12 col-md-8 px-0 mb-1 mb-md-0">
			<h4 class="fw-bold tracking-tight mb-0">{{tx("repoview:admin.title")}}</h4>
		</div>
		<div class="col-12 col-md-4 px-0 px-md-3">
			<button id="save" class="btn btn-primary btn-sm fw-semibold w-100 text-center text-nowrap">{{tx("admin/admin:save-changes")}}</button>
		</div>
	</div>

	<div class="row m-0">
		<div id="spy-container" class="col-12 px-0 mb-4" tabindex="0">
			<form role="form" class="repoview-settings">
				<div class="mb-4">
					<h5 class="fw-bold">{{tx("repoview:admin.sync")}}</h5>
					<div class="mb-3">
						<label class="form-label" for="syncIntervalMinutes">{{tx("repoview:admin.interval")}}</label>
						<input type="number" min="15" max="1440" id="syncIntervalMinutes" name="syncIntervalMinutes" class="form-control" placeholder="60">
						<p class="form-text">{{tx("repoview:admin.interval-help")}}</p>
					</div>
					<div class="mb-3">
						<label class="form-label" for="maxPages">{{tx("repoview:admin.pages")}}</label>
						<input type="number" min="1" max="10" id="maxPages" name="maxPages" class="form-control" placeholder="3">
						<p class="form-text">{{tx("repoview:admin.pages-help")}}</p>
					</div>
					<div class="mb-3">
						<label class="form-label" for="maxRepos">{{tx("repoview:admin.max-repos")}}</label>
						<input type="number" min="1" max="5000" id="maxRepos" name="maxRepos" class="form-control" placeholder="200">
					</div>
					<div class="mb-3">
						<label class="form-label" for="githubToken">{{tx("repoview:admin.token")}}</label>
						<input type="password" id="githubToken" name="githubToken" class="form-control" autocomplete="off" dir="ltr">
						<p class="form-text">{{tx("repoview:admin.token-help")}}</p>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold">{{tx("repoview:admin.translate")}}</h5>
					<p class="form-text">{{tx("repoview:admin.translate-help")}}</p>
					<div class="form-check form-switch mb-3">
						<input class="form-check-input" type="checkbox" id="translateEnabled" name="translateEnabled">
						<label for="translateEnabled" class="form-check-label">{{tx("repoview:admin.translate-enable")}}</label>
					</div>
					<div data-show="translateEnabled:on">
						<div class="mb-3">
							<label class="form-label" for="translateProvider">{{tx("repoview:admin.translate-provider")}}</label>
							<select id="translateProvider" name="translateProvider" class="form-select">
								<option value="">{{tx("repoview:admin.ai-none")}}</option>
								<option value="google">{{tx("repoview:admin.translate-google")}}</option>
								<option value="microsoft">{{tx("repoview:admin.translate-microsoft")}}</option>
								<option value="deepl">{{tx("repoview:admin.translate-deepl")}}</option>
								<option value="libretranslate">{{tx("repoview:admin.translate-libre")}}</option>
								<option value="ai">{{tx("repoview:admin.translate-ai")}}</option>
							</select>
						</div>
						<div class="mb-3" data-show="translateProvider:google,microsoft,deepl,libretranslate">
							<label class="form-label" for="translateApiKey">{{tx("repoview:admin.translate-key")}}</label>
							<input type="password" id="translateApiKey" name="translateApiKey" class="form-control" autocomplete="off" dir="ltr">
							<p class="form-text">{{tx("repoview:admin.translate-key-help")}}</p>
						</div>
						<div class="mb-3" data-show="translateProvider:microsoft">
							<label class="form-label" for="translateRegion">{{tx("repoview:admin.translate-region")}}</label>
							<input type="text" id="translateRegion" name="translateRegion" class="form-control" autocomplete="off" dir="ltr" placeholder="westeurope">
							<p class="form-text">{{tx("repoview:admin.translate-region-help")}}</p>
						</div>
						<div class="mb-3" data-show="translateProvider:libretranslate">
							<label class="form-label" for="libreUrl">{{tx("repoview:admin.translate-url")}}</label>
							<input type="url" id="libreUrl" name="libreUrl" class="form-control" autocomplete="off" dir="ltr" placeholder="https://libretranslate.example.com">
							<p class="form-text">{{tx("repoview:admin.translate-url-help")}}</p>
						</div>
						<div class="mb-3" data-show="translateProvider:google,microsoft,deepl,libretranslate">
							<label class="form-label" for="translateMonthlyChars">{{tx("repoview:admin.translate-budget")}}</label>
							<input type="number" min="0" id="translateMonthlyChars" name="translateMonthlyChars" class="form-control" placeholder="200000">
							<p class="form-text">{{tx("repoview:admin.translate-budget-help")}}</p>
						</div>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold">{{tx("repoview:admin.ai")}}</h5>
					<p class="form-text">{{tx("repoview:admin.ai-help")}}</p>
					<div class="form-check form-switch mb-3">
						<input class="form-check-input" type="checkbox" id="aiEnabled" name="aiEnabled">
						<label for="aiEnabled" class="form-check-label">{{tx("repoview:admin.ai-enable")}}</label>
					</div>
					<div class="mb-3">
						<label class="form-label" for="aiProvider">{{tx("repoview:admin.ai-provider")}}</label>
						<select id="aiProvider" name="aiProvider" class="form-select">
							<option value="">{{tx("repoview:admin.ai-none")}}</option>
							<option value="anthropic">{{tx("repoview:admin.ai-anthropic")}}</option>
							<option value="openai">{{tx("repoview:admin.ai-openai")}}</option>
							<option value="gemini">{{tx("repoview:admin.ai-gemini")}}</option>
							<option value="compatible">{{tx("repoview:admin.ai-compatible")}}</option>
						</select>
					</div>
					<div data-show="aiProvider:anthropic,openai,gemini,compatible">
						<div class="mb-3">
							<label class="form-label" for="aiApiKey">{{tx("repoview:admin.ai-key")}}</label>
							<input type="password" id="aiApiKey" name="aiApiKey" class="form-control" autocomplete="off" dir="ltr">
							<p class="form-text">{{tx("repoview:admin.ai-key-help")}}</p>
						</div>
						<div class="mb-3">
							<label class="form-label" for="aiModel">{{tx("repoview:admin.ai-model")}}</label>
							<input type="text" id="aiModel" name="aiModel" class="form-control" autocomplete="off" dir="ltr">
							<p class="form-text">{{tx("repoview:admin.ai-model-help")}}</p>
						</div>
						<div class="mb-3" data-show="aiProvider:compatible">
							<label class="form-label" for="aiBaseUrl">{{tx("repoview:admin.ai-url")}}</label>
							<input type="url" id="aiBaseUrl" name="aiBaseUrl" class="form-control" autocomplete="off" dir="ltr" placeholder="https://openrouter.ai/api/v1">
							<p class="form-text">{{tx("repoview:admin.ai-url-help")}}</p>
						</div>
						<div class="mb-3">
							<label class="form-label" for="aiMonthlyChars">{{tx("repoview:admin.ai-budget")}}</label>
							<input type="number" min="0" id="aiMonthlyChars" name="aiMonthlyChars" class="form-control" placeholder="500000">
							<p class="form-text">{{tx("repoview:admin.ai-budget-help")}}</p>
						</div>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold">{{tx("repoview:admin.personal")}}</h5>
					<p class="form-text">{{tx("repoview:admin.personal-help")}}</p>
					<div class="mb-3">
						<label class="form-label" for="personalEngines">{{tx("repoview:admin.personal-select")}}</label>
						<select id="personalEngines" name="personalEngines" class="form-select">
							<option value="on">{{tx("repoview:admin.personal-on")}}</option>
							<option value="off">{{tx("repoview:admin.personal-off")}}</option>
						</select>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold">{{tx("repoview:admin.permissions")}}</h5>
					<div class="mb-3">
						<label class="form-label" for="allowedGroups">{{tx("repoview:admin.groups")}}</label>
						<input type="text" id="allowedGroups" name="allowedGroups" class="form-control" dir="ltr">
						<p class="form-text">{{tx("repoview:admin.groups-help")}}</p>
					</div>
				</div>
			</form>

			<h5 class="fw-bold">{{tx("repoview:admin.repos")}}</h5>
			{{{ if !repos.length }}}
			<p class="text-muted">{{tx("repoview:admin.no-repos")}}</p>
			{{{ else }}}
			<div class="table-responsive">
				<table class="table table-sm align-middle">
					<thead>
						<tr><th>{{tx("repoview:field-repo")}}</th><th>{{tx("repoview:admin.status")}}</th><th>{{tx("repoview:admin.last-sync")}}</th><th></th></tr>
					</thead>
					<tbody>
						{{{ each repos }}}
						<tr>
							<td dir="ltr">{./key}</td>
							<td>{./status}</td>
							<td dir="ltr">{./lastSyncText}</td>
							<td><button type="button" class="btn btn-sm btn-outline-secondary repoview-sync-now" data-owner="{./owner}" data-repo="{./repo}">{{tx("repoview:refresh")}}</button></td>
						</tr>
						{{{ end }}}
					</tbody>
				</table>
			</div>
			{{{ end }}}
		</div>
	</div>
</div>
