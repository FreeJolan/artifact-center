# Design for the "later" list

Five things that phase 1 set aside: themes, language versions of one artifact, an MCP server, custom domains, and buckets of one's own. They build on [phase 1](phase-1.md), [phase 2](phase-2.md) and [phase 3](phase-3.md), and are built in that order: the first two are small and independent, the MCP server reuses the publishing path, custom domains need a deployment to test on, and own buckets touch storage everywhere.

## 0. Scope and acceptance

1. A person picks a color theme for the web app, or a custom accent color; administrators set the default for everyone. Artifacts themselves are never restyled.
2. A publisher adds a version of an artifact in another language (`deploy --update <link> --lang zh`). Viewers see the language they read when it exists, can switch, and each language has its own link.
3. An agent that speaks MCP publishes, updates, lists and answers comments through `APP_URL/mcp` with an access token, without the CLI.
4. A publisher connects a domain they control to a public artifact; after a DNS check, the artifact opens on that domain over https.
5. An administrator registers an S3-compatible bucket and assigns it to a team; that team's new content is stored there and served from there.
6. Each has tests at the level of the earlier phases, and the custom domain is tested live on `artifact-center-custom-1.space`.

## 1. Themes

- **What a theme is:** an accent color plus the neutrals tinted toward it, in a light and a dark variant. Presets: Teal (the default), Indigo, Rose, Amber and Graphite. A custom theme is one accent color; the app derives the rest and refuses colors that fail contrast (text on the accent at least 4.5:1, the accent against the page at least 3:1, in both variants).
- **Who sets it:** each person in Settings → Appearance; administrators set the instance default in the admin page. A person's choice wins.
- **Data:** `user_preferences (user_id, theme jsonb)`; the instance default is the `theme` instance setting.
- **Applying it:** `GET /api/v1/me` returns the effective theme. The shell sets CSS custom properties on the root element through the CSSOM (the content security policy refuses style attributes and inline styles), and keeps the last theme in local storage so the next page load is drawn in it straight away.
- **Scope:** the web app and the viewer page's own chrome. Never the artifact: it is the publisher's content on its own origin.

## 2. Language versions of one artifact

An artifact can hold its content in several languages. Each language has its own line of versions; access, comments, views and storage stay those of the one artifact.

- **Data:** `versions.lang` (null for the artifact's main language) and `artifact_languages (artifact_id, lang, latest_version, title)`. Languages are BCP 47 tags from a short list (`en`, `zh`, `zh-Hant`, `ja`, `ko`, `fr`, `de`, `es`, `pt`, `ru`, `it`), stored in lower case.
- **Publishing:** `deploy <path> --update <link> --lang zh` adds a version to the `zh` line (the first one creates it). Without `--lang`, a publish goes to the main line as before. On a new artifact, `--lang` names the main line's language (`artifacts.lang`); the viewer picks a reader's language automatically only when the main language is known. `--title` on a language line sets that language's title. Rollback works per line. Unchanged content is detected per line.
- **Hosts:** `<id>-<lang>.FILES_DOMAIN` is the latest version of that language (`zh-hant` in the host for `zh-Hant`), next to `<id>` (main) and `<id>-v<n>` (one version, whatever its language). Language hosts follow the artifact's visibility like the main host: public for `link` artifacts, private otherwise.
- **Viewer page:** `/v/<id>?lang=zh` shows a language; without it, the viewer's language when the artifact has it, else the main one. A language switch sits in the toolbar when there is more than one. The details panel lists the languages with their latest versions.
- **Comments:** threads are anchored to text, so a thread follows its passage in the language it was written on; on another language the panel says the passage is not on this page.
- **Cleanup:** the latest version of every language is always kept; `keepVersions` counts within each language.
- **API and CLI:** `info` lists `languages`; `GET /api/v1/artifacts/:id` returns them with their URLs.

## 3. MCP server

- **Endpoint:** `APP_URL/mcp`, the Streamable HTTP transport without sessions: each JSON-RPC request is a `POST` answered with JSON. `GET` returns 405 (no server-initiated messages).
- **Auth:** `Authorization: Bearer <access token>`, the tokens people create in Settings → Access tokens for CI. A token acts as its person, with the same limits as the CLI: it can narrow access but never widen it.
- **Tools:**
  - `publish`: files given inline (`path` and either `text` or `base64`), up to 20 MiB in all, with `title`, `description`, `tags`, `update` (a link to update), `team` and `lang`. Returns the links and who can open it.
  - `list`, `info`, `remove`, `restore`, `views`.
  - `comments` and `reply` (agent replies carry the client's name from `initialize`).
- **Implementation:** a small JSON-RPC handler for `initialize`, `ping`, `tools/list` and `tools/call` (no dependency), calling the same services as the HTTP API. Publishing writes the blobs directly instead of handing out upload URLs.
- **Setup:** the settings page shows the command for Claude Code (`claude mcp add --transport http artifact-center <url> --header "Authorization: Bearer <token>"`) and the configuration for other clients.

## 4. Custom domains

- **What:** a domain (or subdomain) serves one public (`link`) artifact's latest version at its root. Private artifacts stay on the content domain, where the access cookie lives.
- **Turning it on:** `CUSTOM_DOMAINS=true`, and `CUSTOM_DOMAIN_TARGET`, the host name people point their DNS at (a CNAME, or for an apex domain the A records of the deployment).
- **Connecting a domain:** in the details panel, people who manage the artifact enter the domain. The app shows two records: the CNAME (or A records) to `CUSTOM_DOMAIN_TARGET`, and a TXT record `_artifact-center.<domain>` with a token, which proves control. "Check" looks both up; when they match the domain becomes active. At most 5 domains per artifact. Several artifacts may claim a domain; only one claim is active, the last one whose records checked out. Unproved claims expire after a week, and active domains are re-checked daily.
- **TLS:**
  - On Vercel, the app adds the domain to its project through the Vercel API (`VERCEL_DOMAINS_TOKEN`, `VERCEL_PROJECT_ID`, optional `VERCEL_TEAM_ID`), and Vercel issues the certificate.
  - With Docker, the reverse proxy issues certificates on demand. Caddy's `on_demand_tls` asks `GET /api/v1/domains/allowed?domain=…`, which answers 200 only for active domains. The docs include the Caddyfile.
- **Serving:** the gateway looks the Host up in `custom_domains` (cached for 60 seconds) and serves the artifact like its public host, with the same headers, without the entry script, and with `Content-Security-Policy: frame-ancestors` left open (it is a site of its own). Removing the domain, making the artifact private, or deleting it stops it within a minute.
- **Data:** `custom_domains (domain, artifact_id, token, status, checked_at, created_by, created_at)`.

## 5. Buckets of one's own

- **What:** administrators register more S3-compatible buckets and assign one to a team, for teams whose content must stay in their own storage. New content of that team's artifacts goes to the team's bucket; content already stored stays where it is.
- **Registering a bucket:** endpoint, region, bucket name, path style, and an access key. The secret is encrypted at rest with AES-256-GCM under a key derived from `AUTH_SECRET`, and never returned. Saving runs a check: write, read and delete a probe object.
- **Data:** `buckets (id, name, endpoint, region, bucket, force_path_style, access_key_id, secret_encrypted, created_by, created_at)`, `teams.bucket_id`, `blobs.bucket_id` (empty for the instance's storage). The primary key of `blobs` becomes `(bucket_id, sha256)`, and `version_files.bucket_id` records where each file's bytes are, so serving, deduplication, the credential scan and reclaiming bytes all work per bucket. Deduplication never crosses buckets, so a team's content is never served from someone else's storage.
- **Moving between spaces:** an artifact keeps its bytes where they are; versions published after a move go to the new space's bucket.
- **Removing a bucket:** only when no blob is stored in it.
