# History

Durable decisions and context that are not quickly clear from commits.

## Decisions

- **Initial product boundary:** Codeview serves one owner-selected project root through bounded, read-only inspection tools. Project writes, shell, arbitrary commands, and mutation tools are excluded from the initial scope and may be considered later. This limits the impact of connecting external agents.
- **Private state placement:** Configuration, credentials, database, process state, and logs live in the operating system's application configuration directory under `codeview`, outside the served root. This prevents inspection tools from exposing application secrets.
- **Remote access and identity:** MCP HTTP access is authenticated using OAuth authorization code with PKCE for pre-registered clients; remote connectivity is owner-configured through Tailscale HTTPS/Funnel. Our authentication flow would copy [pods](http://github.com/ch-arslanahmad/pods).
-
- **Fail-safe path filtering:** Git ignore evaluation is part of the exposure boundary. If it cannot be evaluated, Codeview must report/fail safely rather than enumerate potentially excluded content.
- **Implementation stack:** TypeScript and Node.js 20+ are the required baseline. SQLite is used for auth/client/token/call-log metadata through `better-sqlite3`.
- **Embedded OAuth design:** Port the single-owner OAuth design used by Pods: static pre-registered clients, authorization code + PKCE S256, owner consent, opaque hashed tokens in SQLite, non-rotating refresh tokens, and client-scoped revocation. Codeview-specific security constraints take precedence: exact redirect matching except for the narrow Gemini callback prefix, and private-file credential bootstrap rather than printing credentials to CLI output.
- **Gemini redirect compatibility:** Gemini uses user-specific Google callback IDs, so its client accepts one path segment under Google's HTTPS `/r/` callback prefix. Claude and ChatGPT remain exact-match; this narrow exception avoids accepting arbitrary redirect hosts or paths.
- **OAuth lifecycle commands:** Match Pods' status, per-client revoke, and secret-rotation lifecycle. Secret rotation updates the private bootstrap credentials file and revokes that client's existing grants rather than printing the new secret.

- **Cross-platform launcher:** The local `./codeview` executable is a small Python script (not bash) that invokes `node dist/cli.js`. The CLI itself remains Node.js/TypeScript. This keeps `./codeview` runnable on Linux, macOS, and Windows (with & without WSL) without assuming bash. An npm bin shim (`npm link`) is the alternative; deferred to keep the flow simple and local-first. Revisit if the project ships to npm or Windows native support becomes a requirement.

- **CLI contract (current):** README is the current authoritative contract for implemented behavior; PROMPT.md is the target spec and is updated when needed to match current implementation decisions. Human-readable output is default and `--json` provides the stable `{schema, command, status, data}` envelope. `doctor` reports setup health; `status` adds Codeview server and Tailscale Funnel runtime state. `server start` manages both the MCP server and Funnel, with detached mode supported. `init` configures local state/PATH/completion and does not auto-run `doctor`. Extra implemented commands (`tip`, `completion`, `uninstall`) are documented as current additions.

## Architecture decision records

Create an ADR only when a material engineering choice has real alternatives with meaningful tradeoffs or long-term consequences. Include context, options, rationale, consequences, and status. Requirements, mandated workflow steps, and obvious implementation details do not need ADRs.
