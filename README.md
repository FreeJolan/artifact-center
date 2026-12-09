# Artifact Center

A self-hostable place where AI coding agents publish HTML reports, static sites, and files, and get a shareable link back.

> **Status:** under active development. Nothing is released yet.

## What it does

- **One command to publish.** An agent skill with a zero-dependency CLI uploads a directory or a single file and returns a link. Updates keep the same link and add a version.
- **Private by default.** Share an artifact with specific people by email, or turn on a link that anyone can open.
- **Isolated by design.** Every artifact is served from its own origin on a separate content domain, so a page cannot read other artifacts or your session, and it keeps working storage, workers, and downloads.
- **Easy to run.** Deploy to Vercel with Postgres and S3-compatible storage (Cloudflare R2, AWS S3, MinIO), or run the Docker image on your own server.

## License

[Apache-2.0](LICENSE)
