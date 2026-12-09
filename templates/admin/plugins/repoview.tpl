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
					<div class="mb-3">
						<label class="form-label" for="translateProvider">{{tx("repoview:admin.translate-provider")}}</label>
						<select id="translateProvider" name="translateProvider" class="form-select">
							<option value="">{{tx("repoview:admin.translate-none")}}</option>
							<option value="google">{{tx("repoview:admin.translate-google")}}</option>
							<option value="libretranslate">{{tx("repoview:admin.translate-libre")}}</option>
						</select>
					</div>
					<div class="mb-3">
						<label class="form-label" for="translateApiKey">{{tx("repoview:admin.translate-key")}}</label>
						<input type="password" id="translateApiKey" name="translateApiKey" class="form-control" autocomplete="off" dir="ltr">
						<p class="form-text">{{tx("repoview:admin.translate-key-help")}}</p>
					</div>
					<div class="mb-3">
						<label class="form-label" for="libreUrl">{{tx("repoview:admin.translate-url")}}</label>
						<input type="url" id="libreUrl" name="libreUrl" class="form-control" autocomplete="off" dir="ltr" placeholder="https://libretranslate.example.com">
						<p class="form-text">{{tx("repoview:admin.translate-url-help")}}</p>
					</div>
					<div class="mb-3">
						<label class="form-label" for="translateMonthlyChars">{{tx("repoview:admin.translate-budget")}}</label>
						<input type="number" min="0" id="translateMonthlyChars" name="translateMonthlyChars" class="form-control" placeholder="200000">
						<p class="form-text">{{tx("repoview:admin.translate-budget-help")}}</p>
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
