<img width="1869" height="965" alt="codeview-authorize-gemini" src="https://github.com/user-attachments/assets/4b119d38-d972-4fa1-877a-79a40d2b2537" /># Connect clients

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

<img width="1159" height="788" alt="chatgpt-plugin-custom-mcp-server" src="https://github.com/user-attachments/assets/9e687ea4-d77e-4476-a9ab-7dfb525c778f" />


4. Check the consent dialog (Authorize Codeview). Enter owner password which also belongs in the `oauth-credentials.json` file.

<img width="1869" height="965" alt="codeview-authorize-chatgpt" src="https://github.com/user-attachments/assets/f6c43e38-3278-408a-9b56-9a0bfc17a2a9" />


6. Then tell agent, 'use codeview and use ping tool & see the configured directory'. This is a tool added just to test MCP connection by the agent.

<img width="1042" height="594" alt="chatgpt-ping-pong-success" src="https://github.com/user-attachments/assets/99510482-b377-47e6-9792-696abc24068e" />


### Gemini

1. Go to https://gemini.google.com/devmode or via `Settings > Developer Options` & press 'Create New'.
<img width="1863" height="873" alt="create-mcp-app" src="https://github.com/user-attachments/assets/aa0c9816-553c-40c5-b372-16798a105f7b" />
1. Google account link consent.
<img width="723" height="768" alt="google-account-link-consent" src="https://github.com/user-attachments/assets/e0c1c840-b778-4800-b44a-20aecad8ef4d" />

1. Codeview owner consent (Authorize Codeview), requires the owner password.
<img width="1869" height="965" alt="codeview-authorize-gemini" src="https://github.com/user-attachments/assets/f6c43e38-3278-408a-9b56-9a0bfc17a2a9" />

1. Save custom app and approve tools.

<img width="999" height="510" alt="gemini-save-app-tools" src="https://github.com/user-attachments/assets/25fa3aac-8f89-4cd7-9a6b-fdc7a91bd3bc" />


1. Then tell agent, 'use codeview and use ping tool & see the configured directory'. This is a tool added just to test MCP connection by the agent.

<img width="915" height="369" alt="gemini-ping-pong-success" src="https://github.com/user-attachments/assets/3bca2e4c-8807-447d-a169-1d4b88e75781" />




## OAuth client lifecycle

```sh
codeview oauth status
codeview oauth list
codeview oauth revoke claude --yes
codeview oauth rotate chatgpt --yes
```

Revocation invalidates that client's authorization codes, consent sessions, and tokens. Rotation updates its secret in the private credentials file and revokes existing tokens; reconnect the client using the new secret from that file. Neither command prints secret values. Interactive sessions ask for confirmation; pass `--yes` for scripted use.
