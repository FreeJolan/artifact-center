# Deploy on Vercel

The reference deployment runs as one Vercel project: one Node.js function serves both the web app and the content gateway, and the CDN serves the web app's static files. You also need Postgres (for example [Neon](https://neon.com)) and S3-compatible storage (for example [Cloudflare R2](https://developers.cloudflare.com/r2/)).

## 1. Domains

You need two registrable domains (see [Why two domains](configuration.md#why-two-domains)):

- the platform, for example `hub.example.com`;
- the content domain, for example `example-content.com`, used as `*.example-content.com`.

Wildcard certificates on Vercel need Vercel to answer the DNS challenge: either use Vercel's nameservers for the content domain, or delegate `_acme-challenge` as described in [Vercel's guide](https://vercel.com/docs/domains/working-with-domains/add-a-domain#using-wildcard-domain).

## 2. Database and storage

1. Create a Postgres database. On Vercel, the Neon integration in the Marketplace sets `DATABASE_URL` for you. Put the function in the same region as the database.
2. Create a private R2 bucket and an API token with **Object Read & Write** on that bucket only. In the bucket's CORS settings, allow `GET` and `HEAD` from `https://*.example-content.com`.

## 3. Sign-in

Create at least one of: a GitHub OAuth app, a Google OAuth client, an OIDC client, or a Resend API key with a verified sending domain. Callback URLs are listed in [Configuration](configuration.md#sign-in).

## 4. Project

1. Create the project: use the button, or fork or import this repository into a new Vercel project.

   [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFreeJolan%2Fartifact-center&project-name=artifact-center&repository-name=artifact-center&env=APP_URL,FILES_DOMAIN,DATABASE_URL,AUTH_SECRET,CONTENT_TOKEN_SECRET,ADMIN_EMAILS,STORAGE,S3_ENDPOINT,S3_REGION,S3_BUCKET,S3_ACCESS_KEY_ID,S3_SECRET_ACCESS_KEY,CRON_SECRET&envDescription=Domains,+Postgres,+secrets,+administrators+and+S3-compatible+storage.+Add+a+sign-in+method+%28GitHub,+Google,+OIDC+or+email%29+before+you+use+the+instance.&envLink=https%3A%2F%2Fgithub.com%2FFreeJolan%2Fartifact-center%2Fblob%2Fmain%2Fdocs%2Fconfiguration.md)

   `vercel.json` sets the install and build commands. Vercel installs with the pnpm version in `package.json`, and the build uses the [Build Output API](https://vercel.com/docs/build-output-api) and runs database migrations, so `DATABASE_URL` (or `DATABASE_URL_UNPOOLED`) must be available at build time.
2. In **Settings → Functions**, set the function region to your database's region. Most of a request's time is the path from the visitor to that region and the database queries from it; keeping the function next to the database saves a round trip per query.
3. Add the domains: `hub.example.com`, `example-content.com` and `*.example-content.com`.
4. Set the environment variables from [Configuration](configuration.md), including `CRON_SECRET` and at least one sign-in method. The hourly cleanup cron is registered automatically.
5. Deploy again so the function starts with the full configuration. Until the configuration is complete, the function fails to start and its logs list every missing or invalid setting.

## 5. Check it

- `https://hub.example.com/healthz` answers with the version.
- Sign in, then run the install command shown on the home page and ask your agent to publish a page.

## Deploying from GitHub Actions

This repository deploys its own staging and production instances with `.github/workflows/deploy-staging.yml` and `release.yml`: `pnpm build:vercel` with `MIGRATE=1`, then `vercel deploy --prebuilt --prod`. They need the `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `DATABASE_URL` and `DATABASE_URL_UNPOOLED` secrets in a GitHub environment.

## Costs

On a Pro plan, a small team's instance usually stays within the included usage. Large single files (PDF, ZIP, video) are downloaded straight from storage through presigned URLs rather than through Vercel, and HTML pages and their assets go through the function. Cloudflare R2 has no egress fees.
