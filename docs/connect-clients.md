# Connect clients

Codeview now has an embedded OAuth authorization server and protects `/mcp` with bearer tokens. Static, pre-registered connector clients use OAuth authorization code with PKCE. Dynamic client registration is not supported.

## Current (local / trusted-network only)

1. Configure and start the server:
   ```sh
   codeview init <project>
   codeview server start --detach
   ```
2. Read `oauth-credentials.json` from the private path printed by the command. Copy the relevant client ID and secret into the connector setup. Never paste or share the owner password.
3. Use the public HTTPS MCP endpoint printed by the command:
   ```text
   https://<your-tailscale-funnel-host>/mcp
   ```
4. Complete OAuth consent in the browser using the owner password from the credentials file. The connector receives its own token.
5. Stop when done:
   ```sh
   codeview server stop
   ```

The local endpoint is also protected and uses local HTTP for development. Keep Tailscale Funnel active only while the remote connector needs access.

## Connection status

- The user confirmed live Gemini and ChatGPT connections after the hosted consent CSP fix. Hosted Claude has not been confirmed end to end.
- Gemini accepts callback IDs under Google's `https://oauth-redirect.googleusercontent.com/r/` path. Confirm the URI Gemini actually sends and its Google app registration before relying on Gemini connection support.
- Provider-specific connector screens and exact setup fields still need a disposable end-to-end walkthrough.

For the implemented protocol and security boundaries, see `docs/auth-design.md`. Do not treat Claude compatibility as verified until the end-to-end walkthrough is complete.

### ChatGPT

1. Create the connector from Plugins → Custom MCP servers.
2. Add custom MCP server: Funnel URL, OAuth, client ID and secret (available at `~/.config/codeview/oauth-credentials.json`.
3. Check the confirmation & then press, 'Create as a plugin'.
4. Check the consent dialog (Authorize Codeview). Enter owner password which also belongs in the `oauth-credentials.json` file.
5. Then tell agent, 'use codeview and use ping tool'. This is a tool added just to test MCP connection by the agent.

### Gemini

1. Go to https://gemini.google.com/devmode or via `Settings > Developer Options`
1. Google account link consent.
1. Codeview owner consent (Authorize Codeview), requires the owner password.
1. Save custom app and approve tools.
1. Connection Ready and Connected.

## OAuth client lifecycle

```sh
codeview oauth status
codeview oauth list
codeview oauth revoke claude --yes
codeview oauth rotate chatgpt --yes
```

Revocation invalidates that client's authorization codes, consent sessions, and tokens. Rotation updates its secret in the private credentials file and revokes existing tokens; reconnect the client using the new secret from that file. Neither command prints secret values. Interactive sessions ask for confirmation; pass `--yes` for scripted use.
