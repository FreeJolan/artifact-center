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

1. Fork or import this repository into a new Vercel project. `vercel.json` sets the install and build commands; the build uses the [Build Output API](https://vercel.com/docs/build-output-api) and runs database migrations.
2. Add the domains: `hub.example.com`, `example-content.com` and `*.example-content.com`.
3. Set the environment variables from [Configuration](configuration.md), including `CRON_SECRET`. The hourly cleanup cron is registered automatically.
4. Deploy.

## 5. Check it

- `https://hub.example.com/healthz` answers with the version.
- Sign in, then run the install command shown on the home page and ask your agent to publish a page.

## Deploying from GitHub Actions

This repository deploys its own staging and production instances with `.github/workflows/deploy-staging.yml` and `release.yml`: `pnpm build:vercel` with `MIGRATE=1`, then `vercel deploy --prebuilt --prod`. They need the `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `DATABASE_URL` and `DATABASE_URL_UNPOOLED` secrets in a GitHub environment.

## Costs

On a Pro plan, a small team's instance usually stays within the included usage. Large single files (PDF, ZIP, video) are downloaded straight from storage through presigned URLs rather than through Vercel, and HTML pages and their assets go through the function. Cloudflare R2 has no egress fees.
