# Contributing to Artifact Center

Thanks for helping. This document covers how to set up the project, how changes get in, and what we expect from a pull request.

## Development setup

Requirements: Node.js 22.12 or later, and pnpm (the version is pinned in `package.json`; `corepack enable pnpm` installs it).

```bash
pnpm install
pnpm lint        # Biome: formatting and lint rules
pnpm typecheck   # TypeScript in every package
pnpm test        # Vitest
```

The browser tests drive Chromium, Firefox and WebKit through Playwright, against an HTTPS server on two test domains (`artifact-center.test` and `*.artifact-center-content.test`, with a self-signed certificate made by `openssl`). They need the web app's bundled libraries and the browsers:

```bash
pnpm --filter @artifact-center/server build
pnpm exec playwright install chromium firefox webkit
pnpm test:browser                    # Chromium
BROWSER=firefox pnpm test:browser    # or webkit
```

`pnpm lint:fix` applies safe formatting and lint fixes.

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/server` | The Hono application: platform API, web app, and the content gateway |
| `packages/core` | Framework-free rules shared by the server and the CLI |
| `packages/*` | Database, storage, web app, and CLI packages |
| `skills/` | The agent skill that ships with every instance |
| `docs/` | Design documents and guides |

## Making a change

1. Open an issue first for anything larger than a small fix, so we can agree on the approach.
2. Create a branch from `main`. Keep each pull request focused on one change.
3. Add or update tests. Security-relevant code (authentication, the content gateway, upload validation) needs tests for the failure cases, not only the happy path.
4. Run `pnpm lint && pnpm typecheck && pnpm test` before pushing.
5. Open a pull request using the template.

### Pull request titles

Pull requests are squash-merged, and the title becomes the commit message on `main`. Titles must follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add share links
fix(gateway): reject non-navigation requests from other origins
docs: explain wildcard certificates
```

Allowed types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`. A `!` after the type (`feat!:`) marks a breaking change. Releases and the changelog are generated from these titles.

## User-facing text

The product supports English and Chinese, and English is the default. Every user-facing string (web UI, error messages) needs both languages. Repository content (code, comments, docs, commit messages) is in English.

## Reporting security issues

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
