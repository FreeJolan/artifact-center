# Phase 3 design

Phase 3 helps an instance stay tidy as it grows: descriptions and tags to find things, access logs to see what is used, quotas per person and per team, reclaiming the bytes of deleted content, cleanup policies, and statistics for administrators. It builds on [phase 1](phase-1.md) and [phase 2](phase-2.md).

The order of work is: tags and descriptions, access logs, quotas, reclaiming bytes, cleanup policies, statistics. Cleanup of unused artifacts needs the access logs, and the statistics report on everything before them.

## 0. Scope and acceptance

On an instance running phase 3:

1. A publisher gives an artifact a description and tags, from the CLI or the web app. The lists can be filtered by tag, and search also matches descriptions.
2. People who manage an artifact see how often it was opened in the last 30 days, by whom (signed-in people), and through which temporary links. Records older than the retention period (90 days by default) are deleted.
3. An administrator sets the default storage limit for people and for teams, and overrides it for one person or one team. Team artifacts count against the team, not the person who published them.
4. Bytes that no version refers to any more are deleted from storage, without ever breaking an upload that reuses them.
5. A person, a team admin or an administrator (for the whole instance) sets cleanup policies: keep at most N versions, delete old versions after D days, and move artifacts nobody opened for D days to the trash. Administrators set how long the trash keeps artifacts. Nothing is cleaned up unless someone turns a policy on.
6. Administrators see statistics: people, artifacts, storage (as counted and as stored), views and publishes over 30 days, and the largest and most viewed artifacts.
7. Every item has tests at the level of phases 1 and 2, including the race between reclaiming a blob and an upload that reuses it.

## 1. Descriptions and tags

- **Data:** `artifacts.description` (plain text, at most 500 characters, may be empty) and `artifacts.tags` (`text[]`, at most 10 tags). A tag is 1 to 32 characters of letters (any script), digits, `-`, `_` and `.`, stored in lower case. A GIN index on `tags`.
- **Publishing:** `deploy --description "…" --tags <tag,tag>`. On a new artifact they set the fields. On an update they replace them only when given; `--tags ""` clears the tags.
- **Changing them:** `PATCH /api/v1/artifacts/:id` accepts `description` and `tags` (people who can manage the artifact, any credential: this does not widen access). The CLI has `edit <link> [--title …] [--description …] [--tags …]`.
- **Listing:** `GET /api/v1/artifacts?tag=<tag>` filters; repeated `tag=` means artifacts with all of them, `untagged=1` those without tags. `q` matches every word in the title or the description, or an artifact ID. Summaries carry `description`, `tags` and, for single files, `fileName`. The CLI has `list --tag <tag> [--tag <tag>…] --untagged --search <words>`.
- **Tags in use:** `GET /api/v1/tags` takes the same list parameters (`scope`, `team`, `deleted`, `tag`, `q`) and returns `{ total, untagged: { count, latestAt }, tags: [{ tag, count, latestAt }] }`, the most recently updated first. With `tag=` the counts are among the artifacts that have those tags. With `per=<n>` (at most 12) each tag, and the untagged ones, also carry their `n` latest artifacts: the list grouped by tag, without loading the whole list. One query counts with `unnest(tags)`; one ranks with `row_number() OVER (PARTITION BY tag)`. The CLI has `tags [--team …] [--shared]`; MCP has the `tags` tool.
- **Changing many at once:** `POST /api/v1/artifacts/tags { ids, add?, remove? }` (1 to 300 IDs, any credential). Each artifact is checked on its own with the manage rights; missing, not managed, deleted, blocked, or over the 10-tag limit go to `failed` with a code and a message in the request's language, the rest change. `updated` lists each changed artifact's tags and whether they changed (the web app's undo reverts only those). Editing tags this way does not touch `updated_at`, so the lists keep their order. The CLI has `tag <link> --add … --remove …`; MCP has the `tag` tool.
- **Renaming and removing a tag:** `POST /api/v1/tags/rename { from, to, team?, scope?, dryRun? }` and `POST /api/v1/tags/remove { tag, team?, scope?, dryRun? }` change every artifact with the tag (deleted ones too) in the spaces the person manages: their personal space and the teams where they are a member or admin, `team` for one of those teams, `scope: "mine"` for the personal space alone. They return the count per space; `dryRun` only counts (the confirmation in the web app). The rows are locked and every new tag list is checked before anything is written, in one transaction. Renaming to a tag in use merges them (`merge: true`); an artifact with both keeps one, so a rename never adds a tag and cannot go over the limit. `TAG_NOT_FOUND` when no artifact in those spaces has the tag. The CLI has `tags --rename <tag> --to <new>` (personal space, or `--team`).
- **Publish warnings:** a new artifact whose title (ignoring case and spaces) equals that of a live artifact in the same space updated in the last 7 days gets `SIMILAR_TITLE` with that artifact's `viewUrl`; it is published anyway. A tag new to the space that is one edit or one swap of two letters away from a tag in use there (tags of 5 characters or more) gets `TAG_SIMILAR` with the `existing` tag, on publishes (also when the content is unchanged) and bulk additions.
- **Web app:** the details panel edits the description and tags. Rows show the description and the tags, each with a colored dot: a hash of the name (FNV-1a with murmur3's finalizer) picks one of 8 colors, the same everywhere. A tag bar above every list (personal, shared, team) shows the tags in use with counts, the most recently updated first, the first 8 and the rest under "More", and a dashed "Untagged" when the list has both. Picking a tag (`?tag=`) shows a second row with the other tags of those artifacts and the intersected counts (tags every match has are left out); picking more adds `?tag=` parameters. The tags filtered by are not repeated in the rows. "By tag" groups the list (one group per tag, the latest few artifacts, "All N"; untagged last). Compact, comfortable and grid views; time-ordered lists are grouped under Today, Yesterday, Last 7 days, Last 30 days and Earlier; the type badge names the file type, colored by kind. Both choices are kept in `localStorage`. People who manage the list select artifacts with a checkbox over the type badge (Shift for a range) and add or remove a tag on all of them, with an undo; the tag picked in the tag bar has a menu to rename (or merge) or remove it everywhere, after a confirmation with the counts per space. "Untagged" offers to copy a request for the person's agent. The search box searches on the server, and a `#tag` word in it filters by that tag.
- **Skill:** the agent writes a one-sentence description and a tag for the project when it publishes something new: it checks `tags` first and reuses a tag in use, else makes one from the project, the repository or the topic, and says which tags it used. Changing the description or tags is not an update: the artifact's update time stays, so lists keep their order. It asks about `SIMILAR_TITLE` (meant as `--update`?) and `TAG_SIMILAR`, and tidies untagged artifacts (proposals from titles, applied after the person agrees) when asked.

## 2. Access logs

An access log records who opened an artifact, so owners can see whether it is used, and cleanup can tell what is unused.

- **What counts as a view:** opening the artifact in the viewer page (the page tells the server, with the person's session), or opening it directly on its own domain (a top-level navigation, `Sec-Fetch-Dest: document`, recorded by the gateway). A script (a request without browser fetch metadata) fetching a single file or a page counts too; a range request does not count again. Subresources, frames (the viewer page's own frame, and embeds in other sites) and downloads from the viewer page do not count, so the cleanup card tells people to mark artifacts used that way "Keep".
- **Data:** `access_log (id, artifact_id, version, at, user_id null, link_id null, via, viewer_key, bucket)`.
  - `via` is `owner`, `team`, `share`, `link` (a temporary link), or `public` (an artifact open to anyone with the link).
  - `viewer_key` is `user:<id>`, `link:<id>`, or for anonymous visitors of public artifacts `anon:<hash>`: an HMAC of the client address and user agent with a key derived from the server secret and the date. It is the same on every server instance for a day, cannot be linked across days, and no address or user agent is stored.
- **Write load:** a viewer opening the same artifact again in the same 30-minute window is not recorded again: `bucket` is the window's number, and a unique index on `(artifact_id, viewer_key, bucket)` drops repeats across server instances. A small in-memory cache skips the database for repeats on one instance. At most 200 anonymous viewers are recorded per artifact in one window, since visitors choose their user agent. Records are written after the response (`ctx.defer`).
- **Last opened:** `artifacts.last_viewed_at`, updated with a view at most once an hour. Cleanup of unused artifacts uses it. An artifact that was never opened counts from its last publish; artifacts that exist when the access log is added count as opened at that moment.
- **Retention:** `ACCESS_LOG_DAYS` (default 90). The hourly job deletes older records in batches.
- **Who sees what:** people who can manage the artifact see, for the last 30 days: views per day, unique viewers, signed-in viewers with their last view, and views through each temporary link. People who only read an artifact see nothing. The docs say that owners can see who opened their artifacts.
- **Interfaces:** `GET /api/v1/artifacts/:id/views?days=30`; a "Views" section in the details panel; `views <link>` in the CLI.

## 3. Quotas

Phase 1 has one limit for everyone (`USER_STORAGE_LIMIT_MB`), counted over the artifacts a person owns.

- **What counts:** a person's usage is the sum of `storage_bytes` of their personal artifacts; a team's usage is the sum over the team's artifacts. Deleted artifacts still count until they are purged (by hand, or by the trash retention in section 5). Moving an artifact into or out of a team moves its bytes, and fails with `QUOTA_EXCEEDED` when the destination has no room.
- **Defaults:** `USER_STORAGE_LIMIT_MB` (2048) and a new `TEAM_STORAGE_LIMIT_MB` (10240) are the defaults until an administrator sets them in the web app.
- **Overrides:** `quota_overrides (owner_kind, owner_id, storage_mb, updated_by, updated_at)`, set by administrators on a person or a team. A limit of 0 means the person or team cannot publish more.
- **Checks:** publishing checks the destination's usage plus the new bytes against its limit, as phase 1 does for people, with the `STORAGE_ALMOST_FULL` warning above 80%.
- **Where it shows:** a "Storage" card in settings (used and limit), the same in team settings, and per person and per team in the admin pages, with a field to change the limit.
- **Instance settings:** `instance_settings (key, value jsonb, updated_by, updated_at)` keeps settings that administrators change in the web app (default limits, trash retention, instance cleanup policy). A value set there wins over the environment variable.

## 4. Reclaiming stored bytes

Blobs are stored once per sha256 and shared by every version that has the same content. Purging an artifact or cleaning up versions removes rows from `version_files`, but the bytes stay. Phase 3 deletes blobs that nothing refers to.

The danger is a race: an upload that reuses an existing blob skips sending its bytes, and its versions refer to the blob only when the upload completes, up to 24 hours later. Deleting the blob in between would publish a broken version. Mark and sweep, with holds, avoids it:

1. **Hold:** when an upload is created, every blob it reuses gets `blobs.held_until = upload.expires_at`, and its `orphaned_at` is cleared.
2. **Mark:** the hourly job sets `orphaned_at = now` on blobs that no `version_files` row refers to and that are not held (in batches, by sha256 order, resuming where it stopped).
3. **Sweep:** blobs with `orphaned_at` older than 24 hours that are still not referenced and not held are deleted from the table and then from storage. The row is deleted first, in a statement that checks both conditions again; if deleting the object fails, a later run deletes it (orphan objects are listed by storage key prefix once a day).
4. **Completing an upload** locks the rows of the blobs it reuses (`FOR SHARE`) and fails with a retryable error when one is gone, so even a bug in the steps above cannot create a broken version.

Each artifact's `storage_bytes` is computed again exactly (the distinct blobs of its remaining versions) whenever versions are removed. The admin statistics show the bytes reclaimed.

## 5. Cleanup policies

A policy belongs to a person (their personal artifacts), a team (set by its admins) or the instance (set by administrators; it applies to people and teams that have none of their own).

- **Rules** (each one is off until set):
  - `keepVersions`: keep the newest N versions (1 to 1000) and delete older ones.
  - `versionDays`: delete versions older than D days (1 to 3650).
  - `unusedDays`: move artifacts nobody opened for D days (7 to 3650) to the trash.
- **Always kept:** the latest version, any version younger than 24 hours, and versions a temporary link that has not ended is pinned to. Artifacts an administrator took down are left alone, and the trash purge skips them too. Artifacts marked "Keep" (`artifacts.keep`, set in the details panel by people who manage it) are never moved to the trash by a policy.
- **Trash:** administrators set how many days deleted artifacts stay in the trash before they are purged (`trashDays`, off by default). The details panel of a deleted artifact says when it will be purged.
- **Telling people:** when a policy moves artifacts to the trash, their owner (or the team admins) get one notification, `cleanup.trashed`, listing them, with a link to restore them.
- **Running:** the hourly job applies policies in batches within its time budget, and records what it removed. Removing versions recomputes `storage_bytes`; the bytes are reclaimed by section 4.
- **Data:** `cleanup_policies (owner_kind, owner_id, keep_versions, version_days, unused_days, updated_by, updated_at)`, with `owner_kind` one of `instance`, `user`, `team`.
- **Interfaces:** a "Cleanup" card in settings, in team settings (admins) and in the admin page; `GET`/`PUT /api/v1/settings/cleanup`, `/api/v1/teams/:slug/cleanup`, `/api/v1/admin/cleanup` (web session only, since policies delete data). The card says what the policy would remove now; saving asks for confirmation when that is anything.

## 6. Statistics for administrators

The admin page gets a "Statistics" tab:

- **Totals:** people (and how many signed in or published in the last 30 days), teams, artifacts (live, deleted, blocked), versions, storage as counted (sum of `storage_bytes`) and as stored (sum of blob sizes), bytes reclaimed in the last 30 days.
- **Activity:** publishes and views per day over 30 days, as a bar chart.
- **Top lists:** the 10 most viewed artifacts in 30 days, the 10 largest artifacts, the 10 people and teams that use the most storage.
- **API:** `GET /api/v1/admin/stats` (administrators). The result is cached for 5 minutes per server instance.

## 7. Security and privacy notes

- Descriptions and tags are text; the web app renders them as text and never as HTML.
- The access log stores no addresses or user agents. Anonymous visitors are counted with a keyed hash whose key changes every day.
- Policies, quotas and retention can delete data, so only a web session can change them.
- Reclaiming bytes deletes only blobs no version refers to, after a 24-hour delay, and never a blob held by an open upload.
