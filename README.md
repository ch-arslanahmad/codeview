# Codeview
[![M8ven Score](https://m8ven.ai/badge/mcp/ch-arslanahmad/codeview)](https://m8ven.ai/mcp/ch-arslanahmad/codeview?s=readme)

A local MCP server that gives AI clients bounded, read-only access to one selected project directory.



## The problem

Cloud AI clients running outside a developer's machine cannot see a local repository. Sharing files manually is slow and incomplete. Local coding agents can help, but sometimes you want a cloud AI client to inspect a project through a controlled interface.

## The goal

Let supported MCP clients explore one selected folder with small, bounded, read-only responses. No arbitrary command execution, no file writes, and no whole-repo dump by default.

## How access works

- Run Codeview locally against one selected project root.
- The MCP server exposes read-only tools over HTTP (`/mcp`).
- `codeview server start` can also start Tailscale Funnel for remote access.

```text
AI client -> HTTPS (Tailscale Funnel) -> local Codeview MCP server -> selected project root
```

> Current status: MCP read tools are implemented; OAuth/client registration/router-wide auth are not implemented yet. Treat Funnel exposure as trusted-only until auth lands.

## Security & privacy boundaries

- **Root confinement:** project paths are confined to the selected root. Traversal, encoded traversal, absolute/out-of-root access, and symlink escapes are rejected.
- **Deny/ignore rules:** denied names/secret/key/build/temp paths are blocked. Git ignore rules are applied only when the selected root contains a `.git` marker; ignore-check failures fail safely.
- **Read-only + bounded:** no write/edit/shell tools. Reads/searches are capped (size, depth, limits, range, subprocess output).
- **Redaction:** common `password` / `secret` / `token` / `api_key` values are redacted from returned text.
- **Private state outside project:** config and local runtime state live in the OS app-config `codeview/` directory, not in the served project.

See `docs/mcp-tools.md` for tool-level limits and behavior.

## Current features

- **CLI (implemented):** `init`, `doctor`, `status`, `server start|stop`, `serve` (alias), `tip`, `completion`, `uninstall`.
- **MCP tools (implemented):** `ping`, `config`, `tree`, `list_dir`, `find_files`, `read_file`, `read_range`, `search_text`, `search_symbol`, `heading`.
- **Safety (implemented):** path confinement, deny rules, Git-aware ignore handling, UTF-8/binary checks, redaction, bounded outputs.
- **Remote transport (implemented):** local HTTP MCP endpoint; `server start` can manage Tailscale Funnel.

## Planned

- OAuth 2.1 authorization code + PKCE for pre-registered clients, owner consent, revocation, router-wide auth.
- Client/log commands: `client list|register|connect`, `revoke`, `log --limit <count>`.
- Call logs (metadata only) and stronger lifecycle hardening.
- Full Claude web / ChatGPT web / Gemini web connection docs.

## Quick start

```sh
npm install
npm run build
./codeview init <project-path>
./codeview doctor
./codeview server start --detach
./codeview status
```

Default local endpoint: `http://127.0.0.1:17860/mcp`

For setup details see `docs/setup.md`. For tool schemas/examples see `docs/mcp-tools.md`. For client connection status see `docs/connect-clients.md`.

## CLI

Implemented commands:

```sh
codeview init [project-path] [--no-install]
codeview doctor [--json]
codeview status [--json]
codeview server start [-d|--detach] [-p|--port <port>]
codeview server stop
codeview serve [-d|--detach] [-p|--port <port>]   # alias
codeview tip [--json]
codeview completion [bash|zsh|fish]
codeview uninstall
```

Notes:
- `doctor` reports setup checks; `status` includes local server/Funnel runtime state.
- Human-readable output is default; `--json` emits a stable `{schema, command, status, data}` envelope.
- Do not pass secrets as CLI args. (Future auth flows will use `CODEVIEW_OWNER_PASSWORD` or stdin.)

## MCP tools (summary)

| Tool | Purpose | Default/limit highlights |
|---|---|---|
| `ping` | health check | returns `pong` |
| `config` | safe project config | project name + port |
| `tree` | directory tree | depth 1, limit 100 |
| `list_dir` | directory listing | depth 1, limit 100 |
| `find_files` | glob file search | limit 100 |
| `read_file` | read UTF-8 text file | max 512 KB |
| `read_range` | numbered line range | max 200 lines |
| `search_text` | ripgrep text search | context 0 (max 5), limit 50 |
| `search_symbol` | ctags symbol lookup | limit 100; TS/TSX/Python |
| `heading` | markdown/source headings | limit 100; TS/TSX/Python |

Full inputs/outputs/examples: `docs/mcp-tools.md`.

## Architecture

- TypeScript + Node.js 20+ (`node:http`, MCP SDK, zod)
- Local JSON config in OS app-config dir (`codeview/config.json`)
- Read tools use filesystem + `git check-ignore` (when repo) + `rg` + `ctags`
- Planned: SQLite for client/token/call-log metadata

## Development

```sh
npm run format
npm run lint
npm run typecheck
npm run test
npm run build
```

Git hooks live in `scripts/hooks/` (`commit-msg`, `pre-commit`, `pre-push`). Enable once per clone:

```sh
git config core.hooksPath scripts/hooks
```

## Known limits

- Single selected project root; read-only.
- No auth yet (do not expose publicly without trusted controls).
- `search_symbol`/source `heading` currently support TS/TSX/Python and require `ctags`; `search_text` requires `rg`.
- No `client`/`revoke`/`log` commands yet.
