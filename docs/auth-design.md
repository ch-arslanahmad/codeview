# Authentication design

This is the agreed design boundary for Codeview's OAuth slice. It ports the
single-owner, embedded authorization-server design used by Pods to Codeview's
TypeScript/Node server; it does not port the Python implementation.

## Architecture

- Codeview is both the OAuth authorization server and the MCP resource server,
  in the existing local server process.
- The local process continues to bind to loopback. Tailscale Funnel is the
  externally reachable HTTPS ingress when enabled.
- The MCP endpoint and OAuth endpoints share the same HTTP server. Discovery
  and authorization endpoints are public as required by OAuth; every MCP
  request is checked by router-wide bearer-token middleware before transport
  handling or tool execution.
- No third-party identity provider and no dynamic client registration.

## Clients and credential bootstrap

- Use a fixed set of pre-registered confidential clients for supported hosted
  AI connectors. Claude and ChatGPT redirect URIs are matched exactly. Gemini
  may use any single callback path segment under
  `https://oauth-redirect.googleusercontent.com/r/`.
- Client IDs are `claude`, `chatgpt`, and `gemini`. The ChatGPT redirect is
  `https://chatgpt.com/connector_platform_oauth_redirect`; a known Gemini
  callback is copied from the Pods design, while other user-specific callback
  IDs under the Google prefix are accepted.
- Generate client secrets and the initial owner password during local setup.
- Put plaintext bootstrap credentials in a private file under Codeview's
  application config directory, with owner-only permissions. Never print them
  to CLI output, logs, tool results, or errors. Store only hashes in SQLite.
- Owner password input for later changes must come from stdin or environment,
  never command-line arguments.

## OAuth flow and endpoints

- Authorization Code with PKCE S256 only. Authorization codes are random,
  short-lived, hashed at rest, and consumed atomically once.
- Validate client ID, registered redirect URI, response type, PKCE
  challenge/method, requested scope, and resource before displaying/accepting
  consent.
- Owner consent uses a password-backed form that submits the OAuth request
  parameters with the password. The POST independently validates those
  parameters before issuing a code, so it does not depend on browser cookies or
  server-side consent-session state. Login attempts are rate-limited.
- Cancel returns `access_denied`, the original state and the issuer to the
  validated callback. It never submits the password or issues a code.
- The native consent form uses [Zukunft's shared stylesheet](https://github.com/ch-arslanahmad/zukunft/blob/2dee310a24b2a5c40aa30007b98437e5ee9b65e9/src/zukunft.css)
  unchanged with Plain buttons. Nordic Light and Dark follow the browser’s
  color preference until the owner selects a mode for the tab. The deeper charcoal
  canvas and page layout live in `src/auth/oauth.css`.
  The server exposes only the listed consent assets under `/oauth/`, including
  locally hosted fonts and the three client favicons used by Pods. A nonce permits the theme and pending-state scripts. Approval
  and cancellation both work without JavaScript.
- Publish OAuth authorization-server metadata and protected-resource metadata.
  Include the OAuth discovery endpoints required by the supported clients.
- Implement authorization, token exchange, refresh, and RFC 7009 revocation
  endpoints. Refresh tokens are non-rotating, use a 30-day sliding expiry, and
  are revoked per client. Invalid refresh grants are terminal.
- Match the Pods OAuth client lifecycle with status, per-client revocation, and
  secret rotation commands. Codeview writes rotated secrets to the private
  credentials file rather than printing them.

## Tokens and access checks

- Issue opaque high-entropy access and refresh tokens; store only SHA-256
  hashes. Persist issuer, client identity, resource/audience, scope, expiry,
  and revocation state with each token.
- Validate token existence, token type, expiry, revocation, exact resource,
  issuer, client, and required read scope before any MCP route is handled.
- Missing or invalid credentials receive a 401 bearer challenge with resource
  metadata and scope hints. A valid token lacking required scope receives 403
  with `insufficient_scope`.
- Each MCP tool advertises its OAuth security scheme. ChatGPT `tools/call`
  authentication failures receive an MCP tool error with
  `_meta["mcp/www_authenticate"]`; other MCP clients receive the standard HTTP
  bearer challenge.
- Apply bounded rate limits to authorization/password and token endpoints.

## Persistence and slice boundary

- SQLite lives in Codeview's private app-config directory, never in the
  selected project. Use `better-sqlite3` with a small, versioned migration.
- Persist owner credentials, pre-registered clients, authorization codes, and
  tokens. Keep access/refresh records across ordinary process restarts.
- This slice does not add call logs, dynamic client registration, or full
  platform setup walkthroughs. Client lifecycle is limited to status,
  per-client revocation, and secret rotation.

## Security adaptations

This design follows Pods' architecture and behavior, but Codeview-specific
requirements take precedence where they are stricter: credentials are written
to a private bootstrap file instead of printed once, and auth must not allow a
public unauthenticated MCP listener. Gemini's callback prefix is limited to
Google's HTTPS callback host and `/r/` path.
