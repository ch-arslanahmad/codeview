# Setup (scaffold)

This document will be completed as Codeview is implemented.

## Current state

Early scaffold. `init`, `doctor` and `uninstall` are implemented (human-readable output by default, `--json` for the JSON envelope). The MCP server and tools are not built yet.

## Install the CLI locally

From the repository root:

```sh
npm install
npm run build
./codeview init
```

`init` symlinks `dist/cli.js` to `$XDG_BIN_HOME/codeview` (default: `~/.local/bin/codeview`), prints a `PATH` hint if that directory is not already on `PATH`, and saves the project folder to the OS app-config `codeview/config.json` (outside the project). Re-running it is safe. Note that `init` does **not** build the project — run `npm install` and `npm run build` first.

```sh
codeview doctor
codeview doctor --json
```

To uninstall:

```sh
./codeview uninstall      # removes the PATH symlink and the local config file
```

To remove manually instead:

```sh
rm "$XDG_BIN_HOME/codeview" 2>/dev/null || rm "$HOME/.local/bin/codeview"
rm "$HOME/.config/codeview/config.json" 2>/dev/null || true
```

## Planned quick start

```sh
npm install
npm run build
node dist/cli.js init <project>
node dist/cli.js start --detach
node dist/cli.js client connect <client_id_or_name>
```

Sensitive values (such as the owner password) must be provided via `CODEVIEW_OWNER_PASSWORD` or stdin, never command-line arguments.
