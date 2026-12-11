# Artifact Center

A self-hostable place where AI coding agents publish HTML reports, static sites and files, and get a link to share.

Your agent runs one command; the link stays the same when it publishes an update. Artifacts are private until you share them with specific people or open them to anyone with the link. Each artifact is served from its own origin on a separate content domain, so pages cannot read each other or your session, and they keep working storage, workers and downloads.

> **Status:** early (0.x). Releases may include breaking changes until 1.0; read the [changelog](CHANGELOG.md) before upgrading.

## Features

- **Publish from any agent.** An [Agent Skill](https://agentskills.io) with a zero-dependency CLI works with Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot and others. Your instance serves the skill already configured for itself. Clients that prefer tools can use its [MCP server](docs/mcp.md).
- **Versions.** Every update adds a version behind the same link; unchanged content is detected; old versions can be made the latest again.
- **Private by default.** Share with people by email (they sign in to view), send a temporary link that expires, or let anyone with the link open the latest version.
- **Teams.** Publish into a team space: members manage its artifacts, viewers read them, and removing someone cuts their access at once.
- **A viewer made for reading.** Contents built from a page's headings with links to each section, the description and tags behind the title, likes, a notice when a newer version is out, fullscreen, and bars that hide so the artifact gets the whole window.
- **Comments.** Select text in a page to comment on it, with formatting as you type and pasted images. Threads follow the text into later versions, and agents read and answer them from the CLI, screenshots included.
- **Notifications.** An inbox for shares, comments, answers and team invitations, with optional email and webhooks for Slack, Feishu or any JSON receiver.
- **Find and tidy up.** Descriptions and search; colored tags to filter by (several at once), group the list by, and add, rename or merge across many artifacts at once; compact, comfortable and grid views; access logs that show who opened an artifact; cleanup rules for old versions, unused artifacts and the trash; storage limits per person and per team; statistics for administrators.
- **Previews.** Sites and pages run in the viewer; Markdown, code, JSON, CSV, text, PDF, images, audio, video and ZIP listings are shown in the browser.
- **Safe by design.** A separate origin per artifact, one-time tokens for private access, credential scanning on upload, and an allowlist for who can sign in.
- **A guide on every instance.** `/help` explains installing the skill, publishing, sharing, comments, teams and cleanup in English and Chinese, with the instance's own address, sign-in methods and limits.
- **Make it yours.** Color themes for the web app, versions of an artifact in other languages at the same link, custom domains for public artifacts, and [buckets of a team's own](docs/own-buckets.md).
- **Runs anywhere.** Vercel with Postgres and S3-compatible storage, or one Docker container.

## Get started

- [Deploy on Vercel](docs/deploy-vercel.md), or start from the button below and follow the guide for domains and sign-in:

  [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFreeJolan%2Fartifact-center&project-name=artifact-center&repository-name=artifact-center&env=APP_URL,FILES_DOMAIN,DATABASE_URL,AUTH_SECRET,CONTENT_TOKEN_SECRET,ADMIN_EMAILS,STORAGE,S3_ENDPOINT,S3_REGION,S3_BUCKET,S3_ACCESS_KEY_ID,S3_SECRET_ACCESS_KEY,CRON_SECRET&envDescription=Domains,+Postgres,+secrets,+administrators+and+S3-compatible+storage.+Add+a+sign-in+method+%28GitHub,+Google,+OIDC+or+email%29+before+you+use+the+instance.&envLink=https%3A%2F%2Fgithub.com%2FFreeJolan%2Fartifact-center%2Fblob%2Fmain%2Fdocs%2Fconfiguration.md)

- [Deploy with Docker](docs/deploy-docker.md) (image: `ghcr.io/freejolan/artifact-center`)
- [Configuration](docs/configuration.md)

Then open your instance, sign in, and run the install command it shows:

```bash
curl -fsSL https://<your instance>/skill/install.sh | sh
```

Ask your agent: “Make a Hello World HTML page and publish it to Artifact Center.”

## Develop

Requirements: Node.js 22.12+ and pnpm (`corepack enable pnpm`).

```bash
pnpm install
pnpm dev     # http://localhost:8787 with an embedded Postgres; sign-in links are printed in the terminal
pnpm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [design](docs/design/phase-1.md).

## License

[Apache-2.0](LICENSE)
