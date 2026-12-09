# Phase 1 design

Status: draft for review. Last updated 2026-12-09.

This document describes what Artifact Center builds in phase 1 and how. Read it before you change the data model, the publishing flow, the content gateway, or anything in the security checklist (section 11).

## 0. Assumptions and scope

### 0.1 Assumptions

These decisions shape the rest of the design. The last column shows where each one matters.

| Topic | Decision | Affects |
|---|---|---|
| Positioning | Self-hosted software for teams. Sign-up goes through an allowlist. It is not a public SaaS. | A public service would also need abuse reports, takedowns, quotas and abuse handling (section 11, "Later"). |
| Language | UI and error messages in English and Chinese. English is the default. CLI output and SKILL.md are in English. | 8.1, 9, 10 |
| Default visibility | Private | 5.6 |
| Reference deployment | Vercel + Neon + Cloudflare R2 + Resend | 12 |

### 0.2 In scope

At the end of phase 1, a team can deploy its own instance, let agents publish pages and files, share them with specific people, and view them in the viewer page. In detail:

1. Publishing: a directory or a single file, with versions and a stable link. `--update` adds a version. Unchanged content does not create a version. Rollback is supported.
2. CLI and skill: zero dependencies. The instance serves them itself (install script, `.well-known`).
3. Sign-in: GitHub, Google, generic OIDC, and email magic links. The CLI signs in with a device code. CI uses access tokens. Sign-up goes through an allowlist.
4. Access: private by default. Owners can share by email, or make an artifact open to anyone with the link. A link only opens the latest version.
5. Content gateway: one subdomain per artifact. Private artifacts are authorized with a partitioned cookie.
6. Web app: my artifacts, shared with me, artifact details, viewer page (with rich preview), device login approval, access tokens, admin (allowlist, users, blocking).
7. Deployment: one Vercel project, or a Docker image with Compose.

### 0.3 Out of scope

- Phase 2: comments, notifications, temporary links, teams.
- Phase 3: automatic cleanup, quota policies, tags and descriptions, access logs, reclaiming stored bytes, admin statistics.
- Later: MCP, bring-your-own bucket, per-user custom domains, English and Chinese versions of one artifact, themes.

### 0.4 Acceptance

On a fresh instance, all of the following work:

- Claude Code and Codex install the skill with the install script.
- Asking the agent to "publish this page to Artifact Center" returns a viewer link.
- An artifact shared with an email that has never signed up can be opened by that person after they sign in with a magic link. People it was not shared with cannot open it.
- The same page works in Chrome, Firefox and Safari 26.2 or later, both embedded in the viewer page and opened directly.
- Every malicious-artifact test in section 13 passes.

## 1. Architecture

```
                    ┌───────────── Vercel project (one Node function, routed by Host) ─────────────┐
 Agent + CLI ──①──► │ Platform  app.example.com                                                    │
                    │   /api/auth/*   Better Auth (OAuth, OIDC, magic link, device code, API key)  │
                    │   /api/v1/*     publishing and management API                                │
 Browser ─────③───► │   /v/<id> /open /embed /device …  web app (static files in public/_artc/)    │
     │              │                                                                              │
     │              │ Content gateway  <id>.example-content.com, <id>-v3.example-content.com       │
     └──────④─────► │   auth (partitioned cookie), path resolution, streaming, entry script        │
                    └───────────────┬──────────────────────────────┬───────────────────────────────┘
                                    │⑤ pg pool                     │⑥ S3 API
                              Neon Postgres                  Cloudflare R2
 Agent + CLI ──② presigned PUT, direct upload ────────────────────►│
 Browser ──⑦ large download: gateway 302 to presigned GET ────────►│
```

- **Two registrable domains.** The platform uses `APP_URL`, for example `app.example.com`. It can be a subdomain of a domain you already own. Content uses `FILES_DOMAIN`, for example `example-content.com`. You must register it separately. It must not share a registrable domain with the platform.
- **One Vercel project, one function.** The first Hono middleware routes by `Host`. Requests for `*.FILES_DOMAIN` go to the gateway, so no platform route is reachable on a content domain. The Vercel docs state that `host` is the domain the user requested, including on wildcard domains.
- **Static files.** Vercel serves files under `public/` on every domain of the project, including artifact subdomains. So all platform static files live under `public/_artc/` and have content-hashed names, and uploads reject paths that start with `_artc/`. The gateway's own `/_artc/auth` and `/_artc/check` have no static file behind them, so they reach the function.
- **Docker.** The same Hono app runs on `@hono/node-server` and serves both domains. The app serves static files itself, and only on the platform domain.

### 1.1 Repository layout

```
apps/server/              Hono app: src/platform/, src/gateway/, src/index.ts (Vercel entry), src/node.ts (Docker entry)
  public/_artc/           web app static files (build output)
packages/core/            pure logic, no framework: ids, manifest, path, mime, secrets, content-token, host, routing
packages/db/              Drizzle schema, migrations, repository functions
packages/storage/         BlobStore interface, S3 and local-disk implementations
packages/web/             web app source (native ES modules; the build only hashes file names and copies)
packages/cli/             zero-dependency CLI, one file, Node 18 or later
skills/artifact-center/   SKILL.md, scripts/ (the build copies the CLI in)
deploy/                   vercel.json notes, Dockerfile, compose.yaml, Caddyfile example
tests/                    integration, end-to-end, and browser tests (Playwright)
```

## 2. Technology

| Part | Choice | Version (npm latest on 2026-12-09) | Notes |
|---|---|---|---|
| Language | TypeScript, ESM | — | The server runs on Node 22. The CLI supports Node 18. |
| Server framework | Hono | pinned to `^4.13` | Hono 5 was released on 2026-12-08 and the Vercel docs do not cover it yet. Stay on 4 for now. |
| Database | Postgres; Drizzle ORM + `pg` pool | drizzle-orm 0.45.4, pg 8.23.1 | On Vercel, use `attachDatabasePool` from `@vercel/functions`. Outside Vercel it does nothing, so Docker runs the same code. Supports interactive transactions. |
| Auth | Better Auth + `@better-auth/drizzle-adapter` + `@better-auth/api-key` | 1.7.30 | Plugins: `deviceAuthorization`, `bearer`, `genericOAuth`, `magicLink` |
| Object storage | S3 API (`@aws-sdk/client-s3`, `s3-request-presigner`) | 3.1187.0 | R2, AWS S3, and self-hosted S3-compatible stores such as RustFS. There is also a local-disk implementation. |
| Email | Resend (optional) | — | Without it, magic links are off. |
| Web app | Native ES modules | — | Rich preview uses marked + DOMPurify + highlight.js, bundled into one lazy-loaded module. |
| Tests | node:test or Vitest; Playwright | — | Integration tests run against a real Postgres. |

## 3. Configuration

All configuration comes from environment variables. The server validates them once at startup. If a value is missing or malformed, the server does not start.

| Variable | Required | Notes |
|---|---|---|
| `APP_URL` | Yes | Platform URL, for example `https://app.example.com` |
| `FILES_DOMAIN` | Yes | Content domain, for example `example-content.com`. The gateway URL is `https://<id>.FILES_DOMAIN`. |
| `DATABASE_URL` | Yes | Postgres connection string |
| `AUTH_SECRET` | Yes | Better Auth signing secret |
| `CONTENT_TOKEN_SECRET` | Yes | HMAC key for gateway cookies and bootstrap tokens. Separate from `AUTH_SECRET`. |
| `STORAGE` | Yes | `s3` or `local` |
| `S3_ENDPOINT` `S3_REGION` `S3_BUCKET` `S3_ACCESS_KEY_ID` `S3_SECRET_ACCESS_KEY` | When `s3` | For R2 the endpoint is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` and the region is `auto`. |
| `STORAGE_DIR` | When `local` | Local disk directory |
| `GITHUB_CLIENT_ID` `GITHUB_CLIENT_SECRET` | No | Enables GitHub sign-in |
| `GOOGLE_CLIENT_ID` `GOOGLE_CLIENT_SECRET` | No | Enables Google sign-in |
| `OIDC_ISSUER` `OIDC_CLIENT_ID` `OIDC_CLIENT_SECRET` `OIDC_NAME` | No | Generic OIDC (the team's own SSO). `OIDC_NAME` is the label on the sign-in button. |
| `RESEND_API_KEY` `EMAIL_FROM` | No | Enables magic links |
| `ADMIN_EMAILS` | Yes | Built-in admins, comma-separated. They cannot be removed in the web UI. |
| `SIGNUP_ALLOWED_EMAILS` `SIGNUP_ALLOWED_DOMAINS` | No | Allowlist at startup. Admins can add more in the web UI. |
| `CRON_SECRET` | Yes on Vercel | Authorizes scheduled jobs |
| `MAX_FILE_MB` `MAX_ARTIFACT_MB` `MAX_FILES` | No | Defaults 200, 200, 2000 |
| `USER_STORAGE_LIMIT_MB` | No | Storage limit per user. Default 2048. |

At least one sign-in method must be configured, or the server does not start.

## 4. Data model

Postgres. Generate the Better Auth tables with `npx auth@latest generate`, then manage all migrations with Drizzle. The listings below show columns and constraints, not final Drizzle code.

### 4.1 Better Auth tables

- `user`: `id`, `name`, `email` (unique, lowercase), `emailVerified`, `image`, `createdAt`, `updatedAt`. Extra columns: `role` (`admin` | `member` | `viewer`), `roleSource` (`auto` | `admin`), `disabledAt`.
- `session`, `account`, `verification`: as Better Auth defines them.
- `deviceCode`: the device authorization plugin's table (`deviceCode`, `userCode`, `userId`, `status`, `expiresAt`, `clientId`, …).
- `apikey`: the API key plugin's table. Keys belong to a user through `referenceId` and are stored as SHA-256.

### 4.2 Application tables

```
artifacts
  id              text pk            12 chars, alphabet 0-9a-hjkmnp-tv-z (about 60 bits; also the subdomain)
  owner_id        text not null → user.id
  kind            text not null      'site' | 'file'
  title           text not null      at most 120 chars
  visibility      text not null      'private' | 'link', default 'private'
  routing         text not null      'static' | 'spa', default 'static'
  access_epoch    int  not null      incremented when access narrows; invalidates every issued cookie
  latest_version  int  not null      current version number
  version_seq     int  not null      highest version number allocated
  storage_bytes   bigint not null    size after dedup by sha256 (for usage)
  created_at, updated_at
  deleted_at      timestamptz        soft delete
  blocked_at, blocked_reason         blocked by an admin
  index (owner_id, updated_at desc)

artifact_shares
  artifact_id     text → artifacts.id on delete cascade
  email           text               lowercase
  created_by      text → user.id
  created_at
  pk (artifact_id, email);  index (email)

versions
  artifact_id     text → artifacts.id on delete cascade
  number          int
  content_hash    text               hash of kind + sorted (path, sha256) pairs
  file_count, total_bytes
  routing         text               routing mode at publish time
  created_by      text → user.id
  created_at
  secrets_allowed bool               this version skipped the secret check
  pk (artifact_id, number)

version_files
  artifact_id, version, path, size, sha256, content_type
  pk (artifact_id, version, path);  index (sha256)

blobs
  sha256          text pk
  size            bigint
  storage_key     text               b/<sha256>/<upload session id>
  scanned         bool               secret scan done
  created_at

uploads
  id              text pk            20 chars
  user_id         text → user.id
  artifact_id     text null          set when updating an existing artifact
  base_version    int  null          latest_version when the session was created; detects concurrent updates on complete
  request         jsonb              manifest, title, visibility, shares, routing, allowSecrets
  pending         jsonb              sha256 → storage_key still to upload
  status          text               'open' | 'done'
  result          jsonb null         result after completion; repeated complete calls return it as-is
  created_at, expires_at             24 hours

content_bootstraps
  id              text pk            sha256 of the one-time token
  artifact_id, version (null = latest), user_id, path
  expires_at                         60 seconds

cli_logins
  device_code_hash text pk           sha256 of the device code
  hostname, client_version, ip, user_agent
  created_at, expires_at

signup_rules
  kind            text               'email' | 'domain'
  value           text               lowercase
  created_by, created_at
  pk (kind, value)
```

Decisions:

- **No usernames.** A person is identified by lowercase email. Sign-in providers verify emails and sharing uses emails, so email is the only identity. Changing the identity key after launch would need an expensive migration of every reference.
- **`storage_bytes` is stored, not computed.** On each publish it grows by the size of the sha256s that are new in this version and that the artifact never had before. A user's usage is `sum(storage_bytes)`, with no cross-table dedup per request. It is an approximation: the same content in two of one person's artifacts counts twice. Phase 1 accepts that.
- **Every update is conditional.** Advancing the version is `UPDATE … WHERE latest_version = $base RETURNING`, and a publish runs in one transaction (section 6.4).
- **No physical foreign keys into Better Auth tables other than `user`.** User deletion is handled separately. Phase 1 only disables users and never deletes them.

## 5. Identity, sign-in and permissions

### 5.1 Sign-in methods

| Method | Configuration | How the email counts as verified |
|---|---|---|
| GitHub | Built into Better Auth, `requireEmailVerification: true` | `verified` from `/user/emails` |
| Google | Same | `email_verified` |
| Generic OIDC | `genericOAuth` with `discoveryUrl`, PKCE on, `requireEmailVerification: true` | `email_verified` claim |
| Email magic link | `magicLink`, only when Resend is configured | Clicking the link |

- Identity is the verified email. An unverified email never gets a session.
- Sign-ins with the same email through different methods merge into one user. Turn on `account.accountLinking`, trust only the methods above, and link only when the email is verified.
- Avatars are accepted only from GitHub and Google avatar hosts. Otherwise the UI shows the first letter of the name. The platform CSP `img-src` uses the same host list.

### 5.2 Who can sign in: allowlist and roles

| Role | How a user gets it | What it allows |
|---|---|---|
| `admin` | Listed in `ADMIN_EMAILS`, or set by an admin | Everything `member` can do, plus managing the allowlist, users and blocks |
| `member` | Email or email domain is on the allowlist (environment or web UI) | Publish, manage own artifacts, view artifacts shared with them |
| `viewer` | Not on the allowlist, but someone shared an artifact with this email | View artifacts shared with them. Cannot publish or create tokens. |
| Anyone else | — | Sign-in refused with "This instance is open to invited people only." |

- On first sign-in, the `user.create.before` hook rejects emails that are neither on the allowlist nor in any share list.
- The `session.create.before` hook computes the role on every sign-in. If an admin set the role by hand (`roleSource = 'admin'`), that value wins.
- A person with a share can sign in without being on the allowlist, because the share is the invitation. A team can send a report to someone outside the team, and that person still cannot publish on the instance.
- A user with `disabledAt` set cannot sign in. All of their sessions are revoked and their tokens stop working.

### 5.3 Web sessions

- Better Auth's default cookie with prefix `ac`: `__Secure-ac.session_token`. HttpOnly, Secure, `SameSite=Lax`, no `Domain`, so it belongs to the platform host only.
- The `__Host-` prefix blocks one more attack: a sibling subdomain of the platform domain setting a forged cookie. Better Auth does not support it directly. A workaround that renames the cookie is not verified yet (section 14, S5). If it does not work, keep `__Secure-`, and state in the deployment docs that every other subdomain of the platform's domain must be trusted.
- Sessions last 30 days and renew on use, at most once a day. The device flow issues the same kind of session, so the CLI must sign in again after 30 days without use.
- `trustedOrigins` contains only `APP_URL`. Better Auth checks `Origin` only on requests that carry cookies, so `/api/v1/*` must do the same: a write request authenticated by cookie must have `Origin` equal to `APP_URL` and `Sec-Fetch-Site: same-origin`. Requests that use a bearer token or an API key carry no cookie and skip this check.

### 5.4 CLI sign-in: device code

The CLI calls our own endpoints, which wrap Better Auth, so the CLI does not depend on Better Auth's paths. The wrapper also records the machine that started the login and shows it on the approval page. This lets a user spot and refuse a login that someone else started and tricked them into approving.

```
CLI                                   Platform                              Browser
POST /api/v1/cli/login  ──────────►   auth.api device/code
  {hostname, clientVersion}             (client_id=artifact-center-cli)
                                      store cli_logins (hostname, version, IP)
◄─ {deviceCode, userCode, url,
    interval, expiresIn}
(give url to the user;                                                      open APP_URL/device?code=XXXX-XXXX
 the agent ends its turn)                                                   not signed in → sign in first
                                      GET /api/auth/device?user_code=…   ◄─ page claims the code
                                      page shows hostname, CLI version,
                                      IP, start time, and "Only approve a
                                      login you just started"
                                      POST /api/auth/device/approve      ◄─ user clicks Approve
POST /api/v1/cli/login/poll ──────►   device/token
  {deviceCode}                        pending  → 202 {status:'pending'}
◄─ {token, user}                      approved → session token
```

- `validateClient` accepts only `artifact-center-cli`. Without it, Better Auth does not check `client_id` at all.
- Device codes expire after 15 minutes (the plugin default is 30). The polling interval is 5 seconds.
- After sign-in, the CLI sends `Authorization: Bearer <token>` on every request, and the `bearer()` plugin turns it into a session. Do not turn on `requireSignature`. It rejects tokens issued by the device flow.
- `POST /api/v1/cli/logout` revokes the session. In the web app, Settings → Signed-in devices lists every CLI session with its hostname (joined through `cli_logins`) and can revoke it.

### 5.5 CI access tokens

- Use `@better-auth/api-key` with prefix `artc_`, expiry from 7 to 365 days, and `enableSessionForAPIKeys: true`. **Turn off the plugin's built-in rate limit.** By default it allows only 10 requests per key per day. Rate limiting lives in the WAF and the application layer (section 11).
- When `ARTIFACT_CENTER_TOKEN` is set, the CLI sends it in the `x-api-key` header and does not need to sign in.
- Only `member` and `admin` can create tokens, only in the web app. The plaintext is shown once.
- Secret scanning includes `artc_` tokens, so a token cannot be published by accident.

### 5.6 Permissions

| Action | Owner | People on the share list | Anyone (`link` artifacts) | Admin |
|---|---|---|---|---|
| View the latest version | ✓ | ✓ | ✓ | `link` artifacts only |
| View old versions and version history | ✓ | ✓ | ✗ | Same |
| Publish a version, roll back, rename | ✓ | ✗ | ✗ | ✗ |
| Change visibility or the share list | ✓ | ✗ | ✗ | ✗ |
| Delete, restore, purge | ✓ | ✗ | ✗ | ✗ |
| Block, unblock | ✗ | ✗ | ✗ | ✓ |

- **Admins cannot view other people's private artifacts.** An admin can block an artifact by ID. After that nobody can open it, and the owner cannot unblock it. This is the minimum tool a self-hosted instance needs to deal with abusive content.
- **`link` opens only the latest version.** Otherwise anyone who knows the ID can try old version hosts (`<id>-v1`, `<id>-v2`, …), and content the owner removed in a newer version would still leak.
- **Only a person in the web app can widen access.** Widening means `private` → `link`, or adding people to the share list. The CLI and tokens can set visibility only when they create an artifact, and on update they can only narrow it. An agent cannot widen access on its own.
- **Narrowing access increments `access_epoch`.** Both `link` → `private` and removing a person from the share list count. Gateway cookies issued before the change stop working at once.

## 6. Publishing

### 6.1 Flow

```
CLI                                           Platform
1 scan the directory: rejected files,
  secret scan, sha256, <title>, router check
2 POST /api/v1/uploads ───────────────────►   validate the manifest → compare content hash
                                                (same as latest version → return unchanged)
                                              → look up blobs, find missing sha256s
                                              → an upload target for each missing one
                                                (presigned PUT or this server's URL)
◄──────────────── {uploadId, plan[], …}
3 upload per plan (3 in parallel,
  3 retries each) ────────────────────────►   R2 (or this server's PUT endpoint)
4 POST /api/v1/uploads/:id/complete ──────►   check every file is uploaded and verified
                                              → secret-scan new text files
                                              → one transaction: record blobs, write the
                                                version and files, advance latest version
◄──────────────── publish result
```

### 6.2 Manifest rules

- Limits: at most 2000 files, 200 MiB per file, 200 MiB in total, 512 characters per path, 255 per path segment. The limits are configurable.
- Paths: relative, separated by `/`. No empty segments, `.`, `..`, backslashes or control characters. No duplicates in one manifest.
- Always rejected: `.git/`, `node_modules/`, `.DS_Store`, `*.map`, and paths that start with `_artc/` (the platform's reserved prefix).
- Rejected as likely secrets, unless `--allow-secrets` is set: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, and SSH keys such as `id_rsa`.
- A site must have `index.html` at the root. A file artifact has exactly one file, not in a subdirectory. A single `.html` file is published as a site, as its `index.html`.
- Content hash: `sha256(kind + for each file sorted by path: "\n" + path + "\0" + sha256)`.

### 6.3 Upload plan

`POST /api/v1/uploads` returns `plan`, an array of upload targets. The CLI does not need to know the storage backend. It runs each entry as given:

```json
{ "sha256": "…", "size": 1234, "method": "PUT", "url": "https://…", "headers": { "x-amz-checksum-sha256": "<base64>", "content-length": "1234" } }
```

- **S3 (R2).** The object key is `b/<sha256>/<uploadId>`. Presign `PutObjectCommand({ ContentLength, ChecksumSHA256 })` for 15 minutes, with `x-amz-checksum-sha256` in `unhoistableHeaders`. The header then stays a signed request header instead of moving into the query string, and R2 checks the body against it. A tampered body gets `400 BadDigest`, and a request without the header gets `403 SignatureDoesNotMatch` (verified, section 14, S2). Do not set `Content-Type`. Every object is stored as `application/octet-stream`, so a direct request downloads it and never renders it.
- **Local disk.** `url` is `APP_URL/api/v1/uploads/:id/blobs/:sha256`. The server hashes the body while it receives it, rejects a mismatch, and moves the file into place with an atomic rename.
- **Every upload writes its own key and never overwrites an object.** If two sessions upload the same content at the same time, each writes its own copy. The first to complete is recorded in `blobs`. The other copy stays until the scheduled job removes it. Writing to the same key for the same content races with garbage collection, so every upload gets its own key.
- **No multipart upload in phase 1.** A single PUT covers 200 MiB (R2 allows about 5 GiB per PUT). Also, R2 multipart uploads do not support a sha256 checksum of the whole object.

### 6.4 Complete

1. The session must be `open`, not expired, and owned by the current user. If it is already `done`, return the stored `result`. Clients can retry this call safely.
2. Check each object in `pending`:
   - S3: `HeadObject` with `ChecksumMode: ENABLED`. The object must exist, its size must match, and `ChecksumSHA256` must match the expected value. R2 enforced the checksum at upload time (section 14, S2), so the server does not read objects back to hash them.
   - Local disk: the server already verified the file when it received it.
3. Secret scan. Scan only files that are new in this upload, have a text-like extension and are at most 1 MiB. Read at most 16 MiB per publish. Mark scanned blobs in `blobs.scanned` so they are never scanned again. The CLI has already scanned every text file locally. This pass covers clients that do not use the CLI. On a hit, return `SECRET_DETECTED` with the file name and the secret type, never the secret itself.
4. Storage limit. If `sum(storage_bytes)` plus the new bytes exceeds the user's limit, return `QUOTA_EXCEEDED`. Above 80%, add `STORAGE_ALMOST_FULL` to `warnings`.
5. One transaction:
   - `INSERT blobs … ON CONFLICT DO NOTHING`
   - New artifact: `INSERT artifacts`. On an ID collision, pick a new ID and retry.
   - Existing artifact: `UPDATE artifacts SET latest_version = latest_version + 1, version_seq = version_seq + 1 … WHERE id = $1 AND latest_version = $base AND deleted_at IS NULL RETURNING`. If no row is updated, someone published a version in the meantime. Return 409 `VERSION_CONFLICT` with the current version number. With `--force`, the CLI starts again from the latest version.
   - `INSERT versions`, `version_files`
   - `UPDATE uploads SET status = 'done', result = …`

### 6.5 Routing modes

- `static`: a missing path returns 404, using `404.html` if the site has one.
- `spa`: a missing path returns `index.html` for navigation requests. A navigation request has `Sec-Fetch-Mode: navigate`, or has `text/html` in `Accept` and a path without an extension. Missing scripts, styles and images still return 404.
- If the CLI finds history-router patterns in JS files (`createWebHistory(`, `createBrowserRouter(`, `<BrowserRouter` and similar), it uses `spa`, sets `routing: "spa"` in its output, and adds a one-line explanation. `--spa` and `--static` override the detection.
- Every artifact sits at the root of its own origin, so root-relative paths such as `/assets/app.js` work as they are. The CLI does not need to warn about root-relative URLs or history routers.

### 6.6 Title

- New artifact: `--title`, else the `<title>` of `index.html`, else the file name, else `Untitled`.
- Update: the title changes only when `--title` is given. Otherwise a title edited in the web app would be silently replaced by the page's `<title>` on the next update.

### 6.7 Delete, restore, purge, roll back

- Delete is a soft delete that sets `deleted_at`. The gateway returns 410 to everyone. When the owner opens the artifact on the platform, the page offers to restore it.
- Restore clears `deleted_at`.
- Purge deletes the artifact and its versions, files and shares. Access ends at once. Phase 1 does not reclaim the stored bytes. Reclaiming them is phase 3 work, and it must handle the race where a new upload references a blob while it is being deleted.
- Rolling back to version k copies the file list of version k into a new version n+1. History is not rewritten.

## 7. Content gateway

### 7.1 Hostnames

| Hostname | Meaning |
|---|---|
| `<id>.FILES_DOMAIN` | Latest version |
| `<id>-v<n>.FILES_DOMAIN` | Version n. The ID alphabet has no `-`, so parsing is unambiguous. |
| `FILES_DOMAIN` itself | 302 to `APP_URL` |
| Anything else | 404 |

A wildcard certificate covers one subdomain level, so versions cannot use two levels such as `v3.<id>.FILES_DOMAIN`.

### 7.2 Request handling

1. Parse the hostname into `(id, version | null)`.
2. Look up the artifact:
   - Navigation requests always query the database.
   - Subresource requests may reuse a result the same instance fetched in the last 2 seconds.
   - A version's file list never changes, so it goes into an in-memory LRU cache.
3. Branch on the artifact's state:
   - Does not exist: 404.
   - Blocked: 451, with a page that says an admin blocked it.
   - Deleted: 410.
   - Requested version does not exist: 404.
4. Choose the access mode:
   - `visibility = 'link'` and the request is for the latest version: public mode.
   - Anything else: private mode, with the cookie check in section 7.3.
5. Two request headers get special handling:
   - `Service-Worker: script`: browsers send this header when they register a service worker. Return 403. A service worker outlives the response that installed it. It would keep intercepting requests on the artifact's origin after the artifact is updated, made private or deleted, and the gateway could no longer enforce access.
   - In private mode, a non-navigation request must have `Sec-Fetch-Site: same-origin`, or it gets 403. Requests without the header (curl, old browsers) pass, because they do not attach cookies on behalf of another site.
6. Resolve the path:
   - Sites:
     - `/` maps to `index.html`. A directory maps to `dir/index.html`.
     - If `x/index.html` exists and the request is for `/x`, redirect 302 to `/x/`.
     - If nothing matches, `spa` follows section 6.5. `static` uses `404.html`, or the platform's 404 page if there is none.
   - File artifacts:
     - `/` redirects 302 to `/<file name>`.
     - Every other path returns 404.
7. Send the response (sections 7.4 and 7.5).

### 7.3 Private access

**Cookie:** `__Host-ac_content=<content token>; Secure; HttpOnly; SameSite=None; Partitioned; Path=/; Max-Age=14400`

- The content token is `base64url(JSON {a: artifact id, v: version or null, u: user id, e: access_epoch, x: expiry}) + "." + HMAC-SHA256(CONTENT_TOKEN_SECRET)`, with the signature truncated to 128 bits.
- The gateway checks the signature and the expiry, that `a` and `v` match the current hostname exactly, and that `e` equals the artifact's current `access_epoch`.
- Disabling a user invalidates all of their cookies: the gateway rejects the cookie if user `u` is disabled. This needs a `user` lookup, which joins into the same query as the artifact lookup.
- **`Partitioned`.** Inside the viewer page's iframe, the cookie is stored in the platform site's partition, so the browser sends it only when the platform embeds the artifact. When the artifact is opened directly, the cookie lives in the content site's own partition. MDN lists this feature as Baseline since December 2025.
- **`__Host-`.** Sibling subdomains cannot set a cookie with the same name.

**When the cookie is missing or invalid:**

- Navigation with `Sec-Fetch-Dest: iframe`: 302 to `APP_URL/embed/<id>?v=&path=`.
- Other navigation: 302 to `APP_URL/open/<id>?v=&path=`.
- Any other request: 401.
- Every redirect carries `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.

**Platform `/open` and `/embed`:**

1. Not signed in:
   - `/open` redirects to the sign-in page and comes back afterwards.
   - `/embed` shows a "Sign in to view" button that signs in in the top-level window. OAuth cannot run inside an iframe.
2. Check permissions as in section 5.6:
   - No permission: show "No access" and who the owner is.
   - Owner, and the artifact is deleted: offer to restore it.
3. Permission granted:
   - Create a random one-time bootstrap token, store it in `content_bootstraps`, valid for 60 seconds.
   - 302 to `https://<hostname>/_artc/auth?t=<token>`.
4. Gateway `/_artc/auth`:
   - `DELETE FROM content_bootstraps WHERE id = sha256(t) AND expires_at > now() RETURNING …`. Only a deleted row counts, so each token works once.
   - Check the hostname, set the cookie, then 302 to `/_artc/check?next=<path>` on the same host.
5. Gateway `/_artc/check`:
   - If the request carries the cookie, 302 to `next`. `next` must start with `/` and not with `//` or `/\`, so it cannot redirect to another site.
   - If it does not, the browser refused to store the cookie. Redirect back to `/embed` and say so.
6. `/embed/*` has `frame-ancestors 'self'`, so only the platform can embed it. `/open/*` has `frame-ancestors 'none'`.

**Browsers without partitioned cookies** (mainly Safari 18.5 to 26.1): the cookie cannot be set inside the iframe, so `/_artc/check` redirects back to `/embed` with a flag. `/embed` then shows "This browser cannot show private artifacts inside the page" and an "Open in new tab" button. Phase 1 stops there. A fallback that carries the credential in the hostname is deferred.

### 7.4 Response headers

| Case | Headers |
|---|---|
| Every response | `X-Content-Type-Options: nosniff`; `X-Robots-Tag: noindex, nofollow`; `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| Private mode | `Cache-Control: private, no-cache` (`private, max-age=86400` on version hosts); `Cross-Origin-Resource-Policy: same-origin`; `Content-Security-Policy: frame-ancestors 'self' APP_URL`; `Referrer-Policy: no-referrer` |
| Public mode | `Cache-Control: no-cache`; `Access-Control-Allow-Origin: *`; `Cross-Origin-Resource-Policy: cross-origin`; `Referrer-Policy: strict-origin-when-cross-origin` |
| Every file | `ETag: "<sha256>"`, or `"<sha256>-e<entry script version>"` for HTML with the injected script. Supports `If-None-Match`, and single-range `Range` with `If-Range`. |
| File artifacts, and types that cannot be previewed | `Content-Disposition: attachment; filename*=UTF-8''…` |
| The gateway's own error and 404 pages | `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` |

- Content responses **never** carry `Access-Control-Allow-Credentials`.
- The gateway sets no other cookie on the content domain.

### 7.5 Large files: 302 to R2

A file that meets both conditions below does not pass through Vercel. The gateway redirects 302 to a presigned R2 GET that is valid for 10 minutes.

1. It is the file of a file artifact, or a file of 8 MiB or more in a site.
2. Its type is on the list of types that cannot run scripts: PDF, PNG, JPEG, GIF, WebP, AVIF, audio, video, ZIP, and other download-only types.

- The presigned URL sets `ResponseContentType` and `ResponseContentDisposition` to choose the type and inline or attachment. R2 honours both, including a UTF-8 file name, and honours `Range` (verified, section 14, S3).
- **HTML, SVG, XML, JS and every text type are always served by the gateway and never redirected to R2.** The R2 hostname is one origin shared by every artifact, so nothing that can run scripts may render there.
- If a site's script uses `fetch` to read a large file that redirects to R2, the bucket needs a CORS rule that allows GET from `https://*.FILES_DOMAIN`. R2 matches this wildcard origin against subdomains and rejects other origins (verified, section 14, S3).

### 7.6 Entry script (minimal)

- **Injected only into HTML pages of sites.** Insert `<script src="/_artc/e1.js" async></script>` after `<head>`. The gateway looks for the insertion point only in the first 64 KiB and streams the rest unchanged, so pages of any size get the script.
- **The script is a same-origin external file.** It lives in `public/_artc/`, and Vercel serves `public/` on every domain. As long as the artifact's own CSP allows `'self'` scripts, it does not block the entry script.
- **Phase 1 does three things, and only when the viewer page embeds the artifact and the handshake with the viewer page succeeds:**
  1. On navigation, report the current path and title to the viewer page.
  2. Open links to other sites, and links with `target="_top"`, in a new tab. The viewer page's iframe does not let the artifact navigate the top window, so without this those links do nothing.
  3. Hand downloads to the viewer page. Firefox refuses `blob:` and `data:` downloads, and WebKit every download, from a frame of another site, sandboxed or not. For a link with `download` that points to a file the page can read (its own files, `blob:` and `data:` URLs), including links that are clicked without being added to the document, the script fetches the file and posts it to the viewer page. The viewer page saves it under a cleaned-up name. A page can post that message itself, so the viewer page saves immediately only during a user activation (`navigator.userActivation.isActive`), asks first otherwise, and never shows more than one such question at a time.
- Floating buttons, comments on selected text, and heading navigation come in phase 2, built on this script.
- Both sides check the other's origin exactly when they exchange messages. The viewer page accepts only `https://<id>.FILES_DOMAIN`. The script accepts only `APP_URL`.

## 8. Platform API

### 8.1 Conventions

- **Prefix and auth.** Everything is under `/api/v1` and returns JSON. Auth is checked in this order: `x-api-key` (CI token), `Authorization: Bearer` (CLI session), session cookie (web app). Write requests that use the cookie must pass the Origin check in section 5.3.
- **Errors.** `{ "ok": false, "error": { "code", "message", "details"?, "requestId" } }`. Every server error message exists in English and Chinese. The server picks one by `Accept-Language` and falls back to English. The CLI always sends `Accept-Language: en`. A test scans the source and fails on any error message that lacks either language.
- **CLI update notice.** The CLI's User-Agent is `artifact-center-cli/<version>`. If it is older than the version the server bundles, the response includes `cliUpdate: { current, latest, command }`.
- **Request IDs.** Every response has `X-Request-Id`. Errors also put it in `error.requestId`.

### 8.2 Endpoints

| Endpoint | Used by | Notes |
|---|---|---|
| `POST /cli/login` | CLI | Start a device login: `{hostname, clientVersion}` → `{deviceCode, userCode, url, interval, expiresIn}` |
| `POST /cli/login/poll` | CLI | `{deviceCode}` → 202 `pending`, or `{token, user}` |
| `POST /cli/logout` | CLI | Revoke the current session |
| `GET /me` | All | Current user, role, storage used and limit, the CLI version the server bundles |
| `POST /uploads` | CLI | See section 6. Request: `{kind, files, artifactId?, title?, visibility?, shares?, routing?, allowSecrets?, force?}`. Response: `{unchanged: true, …publish result}`, or `{uploadId, artifactId, isUpdate, plan, expiresAt}` |
| `PUT /uploads/:id/blobs/:sha256` | CLI | Only with local-disk storage |
| `POST /uploads/:id/complete` | CLI | Returns the publish result (section 10.3) |
| `GET /artifacts?scope=mine\|shared&deleted=1&cursor=` | All | My artifacts, or artifacts shared with me. Newest update first, cursor pagination, 50 per page. |
| `GET /artifacts/:id` | All | Details and version history. Only the owner sees the share list. |
| `PATCH /artifacts/:id` | All | `{title?, visibility?, routing?}`. Widening access requires a web session; other callers get `ACCESS_EXPAND_FORBIDDEN`. |
| `POST /artifacts/:id/shares` | Web app | `{add?: [email], remove?: [email]}`. The CLI and tokens can only `remove`. |
| `POST /artifacts/:id/rollback` | All | `{version}` → new version |
| `DELETE /artifacts/:id` | All | Soft delete |
| `POST /artifacts/:id/restore` | All | Restore |
| `POST /artifacts/:id/purge` | All | Purge. Requires `{confirm: "<artifact id>"}`. |
| `GET /artifacts/:id/preview?v=&mode=text\|zip` | Web app | Data for rich preview. Text: up to the first 2 MiB. ZIP: reads only the central directory with range requests (at most 5000 entries). Same permissions as the gateway. |
| `GET /admin/signup-rules` | Admin | Allowlist |
| `POST /admin/signup-rules`, `DELETE /admin/signup-rules` | Admin | Add to or remove from the allowlist |
| `GET /admin/users?q=` | Admin | User list |
| `PATCH /admin/users/:id` | Admin | `{role?, disabled?}` |
| `POST /admin/artifacts/:id/block`, `POST /admin/artifacts/:id/unblock` | Admin | Block or unblock. `block` requires a reason. |
| `GET /api/cron/hourly` | Vercel Cron | Requires `Authorization: Bearer CRON_SECRET`. Removes expired upload sessions, bootstrap tokens and `cli_logins`, and deletes unregistered objects (expired entries in `uploads.pending`). |

For access tokens and signed-in sessions, the web app calls the endpoints that the Better Auth plugins provide (`/api/auth/api-key/*`, `/api/auth/list-sessions`, and so on).

## 9. Web app

Native ES modules, no frontend framework. English and Chinese strings live in one `i18n.mjs`, with English as the default. Light and dark themes. The platform CSP is `script-src 'self'`, with no inline scripts.

| Path | Page |
|---|---|
| `/` | Signed out: a short introduction and a sign-in button. Signed in: my artifacts, grouped by date, with details on the right. |
| `/shared` | Shared with me |
| `/v/<id>`, `/v/<id>?v=3&path=…` | Viewer page |
| `/device?code=` | CLI login approval |
| `/login` | Sign-in methods, as configured |
| `/settings` | Language and theme, access tokens, signed-in devices |
| `/admin` | Allowlist, users, blocks |

**Artifact details:**

- Rename.
- Visibility: private, or anyone with the link. Widening asks for confirmation and states that content already viewed or downloaded cannot be taken back.
- Share list: enter emails. Suggestions come from people the user has shared with before.
- Version history: copy the link of each version, or make it the latest.
- Delete, restore, purge (purge requires typing the artifact ID).
- Copy the viewer link or the artifact link.

**Viewer page:**

- **Top bar:** title, version picker, copy link (viewer link or artifact link), open in new tab, download (file artifacts). The owner also gets "Manage", which opens the details in place.
- **Sites:**
  - For the latest version of a `link` artifact, the iframe points straight at the gateway URL. In every other case it points at `/embed/<id>` first.
  - The iframe has `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"`, `allow="clipboard-write; fullscreen"` and `referrerpolicy="no-referrer"`. It never gets `allow-top-navigation`.
- **Rich preview for file artifacts:**

  | File | Display |
  |---|---|
  | PDF | iframe |
  | Images, audio, video | Native elements |
  | Code | Highlighted, with line numbers |
  | JSON | Collapsible |
  | Markdown | Rendered after DOMPurify sanitizes it with a narrow allowlist |
  | CSV, TSV | Table |
  | ZIP | File list |
  | Text | Detects BOM and GB18030 |
  | Anything else | Download button |

  User-provided text is never inserted into platform pages as HTML.

**Platform security headers:**

- CSP: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: <avatar hosts> https://*.FILES_DOMAIN <S3 origin>; media-src 'self' https://*.FILES_DOMAIN <S3 origin>; frame-src 'self' https://*.FILES_DOMAIN <S3 origin>; connect-src 'self'; frame-ancestors 'none'`. `/embed/*` uses `frame-ancestors 'self'`.
- `<S3 origin>` is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, because the gateway redirects images, audio, video and PDFs there.
- Also: `Cross-Origin-Opener-Policy: same-origin`, `Referrer-Policy: same-origin`, HSTS.

## 10. CLI and skill

### 10.1 CLI

`artifact-center.mjs`: one file, zero dependencies, Node 18 or later. It prints exactly one JSON result to stdout and writes progress to stderr.

| Command | Notes |
|---|---|
| `deploy <path>` | Publish. Options: `--update <link>`, `--title`, `--link`, `--private`, `--share a@x.com,b@y.com`, `--spa`, `--static`, `--allow-secrets`, `--force` |
| `login`, `login --complete` | Device login. The first step returns a link. The second polls for up to 100 seconds. |
| `logout`, `whoami` | |
| `list [--shared] [--all]` | My artifacts, or artifacts shared with me. `--all` includes deleted ones. |
| `info <link>` | Details and version history |
| `remove <link> [--purge]`, `restore <link>` | |

- **Accepted links:** viewer link, artifact link, version link, bare ID.
- **Credentials** live in `~/.config/artifact-center/credentials.json` with mode 0600, one entry per server URL. If the file exists but cannot be read, the CLI stops with an error instead of treating the user as signed out, so a permissions problem never starts a new login.
- **Server URL**, in order of precedence: `--server`, the `ARTIFACT_CENTER_SERVER` environment variable, `scripts/server.json` in the skill directory. The instance writes that file when it serves the skill.
- **When not signed in, `deploy` starts a login** and returns `LOGIN_REQUIRED`, with the approval link in `error.details.url`. If the user ran `logout`, it returns `LOGGED_OUT` and does not start a login.

### 10.2 Local checks

The CLI runs these before uploading. The server repeats them on complete.

- Rejected files (section 6.2).
- Symlinks are rejected.
- Secret scan of every text-like file. Rules cover PEM private keys, AWS, GitHub, Slack, `sk-` keys, JWTs, and `artc_` tokens.
- History-router detection to choose the routing mode.

### 10.3 Output

```json
{
  "ok": true,
  "artifactId": "k3x9…",
  "version": 3,
  "viewUrl": "https://app.example.com/v/k3x9…",
  "url": "https://k3x9….example-content.com/",
  "versionUrl": "https://k3x9…-v3.example-content.com/",
  "visibility": "private",
  "shares": ["a@x.com"],
  "access": "Private: only you and a@x.com can open it, after signing in.",
  "routing": "static",
  "unchanged": false,
  "uploaded": { "files": 4, "bytes": 182311 },
  "warnings": [],
  "notice": "… (optional, shown once)",
  "cliUpdate": { "…": "(optional)" }
}
```

### 10.4 SKILL.md

English. Covers phase 1 features only:

- When to use it.
- How to publish: publish build output only; pass `--update` to update; titles.
- How to report the result: give `viewUrl` first, relay `access`, explain `warnings`.
- Sign-in: put the link in the reply, then end the turn.
- Visibility: private by default. Add `--link` and `--share` only when the user asks. Widening access happens in the web app.
- Secrets: add `--allow-secrets` only when the user explicitly asks.
- Management commands.

The `description` names the service and the requests it handles (publish a page, a site or a file, get a shareable link), so agents pick it for those requests and not for other hosting tools.

### 10.5 Distribution

| Path | Content |
|---|---|
| `GET /skill/install.sh` | Install script with `APP_URL` filled in |
| `GET /skill/artifact-center.tar.gz` | Deterministic tar.gz of the skill: SKILL.md, `scripts/artifact-center.mjs`, `scripts/server.json` |
| `GET /.well-known/agent-skills/index.json` | Discovery index for `npx skills add <APP_URL>`: `type: archive`, with sha256 |

- **Install script.** Installs to `~/.agents/skills/artifact-center`, then links it into the skill directory of each agent found on the machine, using a table of known agent directories. If the target is already a symlink (for example, to a local checkout), it is left alone.
- **Every `npx skills` command we print sets `DISABLE_TELEMETRY=1`.** Otherwise the skills tool reports the instance's domain to skills.sh.
- **The skill name is `artifact-center`.**

## 11. Security checklist

This table collects the isolation rules and the publishing and sign-in rules. Reviews go through it row by row.

| Area | Rule | Section |
|---|---|---|
| Domains | Platform and content on two registrable domains. One subdomain per artifact. The only cookie on the content domain is the gateway's `__Host-ac_content`. | 1, 7 |
| Platform session | HttpOnly, Secure, `SameSite=Lax`, no Domain. Cookie-authenticated write requests check `Origin` and `Sec-Fetch-Site`. | 5.3 |
| Content auth | One-time bootstrap token (60 seconds) exchanged for a partitioned cookie (4 hours). Invalidated by epoch. Disabled users' cookies are rejected. | 7.3 |
| Between artifacts | Private responses send CORP `same-origin`. Non-navigation requests must be same-origin. `frame-ancestors` allows only the platform. | 7.2, 7.4 |
| Viewer page | iframe sandbox without `allow-top-navigation`. postMessage checks origins exactly. | 7.6, 9 |
| Permissions | Private by default. `link` opens only the latest version. Only the web app can widen access. Admins cannot view private artifacts. | 5.6 |
| Sign-up | Allowlist. People with a share can only view. Only verified emails count. | 5.2 |
| Device code | Approval page shows hostname and IP. `client_id` is validated. Codes expire after 15 minutes. | 5.4 |
| Upload | Storage verifies sha256. Every upload writes its own key. Objects are stored as octet-stream. | 6.3 |
| Secrets | Scanned by the CLI and by the server. `--allow-secrets` is recorded on the version. | 6.4, 10.2 |
| R2 redirect | Only types that cannot run scripts are redirected. HTML, SVG and text are always served by the gateway. | 7.5 |
| Service workers | Always 403 | 7.2 |
| Preview | User text never enters platform HTML. Markdown is sanitized by DOMPurify with a narrow allowlist. ZIP and CSV parsing have limits so malicious files cannot stall the page. | 9 |
| Rate limits | Vercel WAF: `/api/auth/*` 60 per 10 minutes per IP; `/api/v1/uploads` 30 per minute; `/api/v1/cli/login` 10 per 10 minutes. Docker uses the same numbers in an application-level limiter (in-memory counters). | 12 |
| Secrets in config | `AUTH_SECRET`, `CONTENT_TOKEN_SECRET` and the S3 keys are independent. Logs never record cookies, `Authorization` headers or presigned URLs. | 3 |

**Later (only needed to run a public instance):** abuse reports, a strict sandbox or an interstitial page for public artifacts from strangers, per-user publish rate limits, audit logs.

## 12. Deployment

### 12.1 Vercel (reference deployment)

1. **Project.** Create a Vercel project from the repository with root directory `apps/server`.
2. **Database.** Install Neon from the Vercel Marketplace on the free plan. It injects `DATABASE_URL`. Put functions in the same region as the database.
3. **R2:**
   - Create a private bucket with a location hint near the functions.
   - Create an API token that can read and write only this bucket.
   - Add a CORS rule that allows GET and HEAD from `https://*.FILES_DOMAIN`.
4. **Domains:**
   - Platform: add the `APP_URL` domain.
   - Content: add `*.FILES_DOMAIN` and `FILES_DOMAIN` itself. Point the content domain's nameservers at Vercel, so Vercel issues and renews the wildcard certificate. Delegating `_acme-challenge` to Vercel also works.
5. **Sign-in.** Create a GitHub or Google OAuth app with callback URL `APP_URL/api/auth/callback/<provider>`.
6. **Environment variables.** Fill them in as listed in section 3.
7. **Migrations.** Run `drizzle-kit migrate` in the build command, so the schema is in place at build time.
8. **`vercel.json`:**

   ```json
   {
     "functions": { "src/index.ts": { "maxDuration": 300 } },
     "crons": [{ "path": "/api/cron/hourly", "schedule": "17 * * * *" }]
   }
   ```

   - Use `crons` for now. Vercel's newer Schedules feature is still in beta. When you switch, do not keep both, or the job runs twice.
   - Keep the default function memory of 2 GB. Only the Vercel project settings can change it, not `vercel.json`.
9. **WAF.** Add rate-limit rules with the numbers in section 11. The Pro plan allows 40 custom rules.

A Deploy button sets up the project with prompts for the environment variables and the Neon integration. R2 and domains are configured by hand.

### 12.2 Docker

- **Image:** `node:22-alpine`. The entry point is `apps/server/dist/node.js`. One process serves both domains and the static files.
- **`compose.yaml` has two profiles:**
  - `local`: the app and Postgres, with files on a local volume.
  - `s3`: the app connects to an external Postgres and S3-compatible storage (R2, S3, RustFS, Garage…).
- **Reverse proxy.** A Caddy example is included. The wildcard certificate needs the DNS challenge, which needs a Caddy build with a DNS plugin such as `caddy-dns/cloudflare`. Do not issue one certificate per subdomain. Let's Encrypt has weekly issuance limits, and every artifact ID would appear in Certificate Transparency logs.
- **Rate limits.** In-memory counters in the app only work for a single instance. With more than one instance, rate-limit at the reverse proxy.
- **Deployments without a wildcard domain** are not supported in phase 1. The docs say so. A later "single-domain mode" could serve artifacts under paths on one domain, with a strict sandbox.

### 12.3 Local development

- `APP_URL=http://localhost:8787`, `FILES_DOMAIN=localhost:8787`. Chrome and Firefox resolve `*.localhost` to the local machine, so no DNS setup is needed.
- `STORAGE=local`. Start Postgres with Compose.
- Sign-in uses a local fake OIDC server. Tests use it too.
- Browsers treat `localhost` and `<id>.localhost` as the same site, unlike production. So security-related browser tests do not run in this setup (section 13).

## 13. Testing

| Layer | What | How |
|---|---|---|
| Unit | Every rule in `core`: manifest, path resolution, hostname parsing, content token, secret scan, MIME, routing detection, injection point | Plain unit tests |
| Integration | Every repository function in the data layer, including concurrent update conflicts, repeated upload completion, and one-time bootstrap tokens | Against a real Postgres (a container in CI). An in-memory fake misses real database behaviour such as transactions, constraints and conditional updates. |
| End-to-end | The full flow with the real CLI: sign-in, publish, update, unchanged, conflict, rollback, delete and restore, purge, sharing, allowlist, viewer role, tokens, secret rejection, quota | The server runs with local disk; the storage contract and a publish-and-serve test also run against Cloudflare R2 and against RustFS (MinIO no longer publishes binaries or images); OIDC against a mock provider |
| Browser: isolation | Malicious-artifact suite: read a sibling private artifact with fetch, iframe, `<script>` and `<img>`; set a cookie with the same name; navigate the viewer page's top window; register a service worker; send write requests to the platform. Every attempt must fail. | Playwright on Chromium, Firefox and WebKit (a CI job per engine). An HTTPS server on two test domains, `artifact-center.test` and `*.artifact-center-content.test`, with a self-signed certificate; a small proxy in the test process sends the browser's connections for those names to the server. Browsers refuse service workers on an untrusted certificate, so the service-worker case runs on Chromium launched with `--ignore-certificate-errors`; the gateway test covers the refusal itself. |
| Browser: capabilities | One sample artifact per capability: localStorage, IndexedDB, module Worker, canvas export, `<a download>`, an embedded third-party page, root-relative assets, spa routing. Each must work embedded in the viewer page and opened directly. | Same |
| Browser: private access | Both flows (viewer page iframe and direct open); handling of expired cookies; immediate loss of access after access narrows | Same |
| Manual | Real Safari 26.2 or later; Safari 18.x through the fallback; a deployed Vercel instance with a real wildcard domain | Before each release |
| Review | At the end of each milestone, an independent agent reviews the code with no other context | — |

## 14. Technical risks to verify first

Verify these with small prototypes before building on them. Each open item has a fallback in case it fails.

| ID | What to verify | Status | If it fails |
|---|---|---|---|
| S1 | Deploy to Vercel and test the partitioned-cookie flow on a real wildcard domain in Chrome, Firefox and Safari 26.2 or later, both in the viewer page iframe and opened directly. Then check how Safari 18.x behaves. | Verified 2026-12-09 (see results) | For any browser that fails, build a fallback that carries the credential in the hostname, and add that work to phase 1. |
| S2 | R2 presigned PUT with a signed `x-amz-checksum-sha256`: is a wrong body rejected; does `HeadObject` return the checksum | Verified on Cloudflare R2, 2026-12-09 | — |
| S3 | R2 presigned GET with `response-content-type` and `response-content-disposition`; R2 CORS with a wildcard origin such as `https://*.example-content.com` | Verified on Cloudflare R2, 2026-12-09 | — |
| S4 | Vercel: how `public/_artc/` behaves on the wildcard domain; the `Host` header; streaming an R2 object from the function with Range support; how long a subresource takes with a cold start plus one Neon query | Verified 2026-12-09 (see results) | If it is too slow, enlarge the in-memory cache, and consider moving the gateway to a Cloudflare Worker later. |
| S5 | Better Auth: complete the device flow with plain fetch; a session cookie named with `__Host-`; merging sign-ins with the same email from different methods; computing the role in `session.create.before` | Verified 2026-12-09 (see results) | If `__Host-` fails, keep `__Secure-` (section 5.3). If anything else fails, the sign-in design changes, so do this item first. |

**S1 results.** On the reference deployment (`staging.artifact-center.space` and `*.staging.artifact-center-content.space`, then production), the partitioned content cookie works embedded in the viewer page and opened directly in Chromium, Firefox and WebKit through Playwright, and in Safari 26.6.2 on macOS. WebKit on Linux refuses partitioned cookies in frames of another site; there the viewer page offers the artifact in a new tab, where it opens (the browser suite checks that path with Firefox set to block third-party cookies). Firefox and Safari also refuse downloads from such frames, so the entry script hands downloads to the viewer page (section 7.6). Safari 18.6 (macOS 15.6) refuses the partitioned cookie inside the viewer page, as expected: the viewer page offers the artifact in a new tab, where the private artifact opens with its hash route, and opening it directly works.

**S4 results.** Measured on staging (function in `sin1`, Neon in Singapore, Cloudflare R2), with `Server-Timing` (`app`, `db`, `storage`) on every response:

- `public/_artc/` is served by the CDN on every host, including the wildcard content domain, and the function sees the original `Host`.
- Platform API requests take 1 to 5 ms in the function.
- An artifact file took 60 to 90 ms, nearly all of it the R2 read. With the in-memory cache of small files (`BLOB_CACHE_MB`, 64 MiB per instance, files up to 1 MiB; blobs never change, so it needs no invalidation) a warm request takes about 4 ms, of which one Neon query is about 2 ms.
- The first request to a new instance took 0.9 s for an asset (0.76 s connecting to R2, 30 ms connecting to Neon) and up to 2.8 s for a page; later requests on that instance are warm. Fluid compute keeps instances alive between requests.
- What a visitor sees is dominated by the network path to the region. From one network in China the Vercel edge was `pdx1` (US West), adding a trans-Pacific hop to `sin1`; from another it was `sin1`. Put the function in the database's region and pick the region for the people who use the instance.

The fallback is not needed: the gateway stays in the function.

**S5 results.**

- The CLI completes the device flow with plain `fetch`.
- The session cookie is `__Secure-ac.session_token` on https. Better Auth's cookie prefix setting does not produce a `__Host-` name, so section 5.3's fallback applies; the cookie is host-only and `SameSite=Lax`.
- Someone who signed in with an email link and later signs in with OpenID Connect for the same verified address gets the same account (`apps/server/src/oidc.test.ts`).
- The role is computed in `session.create.before`, so allowlist and administrator changes apply at the next sign-in, and removing an allowlist rule applies to existing sessions (`apps/server/src/review.test.ts`).

**S2 results.** The presigned PUT was signed with `x-amz-checksum-sha256`, kept as a signed header through `unhoistableHeaders`.

- A tampered body is rejected with `400 BadDigest`.
- A request without the `x-amz-checksum-sha256` header is rejected with `403 SignatureDoesNotMatch`.
- `HeadObject` with `ChecksumMode: ENABLED` returns `ChecksumSHA256`.
- Consequence for section 6.4: the complete step checks size and `ChecksumSHA256` with `HeadObject` and does not read objects back to hash them.

**S3 results.**

- A presigned GET honours `response-content-type` and `response-content-disposition`, including a UTF-8 file name.
- A presigned GET honours `Range`.
- A CORS rule with origin `https://*.example-content.com` matches subdomains and rejects other origins.
- Consequence for section 7.5: PDFs and other large files redirect to R2 as designed, and site scripts can `fetch` them.

## 15. Milestones

| Milestone | Content | Depends on |
|---|---|---|
| M0 Technical checks | Section 14: S1 to S5 (all verified) | — |
| M1 Skeleton | Monorepo, TypeScript, lint, CI (GitHub Actions: unit and integration tests), license, README draft; the `core` package | — |
| M2 Data and storage | Drizzle schema and migrations, repository functions, S3 and local BlobStore implementations, and their integration tests | M1 |
| M3 Sign-in | Better Auth configuration, allowlist and roles, device code endpoints, API keys, `/device` and `/login` pages | M2, S5 |
| M4 Publishing | Upload, complete and management endpoints; CLI; end-to-end tests | M3, S2 |
| M5 Gateway | Host routing, path resolution, private access, response headers, R2 redirects, entry script; browser tests | M4, S1, S3, S4 |
| M6 Web app | My artifacts, details, viewer page and rich preview, settings, admin | M5 |
| M7 Skill distribution | SKILL.md, install script, `.well-known`, tar.gz | M4 |
| M8 Deployment | `vercel.json`, Deploy button, Dockerfile, Compose, Caddy example, deployment docs | M5 |
| M9 Release | Independent review, fixes, reference deployment live, v0.1.0 | All |

M7 depends only on M4, so it can run in parallel with M5 and M6. The list and details pages of M6 can start after M4. The viewer page waits for M5.

## 16. Open questions

1. **Version links for `link` artifacts.** Should a `link` artifact also open its version hosts? This design says no (section 5.6).
2. **Session lifetime.** Web and CLI sessions last 30 days and renew on use. Is that the right length?
