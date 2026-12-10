# Configuration

Artifact Center reads its configuration from environment variables once at startup. If anything required is missing or invalid, it refuses to start and lists every problem.

## Required

| Variable | Description |
| --- | --- |
| `APP_URL` | Origin of the web app and API, e.g. `https://hub.example.com`. No path. Must use https (http only for `localhost`). |
| `FILES_DOMAIN` | The content domain, e.g. `example-content.com`. Each artifact is served from `<id>.FILES_DOMAIN`. It must be a **separate registrable domain**, not the platform domain or a subdomain of it. See [Why two domains](#why-two-domains). |
| `DATABASE_URL` | Postgres connection string (Postgres 15 or later). On serverless platforms, use a pooled connection (for Neon, the `-pooler` host). |
| `AUTH_SECRET` | Random secret (32+ characters) for sessions. It also encrypts the keys of [buckets of one's own](own-buckets.md): changing it signs everyone out and makes those buckets unreadable until they are registered again. |
| `CONTENT_TOKEN_SECRET` | A different random secret (32+ characters) that signs access to private artifacts. |
| `STORAGE` | `s3` or `local`. |
| `ADMIN_EMAILS` | Comma-separated administrator emails. They can manage the sign-up allowlist, people, and take artifacts down. |

Generate secrets with `openssl rand -base64 48`.

## Storage

| Variable | Description |
| --- | --- |
| `S3_ENDPOINT` | S3 API endpoint. Cloudflare R2: `https://<account id>.r2.cloudflarestorage.com`. Leave empty for AWS S3. |
| `S3_REGION` | `auto` for R2; your bucket's region for AWS. |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Bucket and credentials. Give the key read and write access to this bucket only. |
| `S3_FORCE_PATH_STYLE` | `true` for self-hosted stores that serve buckets by path (RustFS, Garage, Ceph and most others). R2 and AWS S3 work either way. |
| `STORAGE_DIR` | Directory for `STORAGE=local`. |

The bucket must be private. Clients upload directly to it with presigned URLs that carry a signed SHA-256 checksum, and large media files are downloaded from it with short-lived presigned URLs. For the latter, allow `GET` and `HEAD` from `https://*.FILES_DOMAIN` in the bucket's CORS rules so that pages can `fetch` them.

## Sign-in

Configure at least one method.

| Variable | Description |
| --- | --- |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | A GitHub OAuth app. Callback URL: `APP_URL/api/auth/callback/github`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | A Google OAuth client. Callback URL: `APP_URL/api/auth/callback/google`. |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_NAME` | Any OpenID Connect provider (Okta, Keycloak, Authentik, Entra ID…). Callback URL: `APP_URL/api/auth/callback/oidc`. `OIDC_NAME` is the button label. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Email sign-in links through [Resend](https://resend.com). `EMAIL_FROM` is like `Artifact Center <noreply@mail.example.com>`. |

Only verified email addresses can sign in.

With Google, the OAuth consent screen starts in testing, where only the test users you list can sign in. To open it to everyone, publish the app on the Audience page of the Google Auth Platform; Google asks for a home page (`APP_URL`) and a privacy policy (`APP_URL/privacy`, see [Privacy policy](#privacy-policy)) on an authorized domain. Since Artifact Center asks only for the basic profile (the `openid`, `email` and `profile` scopes), publishing needs no review by Google.

## Privacy policy

`APP_URL/privacy` is a privacy policy generated from this configuration and the instance settings: the sign-in methods, the providers it can tell (hosting on Vercel, a Neon database, Cloudflare R2 or Amazon S3 storage, Resend), and how long data is kept. The sign-in page and the account menu link to it. Read it before you open the instance to others, and replace it with your own if it does not describe how you run the instance.

| Variable | Description |
| --- | --- |
| `PRIVACY_CONTACT` | Where people send privacy questions and requests: an email address or an http(s) URL. Without it, the policy asks people to contact the administrators. |
| `PRIVACY_POLICY_URL` | Your own privacy policy. `APP_URL/privacy` redirects there instead of showing the built-in one. |

## Who can use the instance

| Variable | Description |
| --- | --- |
| `SIGNUP_ALLOWED_DOMAINS` | Comma-separated domains whose people can sign in and publish, e.g. `example.com`. |
| `SIGNUP_ALLOWED_EMAILS` | Comma-separated individual emails. |

Administrators can add more in the web app. People who are not allowlisted can still sign in when someone shared an artifact with their email address, but they can only view what was shared with them.

## Limits and operations

| Variable | Default | Description |
| --- | --- | --- |
| `MAX_FILE_MB` | 200 | Largest single file. |
| `MAX_ARTIFACT_MB` | 200 | Largest artifact in total. |
| `MAX_FILES` | 2000 | Most files in one artifact. |
| `USER_STORAGE_LIMIT_MB` | 2048 | Storage per person (their personal artifacts), until an administrator sets a default in the web app. |
| `TEAM_STORAGE_LIMIT_MB` | 10240 | Storage per team (the team's artifacts), until an administrator sets a default in the web app. Administrators can also set a limit for one person or one team. |
| `CRON_SECRET` | — | Required on Vercel: the hourly cleanup endpoint checks it. |
| `PORT`, `HOST` | 8787, 0.0.0.0 | Docker and Node.js only. |
| `MIGRATE_ON_START` | true | Docker and Node.js only: apply database migrations at startup. |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | false | `true` lets notification webhooks post to http URLs and private addresses, for instances that notify internal services. Leave it off when people you do not trust can set webhooks. |
| `CUSTOM_DOMAINS`, `CUSTOM_DOMAIN_TARGET` | off | Custom domains for public artifacts. See [Custom domains](custom-domains.md), which also covers `VERCEL_DOMAINS_TOKEN`, `VERCEL_PROJECT_ID` and `VERCEL_TEAM_ID`. |
| `ACCESS_LOG_DAYS` | 90 | Days the access log keeps who opened which artifact (shown to the people who manage it). No addresses are stored; anonymous visitors are counted with a hash that changes daily. |
| `BLOB_CACHE_MB` | 64 | Memory per server instance for small files (up to 1 MiB each) served to visitors. Files never change once stored, so the cache needs no invalidation. `0` turns it off. |
| `DATABASE_URL_UNPOOLED` | — | A direct (unpooled) connection for migrations, when `DATABASE_URL` goes through a pooler. The Neon integration on Vercel sets it. |

## Why two domains

Artifacts are arbitrary HTML and JavaScript written by your users' agents. Each one is served from its own origin (`<id>.FILES_DOMAIN`), so pages cannot read each other or your sessions, and they keep working storage, workers and downloads. If the content domain were a subdomain of the platform's domain, artifacts would be same-site with the platform and could set cookies on it. Use a separate registrable domain, for example `example.com` for the platform and `example-content.com` for content.
