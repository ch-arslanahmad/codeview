# Features

## Implemented

- Select one project root and serve it through a local MCP HTTP server.
- Provide bounded read-only MCP tools with path confinement, deny/ignore
  handling, redaction, UTF-8/binary validation, and result metadata.
- Protect MCP routes with an embedded OAuth authorization code + PKCE flow,
  owner consent, pre-registered static clients, opaque persistent tokens,
  resource checks, refresh, revocation endpoint, and rate limits.
- Keep OAuth state outside the served project and write initial credentials to
  an owner-only bootstrap file instead of CLI output.
- Show OAuth connection status and support per-client revoke and secret rotation.

## Planned

- Verify Claude web, ChatGPT web, and Gemini hosted connector flows end to end.
- Add richer client-specific connect/setup commands.
- Add metadata-only MCP call logs and `log --limit`.
- Complete clean-clone setup verification and final operational documentation.

- Allow write commands to the selected project root, with bounded inspection and mutation tools, with undo (upto 10 states) and redo, and with clear truncation metadata for all outputs.
  - Able to update whole files, append or edit them in place, a line range, or a character range.
  - Add a function, class and others to a file.
- Not able to run commands or shell in the selected project root, this also adds risk of arbitrary code execution.
