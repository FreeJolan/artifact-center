# Deploy with Docker

The Docker image runs the whole service in one process on port 8787: the web app, the API and the content gateway. It applies database migrations at startup.

## 1. Domains and TLS

You need two registrable domains (see [Why two domains](configuration.md#why-two-domains)), for example `hub.example.com` for the platform and `example-content.com` for content. Point `hub.example.com`, `example-content.com` and `*.example-content.com` at your server.

The content domain needs a **wildcard certificate**, which requires the DNS challenge. Do not issue one certificate per artifact: certificate authorities rate-limit that, and every artifact ID would be published in Certificate Transparency logs.

With [Caddy](https://caddyserver.com) and a DNS provider plugin (for example `caddy-dns/cloudflare`):

```caddyfile
hub.example.com {
	reverse_proxy 127.0.0.1:8787
}

example-content.com, *.example-content.com {
	tls {
		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
	}
	reverse_proxy 127.0.0.1:8787
}
```

The proxy must pass the original `Host` header (Caddy does by default) and set `X-Forwarded-For`.

## 2. Configure and start

```bash
curl -fsSLO https://raw.githubusercontent.com/FreeJolan/artifact-center/main/compose.yaml
curl -fsSL https://raw.githubusercontent.com/FreeJolan/artifact-center/main/.env.example -o .env
# edit .env: domains, secrets, a sign-in method, ADMIN_EMAILS
docker compose up -d
```

`compose.yaml` runs Postgres and stores files on a Docker volume. To use S3-compatible storage instead, set `STORAGE=s3` and the `S3_*` variables in `.env` and remove the `STORAGE` lines from `compose.yaml`.

## 3. Check it

- `curl -H 'Host: hub.example.com' http://127.0.0.1:8787/healthz`
- Open `https://hub.example.com`, sign in, and follow the instructions to install the skill.

## Backups

Back up the Postgres database and the files (the `artifacts` volume, or your bucket). Files are stored by content hash and never modified in place, so incremental backups work well.

## Upgrading

```bash
docker compose pull && docker compose up -d
```

Migrations run automatically. Read the release notes before upgrading across a minor version while the project is before 1.0.
