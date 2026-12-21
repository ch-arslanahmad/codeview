# Connect clients

This project does not yet implement OAuth/PKCE or client registration. The current MCP server slice exposes an unauthenticated `/mcp` endpoint.

## Current (local / trusted-network only)

1. Configure and start the server:
   ```sh
   codeview init <project>
   codeview server start --detach
   ```
2. Use the local MCP endpoint:
   ```text
   http://127.0.0.1:17860/mcp
   ```
3. Stop when done:
   ```sh
   codeview server stop
   ```

`server start` also starts Tailscale Funnel and prints a public HTTPS URL. Because authentication is not implemented yet, treat Funnel exposure as temporary and only for trusted project content.

## Planned (not implemented)

- OAuth 2.1 authorization code + PKCE for pre-registered clients
- Owner consent flow and token revocation
- Router-wide auth checks on every MCP route
- Client commands: `codeview client list|register|connect`, `codeview revoke`
- Claude web / ChatGPT web / Gemini web setup guides with exact URLs and registration steps

Do not use the planned flow as current behavior; follow README + `docs/setup.md` for what works now.
