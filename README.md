# RepoView – NodeBB plugin

Embed a **public GitHub project** in a forum post. Readers get a clean modal with the project's details,
its open issues and what has been resolved – without needing a GitHub account. The developer keeps
working on GitHub as usual.

Requires **NodeBB 4.x** (Node.js 20+). Hebrew/RTL and English/LTR are supported.

> **Status: first version, not yet verified inside a running NodeBB.** The logic in `lib/` is covered by
> automated tests (`npm test`) that use test doubles for the NodeBB database and for GitHub. The parts that
> talk to NodeBB itself (hooks, routes, composer button, modal) must be checked on a test forum – see
> "Verification checklist" below.

## Installation

```bash
cd /path/to/nodebb
npm install nodebb-plugin-repoview        # or: npm install /path/to/RepoView
./nodebb build && ./nodebb restart
```

Then activate **RepoView** in *ACP → Extend → Plugins* and configure it in *ACP → Plugins → RepoView*.

## Using it

1. In the composer, click the GitHub button, paste a repository URL such as
   `https://github.com/owner/repository`, press **Check**, then **Embed in post**.
2. The post now contains a small token, `[repoview:owner/repository]`. It is part of the post text, so it
   survives edits, reloads and different devices. Readers see a black **צפייה במצב הפרויקט** button.
3. The button opens a modal with three tabs: **Details**, **Open issues**, **Resolved**.

You can also type the token by hand. A repository is shown once per post; at most 3 repositories are
registered per post.

### The "Resolved" tab

It combines closed GitHub issues with manual items. A closed issue is **not** assumed to be a fix:
it is labelled *Fixed* (closed as completed), *Duplicate*, *Won't be handled* (not planned / `wontfix` /
`invalid`), or just *Closed* when GitHub gives no reason. Manual items (title, short description, date,
optional link, optional related issue number) can be added, edited and deleted by authorised users. A manual
item attached to an issue replaces that issue's entry in the list.

### Who can manage manual items or force a refresh

Administrators, global moderators, members of the groups listed in the ACP, and the author of a post that embeds
the project. Permissions are checked on the server for every change.

## How data is fetched

* The modal **never** calls GitHub. It reads a server-side cache stored in the NodeBB database.
* A background job (on the process where NodeBB runs jobs) refreshes each embedded repository every
  *N* minutes (default 60) using conditional requests (ETag) to save rate limit.
* Without a token GitHub allows ~60 requests/hour for the whole server. A refresh of one repository costs
  about 4–8 requests, so add a token in the ACP if you embed more than a few projects. The token is stored on the
  server only and never sent to browsers. Use a token **without scopes**.
* On GitHub errors or rate limits the last good cache is kept and shown with a notice.
* Only **public** repositories are supported. A repository that GitHub reports as non-public is never stored.

## Security notes

* User input is never used as a request URL. The URL is validated (https, host exactly `github.com`, exactly
  `/owner/repo`, strict character sets) and the API URL is built by the plugin from the parsed owner/repo.
  Redirects are followed only within `https://api.github.com`.
* All GitHub-derived text is escaped before display; links are limited to http(s).
* Preview requests are rate limited per user.

## Structure

```
library.js            hooks, routes, post parsing, indexing which posts embed which repo
plugin.json
lib/
  validate.js         GitHub URL / key validation
  github.js           GitHub API layer (timeouts, ETag, rate limit, redirects)
  store.js            data layer (NodeBB database)
  sync.js             cache refresh, polling, change hook
  access.js           read / manage permissions
  controllers.js      API handlers
  embed.js text.js classify.js manual.js   pure helpers
public/               client.js (composer button + modal), admin.js, repoview.scss
templates/admin/      ACP page
languages/            en-GB, he
test/                 automated tests
```

### Data layout (NodeBB database)

| Key | Content |
| --- | --- |
| `repoview:repos` (set) | repositories that are synced |
| `repoview:repo:{owner/repo}` | details, release, ETags, sync status |
| `repoview:repo:{owner/repo}:issues` | cached open / closed issues |
| `repoview:repo:{owner/repo}:manual` (zset) + `repoview:manual:{id}` | manual items |
| `repoview:repo:{owner/repo}:posts` (zset), `repoview:post:{pid}:repos` (set) | which posts embed which repo |
| `repoview:repo:{owner/repo}:followers` | **reserved** for the future follow feature |

### Prepared for later

* **Follow + notifications:** after each sync that finds a new release, a newly opened issue or an issue resolved as
  fixed, the plugin fires `action:repoview.changed` with `{ key, newRelease, openedIssues, resolvedIssues }`.
  A notification feature only needs to listen to it and use the reserved `followers` key.
* **Webhooks:** `sync.syncRepo(key, { force: true })` can be called from a webhook route without changing
  anything else.

## Verification checklist (on a NodeBB 4 test forum)

- [ ] plugin installs, activates, ACP page opens and saves settings
- [ ] GitHub button appears in the composer toolbar (new topic and reply, desktop and mobile)
- [ ] valid / invalid / non-existent / private repository URLs behave as expected in the dialog
- [ ] after posting and after editing the post, the black button is still rendered
- [ ] three tabs show correct data; counts match GitHub
- [ ] manual items: add, edit, delete, attach to an issue; non-authorised user cannot (also via direct API calls)
- [ ] opening the modal repeatedly causes no GitHub requests (check server logs / rate limit)
- [ ] Hebrew + RTL and English + LTR; narrow phone screen

## Development

```bash
npm test
```

## License

MIT
