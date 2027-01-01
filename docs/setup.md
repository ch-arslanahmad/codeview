# Setup

## Prerequisites

- Node.js 20+ (CI also runs 22 and 24)
- npm
- `rg` (ripgrep) for `search_text`
- Universal Ctags (`ctags`) for `search_symbol` and `heading` on source files
- Tailscale (optional, for `server start` Funnel exposure)

## Install

From the repository root:

```sh
npm install
npm run build
```

## Configure a project

```sh
./codeview init            # pick/configure current directory (interactive prompt when run bare)
./codeview init <path>     # configure an explicit project path
./codeview init --no-install
```

`init` saves config in the OS app-config `codeview/` directory (outside the served project):

- `config.json`: `projectRoot`, `port` (default `17860`)

It also installs the CLI on PATH and shell completion (best-effort). It does **not** run `doctor` automatically.

## Health and status

```sh
codeview doctor            # setup checks
codeview status            # setup checks + local server/Funnel runtime state
codeview doctor --json     # machine-readable envelope
```

## Run the MCP server

```sh
codeview server start                  # foreground
codeview server start --detach         # background
codeview server start --port 17860     # custom local port
codeview server stop
```

`server start` also starts Tailscale Funnel and prints the public MCP URL. The server and Funnel are managed together: `server stop` also clears an orphaned Funnel left behind when a server dies without running its shutdown handler (only when it proxies to Codeview's local port), and `codeview status` reports `Tunnel Orphaned` without a Cloud URL in that state. MCP requests require OAuth bearer tokens. On first startup, Codeview creates OAuth state and a private `oauth-credentials.json` file in its OS app-config directory. The command prints the file path, never its credentials. Keep this file private; it contains the owner password and pre-registered connector client secrets.

Local MCP endpoint (default): `http://127.0.0.1:17860/mcp`

The credentials file is generated when the server first starts. Set
`CODEVIEW_OWNER_PASSWORD` before that first start to choose the owner password;
otherwise Codeview generates one. OAuth and storage details are in
`docs/auth-design.md`.

## Uninstall local state

```sh
codeview uninstall
```

Removes the PATH symlink/completion/config artifacts created by `init`.
