import type { IncomingMessage, ServerResponse } from "node:http";
import { hashToken, randomToken, safeEqual, verifyPassword, verifyPkce } from "./core.js";
import { getAuthDatabase } from "./storage.js";

const READ_SCOPE = "codeview:read";
const OFFLINE_SCOPE = "offline_access";
const AUTH_CODE_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 10 * 60_000;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const MAX_BODY_BYTES = 32 * 1024;

type AuthorizeRequest = {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
  scope: string;
  resource: string;
};

type ClientRow = {
  client_id: string;
  client_name: string;
  client_secret_hash: string;
  redirect_uris: string;
};

type TokenRow = {
  token_hash: string;
  client_id: string;
  token_type: "access" | "refresh";
  issuer: string;
  scope: string;
  resource: string;
  expires_at: number;
  revoked: number;
};

const requestCounts = new Map<string, { start: number; count: number }>();
const failedLogins = new Map<string, { start: number; count: number }>();

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(data));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[char]!;
  });
}

function sendConsent(
  res: ServerResponse,
  clientName: string,
  redirectUri: string,
  scope: string,
  csrf: string,
  sessionToken: string,
  error?: string,
  secure = true,
): void {
  const safeClient = escapeHtml(clientName);
  const safeRedirect = escapeHtml(new URL(redirectUri).host);
  const safeScope = escapeHtml(scope);
  const errorBlock = error ? `<p class="error">${escapeHtml(error)}</p>` : "";
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  );
  res.setHeader(
    "set-cookie",
    `codeview_oauth_session=${encodeURIComponent(sessionToken)}; Path=/oauth/authorize; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? "; Secure" : ""}`,
  );
  res.end(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Authorize Codeview</title>
<style>body{font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#202124}label,input,button{display:block;width:100%;box-sizing:border-box;margin:.7rem 0}input,button{padding:.7rem}button{cursor:pointer}.error{color:#b00020}</style>
<h1>Authorize Codeview</h1>
<p><strong>${safeClient}</strong> requests read-only access to this Codeview project.</p>
<p>Redirect destination: <code>${safeRedirect}</code></p>
<p>Requested permissions: <code>${safeScope}</code></p>
${errorBlock}
<form method="post" action="/oauth/authorize">
  <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
  <label for="password">Owner password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Approve and connect</button>
</form></html>`);
}

function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const piece of (header ?? "").split(";")) {
    const index = piece.indexOf("=");
    if (index <= 0) continue;
    const name = piece.slice(0, index).trim();
    try {
      cookies.set(name, decodeURIComponent(piece.slice(index + 1).trim()));
    } catch {
      // Ignore malformed cookies.
    }
  }
  return cookies;
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request body too large.");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function rateAllowed(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  if (requestCounts.size > 4096) {
    for (const entryKey of requestCounts.keys()) {
      requestCounts.delete(entryKey);
      if (requestCounts.size <= 2048) break;
    }
  }
  const current = requestCounts.get(key);
  if (!current || now - current.start >= windowMs) {
    requestCounts.set(key, { start: now, count: 1 });
    return true;
  }
  current.count++;
  return current.count <= max;
}

function recordFailedLogin(key: string): boolean {
  const now = Date.now();
  if (failedLogins.size > 4096) {
    for (const entryKey of failedLogins.keys()) {
      failedLogins.delete(entryKey);
      if (failedLogins.size <= 2048) break;
    }
  }
  const current = failedLogins.get(key);
  if (!current || now - current.start >= 5 * 60_000) {
    failedLogins.set(key, { start: now, count: 1 });
    return false;
  }
  current.count++;
  return current.count >= 5;
}

function clearFailedLogin(key: string): void {
  failedLogins.delete(key);
}

function clientFor(id: string): ClientRow | undefined {
  return getAuthDatabase().prepare("SELECT * FROM auth_clients WHERE client_id = ?").get(id) as
    | ClientRow
    | undefined;
}

function parseScopes(scope: string): string[] | null {
  const parts = [...new Set(scope.split(/\s+/).filter(Boolean))];
  if (
    !parts.includes(READ_SCOPE) ||
    parts.some((item) => item !== READ_SCOPE && item !== OFFLINE_SCOPE)
  )
    return null;
  return parts.sort();
}

function makeAuthorizeRequest(url: URL, resourceUrl: string): AuthorizeRequest | string {
  const clientId = url.searchParams.get("client_id") ?? "";
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const challenge = url.searchParams.get("code_challenge") ?? "";
  const scope = url.searchParams.get("scope") ?? READ_SCOPE;
  const resource = url.searchParams.get("resource") ?? "";
  const client = clientFor(clientId);
  if (!client) return "Unknown client.";
  if (url.searchParams.get("response_type") !== "code")
    return "Only response_type=code is supported.";
  if (!redirectUri || !JSON.parse(client.redirect_uris as string).includes(redirectUri))
    return "The redirect URI is not registered for this client.";
  if (!state || state.length > 512) return "A valid state parameter is required.";
  if (
    url.searchParams.get("code_challenge_method") !== "S256" ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge)
  )
    return "PKCE with the S256 method is required.";
  if (!resource || !safeEqual(resource, resourceUrl)) return "The requested resource is invalid.";
  const scopes = parseScopes(scope);
  if (!scopes) return "The requested scope is not supported.";
  return { clientId, redirectUri, state, challenge, scope: scopes.join(" "), resource };
}

function sessionCookie(req: IncomingMessage): string | undefined {
  return parseCookies(req.headers.cookie).get("codeview_oauth_session");
}

async function authorizeGet(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  resourceUrl: string,
  secure: boolean,
): Promise<void> {
  const remote = req.socket.remoteAddress ?? "unknown";
  if (!rateAllowed(`authorize:${remote}`, 60, 60_000)) {
    sendJson(res, 429, { error: "slow_down", error_description: "Try again later." });
    return;
  }
  const auth = makeAuthorizeRequest(url, resourceUrl);
  if (typeof auth === "string") {
    sendJson(res, 400, { error: "invalid_request", error_description: auth });
    return;
  }
  const token = randomToken();
  const csrf = randomToken(24);
  const db = getAuthDatabase();
  db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(Date.now());
  db.prepare("DELETE FROM auth_codes WHERE expires_at <= ?").run(Date.now());
  db.prepare(
    "INSERT INTO auth_sessions (session_hash, csrf_hash, request_json, expires_at) VALUES (?, ?, ?, ?)",
  ).run(hashToken(token), hashToken(csrf), JSON.stringify(auth), Date.now() + SESSION_TTL_MS);
  const client = clientFor(auth.clientId)!;
  sendConsent(
    res,
    client.client_name,
    auth.redirectUri,
    auth.scope,
    csrf,
    token,
    undefined,
    secure,
  );
}

async function authorizePost(
  req: IncomingMessage,
  res: ServerResponse,
  resourceUrl: string,
  secure: boolean,
): Promise<void> {
  const remote = req.socket.remoteAddress ?? "unknown";
  const rateKey = `login:${remote}`;
  if (!rateAllowed(rateKey, 20, 60_000)) {
    sendJson(res, 429, { error: "slow_down", error_description: "Try again later." });
    return;
  }
  if ((failedLogins.get(rateKey)?.count ?? 0) >= 5) {
    sendJson(res, 429, {
      error: "slow_down",
      error_description: "Too many failed login attempts.",
    });
    return;
  }
  const form = await readForm(req);
  const cookie = sessionCookie(req);
  const csrf = form.get("csrf") ?? "";
  if (!cookie || !csrf) {
    sendJson(res, 400, {
      error: "invalid_request",
      error_description: "Consent session is missing.",
    });
    return;
  }
  const db = getAuthDatabase();
  const session = db
    .prepare("SELECT * FROM auth_sessions WHERE session_hash = ? AND expires_at > ?")
    .get(hashToken(cookie), Date.now()) as
    | { session_hash: string; csrf_hash: string; request_json: string; expires_at: number }
    | undefined;
  if (!session || !safeEqual(session.csrf_hash, hashToken(csrf))) {
    sendJson(res, 400, {
      error: "invalid_request",
      error_description: "Consent session is invalid or expired.",
    });
    return;
  }
  const auth = JSON.parse(session.request_json) as AuthorizeRequest;
  if (auth.resource !== resourceUrl) {
    db.prepare("DELETE FROM auth_sessions WHERE session_hash = ?").run(session.session_hash);
    sendJson(res, 400, {
      error: "invalid_request",
      error_description: "The resource changed during authorization.",
    });
    return;
  }
  const owner = db.prepare("SELECT password_hash FROM auth_owner WHERE id = 1").get() as
    | { password_hash: string }
    | undefined;
  const password = form.get("password") ?? "";
  if (!owner || !(await verifyPassword(owner.password_hash, password))) {
    const locked = recordFailedLogin(rateKey);
    sendConsent(
      res,
      clientFor(auth.clientId)?.client_name ?? "Unknown client",
      auth.redirectUri,
      auth.scope,
      csrf,
      cookie,
      locked ? "Too many failed attempts. Try again later." : "Owner password is incorrect.",
      secure,
    );
    return;
  }

  clearFailedLogin(rateKey);
  const code = randomToken();
  db.prepare("DELETE FROM auth_sessions WHERE session_hash = ?").run(session.session_hash);
  db.prepare(
    "INSERT INTO auth_codes (code_hash, client_id, redirect_uri, scope, resource, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    hashToken(code),
    auth.clientId,
    auth.redirectUri,
    auth.scope,
    auth.resource,
    auth.challenge,
    Date.now() + AUTH_CODE_TTL_MS,
  );
  const redirect = new URL(auth.redirectUri);
  redirect.searchParams.set("code", code);
  redirect.searchParams.set("state", auth.state);
  redirect.searchParams.set("iss", new URL(resourceUrl).origin);
  res.statusCode = 302;
  res.setHeader("cache-control", "no-store");
  res.setHeader("location", redirect.toString());
  res.setHeader(
    "set-cookie",
    "codeview_oauth_session=; Path=/oauth/authorize; HttpOnly; SameSite=Lax; Max-Age=0",
  );
  res.end();
}

function parseBasicAuth(header: string | undefined): { id: string; secret: string } | undefined {
  if (!header?.startsWith("Basic ")) return undefined;
  try {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 1) return undefined;
    const decodeFormPart = (value: string) => decodeURIComponent(value.replace(/\+/g, " "));
    return {
      id: decodeFormPart(decoded.slice(0, separator)),
      secret: decodeFormPart(decoded.slice(separator + 1)),
    };
  } catch {
    return undefined;
  }
}

function authenticateClient(req: IncomingMessage, form: URLSearchParams): ClientRow | undefined {
  const basic = parseBasicAuth(req.headers.authorization);
  const id = basic?.id ?? form.get("client_id") ?? "";
  const secret = basic?.secret ?? form.get("client_secret") ?? "";
  const client = clientFor(id);
  if (!client || !secret || !safeEqual(client.client_secret_hash, hashToken(secret)))
    return undefined;
  return client;
}

function consumeCode(codeHash: string):
  | {
      client_id: string;
      redirect_uri: string;
      scope: string;
      resource: string;
      challenge: string;
      expires_at: number;
    }
  | undefined {
  const db = getAuthDatabase();
  return db.transaction(() => {
    const row = db.prepare("SELECT * FROM auth_codes WHERE code_hash = ?").get(codeHash) as
      | {
          client_id: string;
          redirect_uri: string;
          scope: string;
          resource: string;
          challenge: string;
          expires_at: number;
        }
      | undefined;
    db.prepare("DELETE FROM auth_codes WHERE code_hash = ?").run(codeHash);
    return row;
  })();
}

function issueToken(
  clientId: string,
  type: "access" | "refresh",
  issuer: string,
  scope: string,
  resource: string,
  expiresAt: number,
): string {
  const token = randomToken();
  getAuthDatabase()
    .prepare(
      "INSERT INTO auth_tokens (token_hash, client_id, token_type, issuer, scope, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(hashToken(token), clientId, type, issuer, scope, resource, expiresAt);
  return token;
}

async function tokenPost(
  req: IncomingMessage,
  res: ServerResponse,
  resourceUrl: string,
): Promise<void> {
  const remote = req.socket.remoteAddress ?? "unknown";
  if (!rateAllowed(`token:${remote}`, 60, 60_000)) {
    sendJson(res, 429, { error: "slow_down", error_description: "Try again later." });
    return;
  }
  const form = await readForm(req);
  const client = authenticateClient(req, form);
  if (!client) {
    res.setHeader("www-authenticate", 'Basic realm="Codeview OAuth"');
    sendJson(res, 401, { error: "invalid_client" });
    return;
  }
  const db = getAuthDatabase();
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") {
    const code = form.get("code") ?? "";
    const verifier = form.get("code_verifier") ?? "";
    const redirectUri = form.get("redirect_uri") ?? "";
    const row = consumeCode(hashToken(code));
    if (
      !row ||
      row.expires_at <= Date.now() ||
      row.client_id !== client.client_id ||
      row.redirect_uri !== redirectUri ||
      row.resource !== resourceUrl ||
      form.get("resource") !== resourceUrl ||
      !verifyPkce(verifier, row.challenge)
    ) {
      sendJson(res, 400, { error: "invalid_grant" });
      return;
    }
    const issuer = new URL(row.resource).origin;
    const access = issueToken(
      client.client_id,
      "access",
      issuer,
      row.scope,
      row.resource,
      Date.now() + ACCESS_TTL_MS,
    );
    const refresh = issueToken(
      client.client_id,
      "refresh",
      issuer,
      row.scope,
      row.resource,
      Date.now() + REFRESH_TTL_MS,
    );
    sendJson(res, 200, {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refresh,
      scope: row.scope,
    });
    return;
  }

  if (grantType === "refresh_token") {
    const presented = form.get("refresh_token") ?? "";
    const token = db
      .prepare("SELECT * FROM auth_tokens WHERE token_hash = ?")
      .get(hashToken(presented)) as TokenRow | undefined;
    if (
      !token ||
      token.token_type !== "refresh" ||
      token.revoked !== 0 ||
      token.expires_at <= Date.now() ||
      token.client_id !== client.client_id ||
      token.resource !== resourceUrl ||
      form.get("resource") !== resourceUrl
    ) {
      sendJson(res, 400, { error: "invalid_grant" });
      return;
    }
    db.prepare("UPDATE auth_tokens SET expires_at = ?, last_used_at = ? WHERE token_hash = ?").run(
      Date.now() + REFRESH_TTL_MS,
      Date.now(),
      token.token_hash,
    );
    const access = issueToken(
      token.client_id,
      "access",
      token.issuer,
      token.scope,
      token.resource,
      Date.now() + ACCESS_TTL_MS,
    );
    sendJson(res, 200, {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: presented,
      scope: token.scope,
    });
    return;
  }
  sendJson(res, 400, { error: "unsupported_grant_type" });
}

async function revokePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const remote = req.socket.remoteAddress ?? "unknown";
  if (!rateAllowed(`revoke:${remote}`, 60, 60_000)) {
    sendJson(res, 429, { error: "slow_down", error_description: "Try again later." });
    return;
  }
  const form = await readForm(req);
  const client = authenticateClient(req, form);
  if (!client) {
    sendJson(res, 401, { error: "invalid_client" });
    return;
  }
  const tokenHash = hashToken(form.get("token") ?? "");
  const db = getAuthDatabase();
  const token = db
    .prepare("SELECT * FROM auth_tokens WHERE token_hash = ? AND client_id = ?")
    .get(tokenHash, client.client_id) as TokenRow | undefined;
  if (token) {
    if (token.token_type === "refresh") {
      db.prepare("UPDATE auth_tokens SET revoked = 1 WHERE client_id = ?").run(client.client_id);
    } else {
      db.prepare("UPDATE auth_tokens SET revoked = 1 WHERE token_hash = ?").run(tokenHash);
    }
  }
  res.statusCode = 200;
  res.setHeader("cache-control", "no-store");
  res.end();
}

function metadata(baseUrl: string): Record<string, unknown> {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/oauth/authorize`,
    token_endpoint: `${baseUrl}/oauth/token`,
    revocation_endpoint: `${baseUrl}/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
    scopes_supported: [READ_SCOPE, OFFLINE_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

function sendMetadata(res: ServerResponse, data: unknown): void {
  res.statusCode = 200;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=300");
  res.end(JSON.stringify(data));
}

export async function handleOAuthRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  baseUrl: string,
): Promise<boolean> {
  const resourceUrl = `${baseUrl}/mcp`;
  const secure = baseUrl.startsWith("https://");

  if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
    sendMetadata(res, metadata(baseUrl));
    return true;
  }
  if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
    sendMetadata(res, metadata(baseUrl));
    return true;
  }
  if (
    req.method === "GET" &&
    (url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp")
  ) {
    sendMetadata(res, {
      resource: resourceUrl,
      authorization_servers: [baseUrl],
      scopes_supported: [READ_SCOPE, OFFLINE_SCOPE],
      bearer_methods_supported: ["header"],
    });
    return true;
  }
  if (url.pathname === "/oauth/authorize" && req.method === "GET") {
    await authorizeGet(req, res, url, resourceUrl, secure);
    return true;
  }
  if (url.pathname === "/oauth/authorize" && req.method === "POST") {
    if (
      !req.headers["content-type"]?.toLowerCase().startsWith("application/x-www-form-urlencoded")
    ) {
      sendJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    await authorizePost(req, res, resourceUrl, secure);
    return true;
  }
  if (url.pathname === "/oauth/token" && req.method === "POST") {
    if (
      !req.headers["content-type"]?.toLowerCase().startsWith("application/x-www-form-urlencoded")
    ) {
      sendJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    await tokenPost(req, res, resourceUrl);
    return true;
  }
  if ((url.pathname === "/revoke" || url.pathname === "/oauth/revoke") && req.method === "POST") {
    if (
      !req.headers["content-type"]?.toLowerCase().startsWith("application/x-www-form-urlencoded")
    ) {
      sendJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    await revokePost(req, res);
    return true;
  }
  return false;
}

export function allowMcpRequest(clientId: string): boolean {
  return rateAllowed(`mcp:${clientId}`, 600, 60_000);
}

export function verifyAccessToken(token: string):
  | {
      clientId: string;
      issuer: string;
      scopes: string[];
      resource: string;
      expiresAt: number;
    }
  | undefined {
  const row = getAuthDatabase()
    .prepare("SELECT * FROM auth_tokens WHERE token_hash = ?")
    .get(hashToken(token)) as TokenRow | undefined;
  if (!row || row.token_type !== "access" || row.revoked !== 0 || row.expires_at <= Date.now())
    return undefined;
  return {
    clientId: row.client_id,
    issuer: row.issuer,
    scopes: row.scope.split(" ").filter(Boolean),
    resource: row.resource,
    expiresAt: Math.floor(row.expires_at / 1000),
  };
}

export function clearAuthRateLimitsForTests(): void {
  requestCounts.clear();
  failedLogins.clear();
}
