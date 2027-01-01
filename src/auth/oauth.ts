import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hashToken, randomToken, safeEqual, verifyPassword, verifyPkce } from "./core.js";
import { getAuthDatabase } from "./storage.js";

const READ_SCOPE = "codeview:read";
const OFFLINE_SCOPE = "offline_access";
const AUTH_CODE_TTL_MS = 5 * 60_000;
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

const consentTemplate = readFileSync(new URL("./oauth.html", import.meta.url), "utf8");

// Only these public files may be served alongside the consent form.
const consentAssets = new Map<string, [string, URL]>([
  ["/oauth/logo.png", ["image/png", new URL("./logo.png", import.meta.url)]],
  ["/oauth/oauth.css", ["text/css", new URL("./oauth.css", import.meta.url)]],
  ["/oauth/zukunft.css", ["text/css", new URL("./zukunft.css", import.meta.url)]],
]);
for (const id of ["chatgpt", "claude", "gemini"]) {
  consentAssets.set(`/oauth/${id}.png`, ["image/png", new URL(`./${id}.png`, import.meta.url)]);
}
for (const font of ["inter", "bricolage-grotesque", "jetbrains-mono"]) {
  const file = import.meta.resolve(
    `@fontsource-variable/${font}/files/${font}-latin-wght-normal.woff2`,
  );
  consentAssets.set(`/oauth/${font}.woff2`, ["font/woff2", new URL(file)]);
}

function sendConsent(
  res: ServerResponse,
  clientName: string,
  auth: AuthorizeRequest,
  resourceUrl: string,
  error?: string,
): void {
  const authorizeOrigin = new URL(resourceUrl).origin;
  const cancel = new URL(auth.redirectUri);
  cancel.searchParams.set("error", "access_denied");
  cancel.searchParams.set("state", auth.state);
  cancel.searchParams.set("iss", authorizeOrigin);
  const nonce = randomToken();
  const fields: Record<string, string> = {
    nonce,
    cancelUrl: cancel.toString(),
    offline: String(auth.scope.split(" ").includes(OFFLINE_SCOPE)),
    invalid: String(Boolean(error)),
    client: clientName,
    redirectHost: new URL(auth.redirectUri).host,
    authorizeUrl: new URL("/oauth/authorize", resourceUrl).toString(),
    clientId: auth.clientId,
    redirectUri: auth.redirectUri,
    state: auth.state,
    challenge: auth.challenge,
    scope: auth.scope,
    resource: auth.resource,
    error: error ?? "",
  };
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader(
    "content-security-policy",
    `default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action ${authorizeOrigin} https:; frame-ancestors 'none'`,
  );
  res.setHeader("referrer-policy", "no-referrer");
  res.end(consentTemplate.replace(/{{(\w+)}}/g, (_, key: string) => escapeHtml(fields[key] ?? "")));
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

function isRegisteredRedirectUri(
  clientId: string,
  redirectUri: string,
  registeredUris: string[],
): boolean {
  if (registeredUris.includes(redirectUri)) return true;
  if (clientId !== "gemini") return false;
  try {
    const uri = new URL(redirectUri);
    return (
      uri.protocol === "https:" &&
      uri.origin === "https://oauth-redirect.googleusercontent.com" &&
      uri.pathname.startsWith("/r/") &&
      uri.pathname.length > 3 &&
      !uri.pathname.slice(3).includes("/") &&
      !uri.search &&
      !uri.hash &&
      !uri.username &&
      !uri.password
    );
  } catch {
    return false;
  }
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
  if (
    !redirectUri ||
    !isRegisteredRedirectUri(
      clientId,
      redirectUri,
      JSON.parse(client.redirect_uris as string) as string[],
    )
  )
    return "The redirect URI is not registered for this client.";
  if (!state || state.length > 4096) return "A valid state parameter is required.";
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

async function authorizeGet(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  resourceUrl: string,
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
  const db = getAuthDatabase();
  db.prepare("DELETE FROM auth_codes WHERE expires_at <= ?").run(Date.now());
  const client = clientFor(auth.clientId)!;
  sendConsent(res, client.client_name, auth, resourceUrl);
}

async function authorizePost(
  req: IncomingMessage,
  res: ServerResponse,
  resourceUrl: string,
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
  const authUrl = new URL("/oauth/authorize", `http://localhost`);
  for (const key of [
    "client_id",
    "redirect_uri",
    "response_type",
    "state",
    "code_challenge",
    "code_challenge_method",
    "scope",
    "resource",
  ]) {
    const value = form.get(key);
    if (value !== null) authUrl.searchParams.set(key, value);
  }
  const auth = makeAuthorizeRequest(authUrl, resourceUrl);
  if (typeof auth === "string") {
    sendJson(res, 400, { error: "invalid_request", error_description: auth });
    return;
  }
  const db = getAuthDatabase();
  const owner = db.prepare("SELECT password_hash FROM auth_owner WHERE id = 1").get() as
    | { password_hash: string }
    | undefined;
  const password = form.get("password") ?? "";
  if (!owner || !(await verifyPassword(owner.password_hash, password))) {
    const locked = recordFailedLogin(rateKey);
    sendConsent(
      res,
      clientFor(auth.clientId)?.client_name ?? "Unknown client",
      auth,
      resourceUrl,
      locked ? "Too many failed attempts. Try again later." : "Owner password is incorrect.",
    );
    return;
  }

  clearFailedLogin(rateKey);
  const code = randomToken();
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

  const asset = consentAssets.get(url.pathname);
  if (req.method === "GET" && asset) {
    res.setHeader("content-type", asset[0]);
    res.setHeader("x-content-type-options", "nosniff");
    res.end(await readFile(asset[1]));
    return true;
  }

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
    await authorizeGet(req, res, url, resourceUrl);
    return true;
  }
  if (url.pathname === "/oauth/authorize" && req.method === "POST") {
    if (
      !req.headers["content-type"]?.toLowerCase().startsWith("application/x-www-form-urlencoded")
    ) {
      sendJson(res, 415, { error: "unsupported_media_type" });
      return true;
    }
    await authorizePost(req, res, resourceUrl);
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
