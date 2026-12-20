# Codeview

A local MCP server that gives authenticated AI clients bounded, read-only access to a selected project directory.

> **Platform support:** Codeview is intended to be cross-compatible — it should work on Linux, macOS, and Windows (with & without WSL). WSL is recommended on Windows; Linux is the native/primary target. The CLI stays Node.js/TypeScript and the local launcher is Python, so no bash-only assumptions are made.

## The problem

Cloud AI clients running outside a developer's machine cannot see a local repository. Sharing files, its structure and flow of code and documents manually is slow and gives the agent an incomplete view; Basically then we may use a local agent like Claude Code, Codex and such, however it allows convenience to use any Cloud AI with MCP to do the same.

Codeview provides a controlled way for a connected client to ask for the project context it needs via filesystem folder, but we do not want arbitary code in our system and writing to files without a controlled way, hence why the controlled view is only limited to read-only and 1 project folder..

## The goal

Let supported MCP clients explore the selected folder. Responses are bounded so clients can gather context as needed without receiving the entire repository at once, without bloating the context.

The owner chooses the local project by selecting a local directory and which registered clients can connect. The initial implementation supports Claude web, ChatGPT web, and Gemini web.

## How access works

Codeview runs locally and serves the selected project through MCP over HTTP. Clients authenticate before using the tools; using owner-configured HTTPS.

```text
AI client -> HTTPS URL -> tunnel provider -> Codeview running locally -> selected project directory
```

## Security & Privacy Boundaries

- **Root Confinement:** Project paths are confined to the selected root. Traversal, encoded traversal, absolute/out-of-root access, and symlink escapes are rejected.
- **Ignore & Deny Rules:** Git-ignored or git-excluded files (`.git/info/exclude`), `.git`, dependency/build output, private application state, and denied secret/key files are excluded. Fails safely if Git ignore evaluation is unavailable.
- **Redaction:** Returned source snippets redact `password`, `secret`, `token`, and `api_key` values in common colon/equal and quoted formats while retaining safe placeholders such as `${NAME}`.
- **OAuth + PKCE & Router-Wide Auth:** Uses OAuth authorization code flow with PKCE for pre-registered clients, owner consent, secure token storage, protected-resource validation, revocation, and rate limits. Every MCP route is protected by router-wide auth checks before tool execution.
- **Tailscale HTTPS/Funnel:** Remote access is through owner-configured Tailscale HTTPS/Funnel. Codeview does not expose an unauthenticated listener or silently bind to a public interface.
- **Private State Outside Project Root:** Credentials, SQLite database, JSON config, process metadata, and call logs are stored outside the served project in the OS application configuration directory under `codeview/`.
- **No Secrets in CLI Args/Logs:** Secrets (such as `CODEVIEW_OWNER_PASSWORD` or stdin) are never accepted via command-line arguments and are never logged.

## Features (CLI & MCP)

### Basic Features

- CLI commands for setup, diagnostics, server start/stop/status, client management, revocation, and call-log viewing.
- Authenticated MCP server over HTTP for read-only access to one selected project.
- MCP tools: `ping`, `tree`, `list_dir`, `find_files`, `read_file`, `read_range`, `search_text`, `search_symbol`, and `heading`.
- Conditional Git inspection tools: `git_status`, `git_diff`, and `git_log` when the selected project is a Git repository.

### Intended Features

- Confine every tool to the selected project root; reject traversal, symlink escapes, private state, denied files, and Git-ignored paths.
- Bound directory traversal, search results, file reads, line ranges, and subprocess output, with clear truncation metadata.
- Reject binary and invalid UTF-8 reads, and redact common password, secret, token, and API key values from returned content.
- Authenticate registered clients using OAuth authorization code with PKCE, owner consent, protected-resource checks, token revocation, and rate limits.
- Support owner-configured Tailscale HTTPS/Funnel for remote connections.
- Store JSON configuration, credentials, SQLite data, process state, and logs outside the served project directory.
- Provide foreground and detached server lifecycle management, readiness checks, stale-process detection, and clean shutdown.
- Provide actionable diagnostics for required runtimes, utilities, permissions, ports, and network setup.
- Return a stable JSON envelope from every CLI command and record bounded call metadata without storing source content or credentials.

### CLI Commands

Canonical command surface (README is the current authoritative contract; unbuilt commands are marked planned):

- Implemented now: `init`, `doctor`, `status` (alias of `doctor`), `tip`, `completion`, `uninstall`
- Planned (target): `start`, `stop`, `client list`, `client register`, `client connect <client_id_or_name>`, `revoke <client_id_or_name>`, `log --limit <count>`

`doctor` reports local setup/health checks. `status` currently aliases `doctor`; when server lifecycle is implemented, server/runtime status will be added as a planned follow-up without breaking the current alias contract unless explicitly decided.

### MCP Tools, Defaults, and Limits

A project-scoped MCP HTTP server with nine read-only tools: `ping`, `tree`, `list_dir`, `find_files`, `read_file`, `read_range`, `search_text`, `search_symbol`, and `heading`.

- `ping`: returns `pong` to confirm the MCP server is responsive.

- `tree`: depth `4`, limit `100`
- `list_dir`: depth `1`, limit `100`
- `find_files`: limit `100`
- `read_file`: full text file up to `512 KB`
- `read_range`: max `200` lines per request (supports `start`/`end` or `tail` for the last `N` lines)
- `search_text`: context `0` (max `5`), limit `50`; supports `caseSensitive?`, `regex?`, `wholeWord?`, and `path?`
- `search_symbol`: limit `100` (using Universal Ctags JSON output; initially TypeScript, TSX, and Python)
- `headings`: limit `100` (Markdown ATX headings levels 1–6 and supported source class, method, and function declarations)

**Conditional Git Tools** (registered only when the project root is a Git repository):

- `git_status`: modified, staged, and untracked files (limit `100`)
- `git_diff`: unified diff output, bounded and redacted for secrets
- `git_log`: recent commit history (limit `50`)

**Limits:** traversal depth `12`; result limit `1,000` (clamped `1–1,000`); discovered files `10,000`; readable file size `512 KB`; subprocess output `8 MB`. Binary and invalid UTF-8 reads are rejected.

- `depth`: Maximum directory levels to traverse below the starting path (for example, `depth: 1` lists only immediate children).
- `limit`: Maximum number of result rows returned by a tool call (clamped to `1–1,000`).

> [!note]
> Symbol search means searching a codebase for named programming constructs, such as classes, functions, methods, variables, and interfaces.

> [!important]
> `search_text` exposes structured `ripgrep` parameters (`caseSensitive?`, `regex?`, `wholeWord?`, `path?`) to cover most `rg` search needs safely without allowing direct shell or raw `rg` flag access.

#### Example Tool Requests & Responses

**`ping`** (plain text)

```json
{}
```

```text
pong
```

**`tree`** (plain text)

```json
{ "depth": 3, "limit": 50 }
```

```text
.
├── README.md
└── src
    └── index.ts
```

**`list_dir`** (plain text)

```json
{ "path": "src", "depth": 1, "limit": 100 }
```

```text
index.ts
server.ts
```

**`heading`** (plain text)

```json
{ "path": "README.md", "limit": 50 }
```

```text
# Codeview
## The problem
## The goal
```

**`find_files`** (JSON)

```json
{ "pattern": "**/*.ts", "limit": 100 }
```

```json
{
  "results": [{ "path": "src/index.ts" }, { "path": "src/server.ts" }],
  "truncated": false,
  "total": 2,
  "returned": 2
}
```

**`read_file`** (JSON)

```json
{ "path": "src/index.ts" }
```

```json
{
  "path": "src/index.ts",
  "content": "import { createServer } from './server.js';\n...",
  "truncated": false
}
```

**`read_range`** (JSON)

```json
{ "path": "src/index.ts", "start": 1, "end": 40 }
```

```json
{
  "path": "src/index.ts",
  "results": [
    { "number": 1, "text": "import { createServer } from './server.js';" }
  ],
  "truncated": false,
  "total": 1,
  "returned": 1
}
```

**`search_text`** (JSON)

```json
{ "query": "createServer", "glob": "**/*.ts", "context": 2, "limit": 25 }
```

```json
{
  "results": [
    {
      "path": "src/index.ts",
      "line": 1,
      "snippet": "import { createServer } from './server.js';"
    }
  ],
  "truncated": false,
  "total": 1,
  "returned": 1
}
```

**`search_symbol`** (JSON)

```json
{
  "name": "handleRequest",
  "kind": "function",
  "language": "typescript",
  "limit": 50
}
```

```json
{
  "results": [
    {
      "path": "src/server.ts",
      "name": "handleRequest",
      "kind": "function",
      "language": "TypeScript",
      "line": 12,
      "parent": null
    }
  ],
  "truncated": false,
  "total": 1,
  "returned": 1
}
```

## UX, CLI & MCP Behavior

- **Stable JSON Envelope:** Every CLI command supports `--json` and emits `{schema, command, status, data}` with a schema version and HTTP status code in `status` (`data` holds the result on success or the error message/details on failure), with consistent process exit codes. Human-readable output is the default; `--json` is the machine-readable mode.
- **Foreground & Detached Lifecycle (planned):** Reliable foreground and detached (`--detach`) server lifecycle controls with PID/state handling, readiness checks, stale process detection, and clean stop behavior.
- **Bounded Responses & Truncation Metadata:** Only CLI output is strictly required to be JSON. For MCP tools:
  - **Plain text:** `tree` (`tree`-style layout), `list_dir` (`ls`-style listing), `heading` (extracted headings/declarations), and `git_diff` (unified diff).
  - **JSON (with `{results, truncated, total, returned}`):** `find_files`, `read_file` (path + `content`), `read_range` (path + numbered `{number, text}` lines), `search_text`, `search_symbol`, `git_status`, and `git_log`.
- **Call Logging:** Records timestamp, client/token identifier (never the token value), tool, project-relative path, status, response size, and estimated response tokens, never storing returned source content or credentials.

## Setup Codeview

Configuration is stored in `config.json` (in your OS app-config `codeview/` directory) with `projectRoot` and `port` (default `17860`). Changes made via the CLI or by editing `config.json` take effect after restarting the service.

```bash
npm install
npm run build
```

Then run `init`. The repo includes a cross-platform Python launcher (`./codeview`) that runs the built CLI on Linux, macOS, and Windows — no bash required. After the first `init`, the `codeview` command is on your PATH and works from anywhere.

```bash
./codeview init
# or, from anywhere:
./codeview init /path/to/your/project
```

(Equivalently: `node dist/cli.js init`, or `npx tsx src/cli.ts init`.)

`codeview init` selects a project root (default: current directory, or the folder you pick in the interactive prompt), creates/uses private local config in the OS app-config `codeview/` directory, and saves `projectRoot` + `port` (`17860` default). It also installs the CLI on PATH and installs shell completion (best-effort). It does **not** auto-run `doctor`; run `codeview doctor` (or `codeview status`) separately.

If the config file is missing or you run `init` again, it reconfigures using the path you give (or the folder you pick). No separate install/setup command is needed.

For server/client operation (planned), the server will run locally and registered clients will connect over authenticated HTTPS.

```bash
# Planned (not implemented yet)
codeview start --detach
codeview start --port <port>
codeview stop
codeview status            # planned: server/runtime status (currently aliases doctor)
codeview client list
codeview client register
codeview client connect <client_id_or_name>
codeview revoke <client_id_or_name>
codeview log --limit <count>
```

Health/setup checks (implemented now):

```bash
codeview doctor            # setup/health checks
codeview status            # alias of doctor (current)
codeview doctor --json     # machine-readable envelope
```

Sensitive values (planned auth flows): never pass passwords/secrets as command-line arguments. Accept owner password via `CODEVIEW_OWNER_PASSWORD` or stdin only; never log secrets.

CLI output is human-readable by default. Use `--json` for the stable machine-readable envelope (`{schema, command, status, data}`).

To remove local CLI/config artifacts:

```bash
codeview uninstall
```

## Architecture & Dependency Intent

- TypeScript (TS), CLI and server on Node.js 20+
- MCP server over HTTP using OAuth/PKCE protocol behavior
- SQLite (`better-sqlite3`) for storing registered clients, tokens, and call logs
- `ripgrep` for text search and Universal Ctags for symbol extraction

The CLI is supposed to be pretty and good:

- `chalk`: Colored and styled text
- `ora`: Animated loading spinners
- `cli-table3`: Formatted tables
- `boxen`: Bordered text boxes
- `clack`: Beautiful interactive CLI prompts

## Testing & Release

- Tests use isolated fixtures and fake credentials (never real project data or real secrets).
- Security invariants (traversal, symlink, ignore/deny rules, redaction, OAuth/PKCE failures, router-wide protection, revocation, and lifecycle failures) are tested on rejection paths before success paths.
- Git hooks enforce Conventional Commit format and fast, deterministic offline checks.
- CI runs install, lint/format, tests, and build on supported Node.js 20+ LTS versions.
- Documented setup is verified in a clean clone using disposable data and an isolated end-to-end flow before release.

## Known Limits

- Single-project, read-only scope (no write, edit, or shell tools, and no dynamic client registration initially).
- No `wc -l`, `stat`, or dedicated file-info tool initially.
- All tool responses are bounded by the depth, file, size, and result caps listed above.
- Symbol and declaration extraction initially supports TypeScript, TSX, and Python.
- Remote HTTPS access requires explicit owner setup via Tailscale HTTPS/Funnel.
