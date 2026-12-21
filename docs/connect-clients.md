# Connect clients

Codeview now has an embedded OAuth authorization server and protects `/mcp`
with bearer tokens. Static, pre-registered connector clients use OAuth
authorization code with PKCE. Dynamic client registration is not supported.

## Current (local / trusted-network only)

1. Configure and start the server:
   ```sh
   codeview init <project>
   codeview server start --detach
   ```
2. Read `oauth-credentials.json` from the private path printed by the command.
   Copy the relevant client ID and secret into the connector setup. Never
   paste or share the owner password.
3. Use the public HTTPS MCP endpoint printed by the command:
   ```text
   https://<your-tailscale-funnel-host>/mcp
   ```
4. Complete OAuth consent in the browser using the owner password from the
   credentials file. The connector receives its own token.
5. Stop when done:
   ```sh
   codeview server stop
   ```

The local endpoint is also protected and uses local HTTP for development. Keep
Tailscale Funnel active only while the remote connector needs access.

## Not yet verified end to end

- The user confirmed a live Gemini connection. Hosted Claude and ChatGPT flows
  have not been confirmed end to end.
- Gemini accepts callback IDs under Google's
  `https://oauth-redirect.googleusercontent.com/r/` path. Confirm the URI
  Gemini actually sends and its provider registration before relying on Gemini
  connection support.
- Provider-specific connector screens and exact setup fields still need a
  disposable end-to-end walkthrough.

For the implemented protocol and security boundaries, see
`docs/auth-design.md`. Do not treat provider compatibility as verified until
the end-to-end walkthrough is complete.

## OAuth client lifecycle

```sh
codeview oauth status
codeview oauth list
codeview oauth revoke claude --yes
codeview oauth rotate chatgpt --yes
```

Revocation invalidates that client's authorization codes, consent sessions, and
tokens. Rotation updates its secret in the private credentials file and revokes
existing tokens; reconnect the client using the new secret from that file.
Neither command prints secret values. Interactive sessions ask for
confirmation; pass `--yes` for scripted use.
