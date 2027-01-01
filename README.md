<img width="100" alt="image" src="https://github.com/user-attachments/assets/68e688b2-7118-47f7-9480-2e3cdacd6d19" />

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
- `codeview stdio` exposes the same tools over stdio for local MCP clients such as OpenCode.
- `codeview server start` can also start Tailscale Funnel for remote access.

```text
AI client -> HTTPS (Tailscale Funnel) -> local Codeview MCP server -> selected project root
```

> Current status: MCP read tools and OAuth protection are implemented. Hosted-client setup has not yet been verified end to end; see `docs/connect-clients.md` and `problems.md`.

## Security & privacy boundaries

- **Root confinement:** project paths are confined to the selected root. Traversal, encoded traversal, absolute/out-of-root access, and symlink escapes are rejected.
- **Deny/ignore rules:** denied names/secret/key/build/temp paths are blocked. Git ignore rules are applied only when the selected root contains a `.git` marker; ignore-check failures fail safely.
- **Read-only + bounded:** no write/edit/shell tools. Reads/searches are capped (size, depth, limits, range, subprocess output).
- **Redaction:** common `password` / `secret` / `token` / `api_key` values are redacted from returned text.
- **Private state outside project:** config and local runtime state live in the OS app-config `codeview/` directory, not in the served project.

See `docs/mcp-tools.md` for tool-level limits and behavior.

## Current features

- **CLI (implemented):** `init`, `doctor`, `status`, `server start|stop`, `serve` (alias), `oauth status|revoke|rotate`, `tip`, `completion`, `uninstall`.
- **MCP tools (implemented):** `ping`, `config`, `tree`, `list_dir`, `find_files`, `read_file`, `read_range`, `search_text`, `search_symbol`, `heading`.
- **Safety (implemented):** path confinement, deny rules, Git-aware ignore handling, UTF-8/binary checks, redaction, bounded outputs.
- **Remote transport (implemented):** local HTTP MCP endpoint; `server start` can manage Tailscale Funnel.
- **Authentication (implemented):** embedded OAuth authorization code + PKCE, owner consent, opaque persistent tokens, protected-resource validation, and router-wide MCP bearer-token checks.
- **OAuth lifecycle (implemented):** `codeview oauth status`, per-client `revoke`, and secret `rotate`. Rotation updates the private credentials file; secrets are never printed.

## Planned

- External hosted-client verification and final connection instructions for Claude web, ChatGPT web, and Gemini.
- Full provider-specific setup walkthroughs.
- Call logs (metadata only) and richer client connect/setup commands.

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
codeview stdio
codeview doctor [--json]
codeview status [--json]
codeview server start [-d|--detach] [-p|--port <port>]
codeview server stop
codeview serve [-d|--detach] [-p|--port <port>]   # alias
codeview oauth status [--json]
codeview oauth list [--json]                    # status alias
codeview oauth revoke <claude|chatgpt|gemini> [--yes] [--json]
codeview oauth rotate <claude|chatgpt|gemini> [--yes] [--json]
codeview tip [--json]
codeview completion [bash|zsh|fish]
codeview uninstall
```

Notes:
- `doctor` reports setup checks; `status` includes local server/Funnel runtime state (`Tunnel Orphaned` when Funnel is on without a server).
- `server start` and `server stop` manage the HTTP server and Tailscale Funnel together; `server stop` also clears an orphaned Codeview Funnel.
- Human-readable output is default; `--json` emits a stable `{schema, command, status, data}` envelope.
- Do not pass secrets as CLI args. Initial OAuth credentials are stored in a private file under the OS app-config directory.

### Local clients and folder changes

Run `codeview init <project-path>` first. For OpenCode 2, run these commands from the project where you want to use Codeview. The first adds an entry to the project's `opencode.json`.

```sh
opencode mcp add codeview -- codeview stdio
opencode mcp list
```

A stdio process keeps its startup folder. Restart the local client after changing folders. Stdio needs no OAuth, HTTP listener or Funnel.

The HTTP server checks the configured folder on each request. Existing grants follow folder changes. Revoke access with `codeview oauth revoke <client>` before switching if a client should lose access. Missing or invalid configuration pauses tool access until corrected.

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
- OAuth state in a private `auth.sqlite` database; bootstrap credentials in an owner-only `oauth-credentials.json`
- Read tools use filesystem + `git check-ignore` (when repo) + `rg` + `ctags`
- `better-sqlite3` and Argon2id back persistent OAuth state and owner password verification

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
- OAuth protects `/mcp`; discovery and authorization endpoints must be reachable through the configured HTTPS ingress.
- `search_symbol`/source `heading` currently support TS/TSX/Python and require `ctags`; `search_text` requires `rg`.
- No dynamic client registration, client connect command, or call-log command yet.

## Logos

<img width="1254" height="1254" alt="logo-codeview" src="https://github.com/user-attachments/assets/8f593b2f-25c3-4ebf-aeac-8bedd1f79c6c" />
