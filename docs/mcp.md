# Using Artifact Center over MCP

Artifact Center has a built-in [MCP](https://modelcontextprotocol.io) server at `https://<your instance>/mcp`. Agents that speak MCP can publish, update, list, and answer comments without the CLI. The [Agent Skill](../skills/artifact-center/SKILL.md) with its CLI remains the main way to publish, and handles large sites better; MCP is for clients that cannot run commands, or when you prefer tools over a CLI.

## Connect

1. In Artifact Center, open **Settings → Access tokens** and create a token. It acts as you, with the limits of the CLI: it can publish and narrow access, but sharing and public links are changed in the web app.
2. Add the server to your client:

   - **Claude Code**

     ```bash
     claude mcp add --transport http artifact-center https://<your instance>/mcp --header "Authorization: Bearer <token>"
     ```

   - **Other clients** that support remote (Streamable HTTP) servers: use the URL `https://<your instance>/mcp` and the header `Authorization: Bearer <token>`.

The server answers each request with JSON and keeps no sessions (no server-sent events). On Vercel, a request can carry at most 4.5 MB, so publish at most about 3 MB of files at a time over MCP there (files are base64-encoded); use the CLI for more.

## Tools

| Tool | What it does |
| --- | --- |
| `publish` | Publishes files given inline (`path` with `text` or `base64`, up to 20 MiB in all): a site with `index.html`, a single page, or a single file. `update` publishes a new version of an artifact at the same link; `title`, `description`, `tags`, `team`, `lang`, `visibility` (new artifacts) and `share` are optional. |
| `list` | Your artifacts, those shared with you, or a team's; filters by `tags` (all of them), `untagged` and words. |
| `tags` | The tags in use in one of those lists, with how many artifacts have each. |
| `tag` | Adds or removes tags on an artifact without publishing. |
| `info` | Details and version history. |
| `remove`, `restore` | Delete (can be restored), or with `purge` delete permanently. |
| `views` | Who opened it in the last 30 days. |
| `comments`, `reply` | Open comment threads, and answers to them. |
| `whoami` | The token's person and their storage. |

Errors come back as tool results with a code and a message, so the agent can act on them.
