import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { hashToken, randomToken } from "../src/auth/core.js";
import {
  getOAuthClientStatus,
  revokeOAuthClient,
  rotateOAuthClientSecret,
} from "../src/auth/clients.js";
import { getAuthDatabase } from "../src/auth/storage.js";
import { startServer } from "../src/server/mcp.js";
import { saveConfig } from "../src/config.js";

const OWNER_PASSWORD = "isolated-fake-owner-password";
const CLIENT_ID = "claude";
const REDIRECT_URIS: Record<string, string> = {
  claude: "https://claude.ai/api/mcp/auth_callback",
  chatgpt: "https://chatgpt.com/connector_platform_oauth_redirect",
  gemini:
    "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-2bf5c976f6ac4f92e21668d9",
};

type Credentials = { ownerPassword: string; clients: Record<string, string> };

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function verifierChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

async function startIsolatedServer(): Promise<{
  readonly server: Awaited<ReturnType<typeof startServer>>;
  configDir: string;
  projectRoot: string;
  credentials: Credentials;
  restart: () => Promise<void>;
  cleanup: () => Promise<void>;
}> {
  const configDir = tempDir("codeview-auth-config-");
  const projectRoot = tempDir("codeview-auth-project-");
  const previousConfigDir = process.env.CODEVIEW_CONFIG_DIR;
  const previousPassword = process.env.CODEVIEW_OWNER_PASSWORD;
  process.env.CODEVIEW_CONFIG_DIR = configDir;
  process.env.CODEVIEW_OWNER_PASSWORD = OWNER_PASSWORD;
  saveConfig({ projectRoot, port: 1 });
  let server = await startServer({ host: "127.0.0.1", port: 0 });
  const credentials = JSON.parse(
    fs.readFileSync(path.join(configDir, "oauth-credentials.json"), "utf8"),
  ) as Credentials;
  return {
    get server() {
      return server;
    },
    configDir,
    projectRoot,
    credentials,
    restart: async () => {
      const port = Number(new URL(server.url).port);
      await server.close();
      server = await startServer({ host: "127.0.0.1", port });
    },
    cleanup: async () => {
      await server.close();
      if (previousConfigDir === undefined) delete process.env.CODEVIEW_CONFIG_DIR;
      else process.env.CODEVIEW_CONFIG_DIR = previousConfigDir;
      if (previousPassword === undefined) delete process.env.CODEVIEW_OWNER_PASSWORD;
      else process.env.CODEVIEW_OWNER_PASSWORD = previousPassword;
      fs.rmSync(configDir, { recursive: true, force: true });
      fs.rmSync(projectRoot, { recursive: true, force: true });
    },
  };
}

async function authorize(
  baseUrl: string,
  resource: string,
  credentials: Credentials,
  options: {
    clientId?: string;
    redirectUri?: string;
    challenge?: string;
  } = {},
): Promise<{ accessToken: string; refreshToken: string }> {
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  const challenge = options.challenge ?? verifierChallenge(verifier);
  const clientId = options.clientId ?? CLIENT_ID;
  const redirectUri = options.redirectUri ?? REDIRECT_URIS[clientId]!;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: "codeview:read offline_access",
    resource,
  });
  const page = await fetch(`${baseUrl}/oauth/authorize?${params}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes(`src="./${clientId}.png"`));
  assert.match(html, /Read-only access/);
  assert.match(html, /data-offline="true"/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  const cancelHref = html.match(/href="([^"]+)">Cancel<\/a>/)?.[1];
  assert.ok(cancelHref);
  const denial = new URL(cancelHref.replaceAll("&amp;", "&"));
  assert.equal(denial.origin + denial.pathname, redirectUri);
  assert.equal(denial.searchParams.get("error"), "access_denied");
  assert.equal(denial.searchParams.get("state"), params.get("state"));
  assert.equal(denial.searchParams.get("iss"), baseUrl);
  assert.equal(denial.searchParams.has("code"), false);
  assert.doesNotMatch(html, /{{\w+}}/);
  for (const [name, value] of params) {
    assert.ok(html.includes(`name="${name}" value="${value}"`), `Missing consent field: ${name}`);
  }
  assert.match(html, new RegExp(`action="${baseUrl}/oauth/authorize"`));
  assert.ok(
    page.headers.get("content-security-policy")?.includes(`form-action ${new URL(baseUrl).origin}`),
  );
  assert.ok(page.headers.get("content-security-policy")?.includes(" https:;"));

  const consent = await fetch(`${baseUrl}/oauth/authorize`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      ...Object.fromEntries(params),
      password: credentials.ownerPassword,
    }),
    redirect: "manual",
  });
  assert.equal(consent.status, 302);
  const location = new URL(consent.headers.get("location")!);
  assert.equal(location.searchParams.get("state"), "test-state");
  const code = location.searchParams.get("code");
  assert.ok(code);

  const tokenResponse = await fetch(`${baseUrl}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: credentials.clients[clientId]!,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource,
    }),
  });
  assert.equal(tokenResponse.status, 200);
  const tokens = (await tokenResponse.json()) as {
    access_token: string;
    refresh_token: string;
    token_type: string;
    scope: string;
  };
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, "codeview:read offline_access");
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
}

test("OAuth discovery and MCP rejection are available before any tool execution", async () => {
  const ctx = await startIsolatedServer();
  try {
    const noToken = await fetch(ctx.server.url, { method: "POST", body: "not-json" });
    assert.equal(noToken.status, 401);
    assert.match(noToken.headers.get("www-authenticate") ?? "", /resource_metadata=/);

    const chatgptToolCall = await fetch(ctx.server.url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "ChatGPT/1.0" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "ping", arguments: {} },
      }),
    });
    assert.equal(chatgptToolCall.status, 200);
    const authResult = (await chatgptToolCall.json()) as {
      result: { isError: boolean; _meta: { "mcp/www_authenticate": string[] } };
    };
    assert.equal(authResult.result.isError, true);
    assert.match(authResult.result._meta["mcp/www_authenticate"][0]!, /error="invalid_token"/);

    const wrongToken = await fetch(ctx.server.url, {
      method: "GET",
      headers: { authorization: "Bearer unknown-token" },
    });
    assert.equal(wrongToken.status, 401);

    const resourceMetadata = await fetch(
      new URL("/.well-known/oauth-protected-resource", ctx.server.url),
    );
    assert.equal(resourceMetadata.status, 200);
    const resource = (await resourceMetadata.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    assert.equal(resource.resource, ctx.server.url);
    assert.deepEqual(resource.authorization_servers, [new URL(ctx.server.url).origin]);

    const authorizationMetadata = await fetch(
      new URL("/.well-known/oauth-authorization-server", ctx.server.url),
    );
    const metadata = (await authorizationMetadata.json()) as Record<string, unknown>;
    assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(metadata.grant_types_supported, ["authorization_code", "refresh_token"]);
  } finally {
    await ctx.cleanup();
  }
});

test("only the consent page's public assets are served from the auth directory", async () => {
  const ctx = await startIsolatedServer();
  try {
    for (const [file, type] of Object.entries({
      "logo.png": "image/png",
      "chatgpt.png": "image/png",
      "claude.png": "image/png",
      "gemini.png": "image/png",
      "oauth.css": "text/css",
      "zukunft.css": "text/css",
      "inter.woff2": "font/woff2",
      "bricolage-grotesque.woff2": "font/woff2",
      "jetbrains-mono.woff2": "font/woff2",
    })) {
      const response = await fetch(new URL("/oauth/" + file, ctx.server.url));
      assert.equal(response.status, 200, file);
      assert.equal(response.headers.get("content-type"), type);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
    for (const file of ["oauth.html", "oauth.ts", "oauth-credentials.json", "auth.sqlite"]) {
      assert.equal((await fetch(new URL("/oauth/" + file, ctx.server.url))).status, 404);
    }
  } finally {
    await ctx.cleanup();
  }
});

test("authorization code PKCE, refresh, and RFC 7009 revocation work", async () => {
  const ctx = await startIsolatedServer();
  try {
    const baseUrl = new URL(ctx.server.url).origin;
    const tokens = await authorize(baseUrl, ctx.server.url, ctx.credentials);
    const client = new Client({ name: "codeview-auth-test", version: "0.0.0" });
    let rawTools: Array<{ _meta?: Record<string, unknown>; securitySchemes?: unknown }> = [];
    const transport = new StreamableHTTPClientTransport(new URL(ctx.server.url), {
      requestInit: { headers: { authorization: `Bearer ${tokens.accessToken}` } },
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (typeof init?.body === "string" && init.body.includes('"tools/list"')) {
          const raw = await response.clone().text();
          let payload: {
            result: {
              tools: Array<{ _meta?: Record<string, unknown>; securitySchemes?: unknown }>;
            };
          };
          try {
            payload = JSON.parse(raw) as typeof payload;
          } catch {
            throw new Error(`Malformed tools/list response: ${raw.slice(-400)}`);
          }
          rawTools = payload.result.tools;
        }
        return response;
      },
    });
    try {
      await client.connect(transport);
      const toolList = await client.listTools();
      assert.ok(toolList.tools.length > 0);
      assert.ok(rawTools.length > 0);
      for (const tool of rawTools) {
        assert.ok(
          tool._meta?.securitySchemes,
          `Missing metadata; raw keys: ${JSON.stringify(Object.keys(tool))}`,
        );
        assert.ok(
          tool.securitySchemes,
          `Missing top-level schemes; raw keys: ${JSON.stringify(Object.keys(tool))}`,
        );
      }
      const ping = await client.callTool({ name: "ping", arguments: {} });
      assert.equal(ping.isError, undefined);
      assert.equal((ping.content as Array<{ type: string; text: string }>)[0]?.text, "pong");
    } finally {
      await transport.close().catch(() => {});
      await client.close().catch(() => {});
    }

    await ctx.restart();
    const resumedClient = new Client({ name: "codeview-auth-restart-test", version: "0.0.0" });
    const resumedTransport = new StreamableHTTPClientTransport(new URL(ctx.server.url), {
      requestInit: { headers: { authorization: `Bearer ${tokens.accessToken}` } },
    });
    try {
      await resumedClient.connect(resumedTransport);
      const ping = await resumedClient.callTool({ name: "ping", arguments: {} });
      assert.equal(ping.isError, undefined);
    } finally {
      await resumedTransport.close().catch(() => {});
      await resumedClient.close().catch(() => {});
    }

    const refresh = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: CLIENT_ID,
        client_secret: ctx.credentials.clients[CLIENT_ID]!,
        refresh_token: tokens.refreshToken,
        resource: ctx.server.url,
      }),
    });
    assert.equal(refresh.status, 200);
    const refreshed = (await refresh.json()) as { refresh_token: string; access_token: string };
    assert.equal(refreshed.refresh_token, tokens.refreshToken);
    assert.ok(refreshed.access_token);

    const revoke = await fetch(`${baseUrl}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: ctx.credentials.clients[CLIENT_ID]!,
        token: tokens.refreshToken,
      }),
    });
    assert.equal(revoke.status, 200);
    const deniedAfterRevoke = await fetch(ctx.server.url, {
      method: "POST",
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    });
    assert.equal(deniedAfterRevoke.status, 401);
  } finally {
    await ctx.cleanup();
  }
});

test("OAuth client status, revocation, and secret rotation are client-scoped", async () => {
  const ctx = await startIsolatedServer();
  try {
    const baseUrl = new URL(ctx.server.url).origin;
    const tokens = await authorize(baseUrl, ctx.server.url, ctx.credentials);
    const chatgptTokens = await authorize(baseUrl, ctx.server.url, ctx.credentials, {
      clientId: "chatgpt",
    });
    assert.equal(getOAuthClientStatus().find((client) => client.id === CLIENT_ID)?.connected, true);
    assert.equal(getOAuthClientStatus().find((client) => client.id === "chatgpt")?.connected, true);

    assert.equal(revokeOAuthClient(CLIENT_ID), true);
    assert.equal(
      getOAuthClientStatus().find((client) => client.id === CLIENT_ID)?.connected,
      false,
    );
    assert.equal(
      (
        await fetch(ctx.server.url, {
          headers: { authorization: `Bearer ${tokens.accessToken}` },
        })
      ).status,
      401,
    );
    assert.notEqual(
      (
        await fetch(ctx.server.url, {
          headers: { authorization: `Bearer ${chatgptTokens.accessToken}` },
        })
      ).status,
      401,
    );

    assert.equal(rotateOAuthClientSecret(CLIENT_ID), true);
    const rotated = JSON.parse(
      fs.readFileSync(path.join(ctx.configDir, "oauth-credentials.json"), "utf8"),
    ) as Credentials;
    assert.notEqual(rotated.clients[CLIENT_ID], ctx.credentials.clients[CLIENT_ID]);
    const afterRotation = await authorize(baseUrl, ctx.server.url, rotated);
    assert.ok(afterRotation.accessToken);
    assert.notEqual(
      (
        await fetch(ctx.server.url, {
          headers: { authorization: `Bearer ${chatgptTokens.accessToken}` },
        })
      ).status,
      401,
    );
    assert.equal(revokeOAuthClient("unknown"), false);
  } finally {
    await ctx.cleanup();
  }
});

test("redirect URI, resource, PKCE, expiry, and scope failures are rejected", async () => {
  const ctx = await startIsolatedServer();
  try {
    const baseUrl = new URL(ctx.server.url).origin;
    const invalidRedirect = new URL(`${baseUrl}/oauth/authorize`);
    invalidRedirect.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: `${REDIRECT_URIS[CLIENT_ID]}/extra`,
      response_type: "code",
      state: "state",
      code_challenge: "A".repeat(43),
      code_challenge_method: "S256",
      scope: "codeview:read",
      resource: ctx.server.url,
    }).toString();
    const redirectResponse = await fetch(invalidRedirect);
    assert.equal(redirectResponse.status, 400);

    const badResource = new URL(`${baseUrl}/oauth/authorize`);
    badResource.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URIS[CLIENT_ID]!,
      response_type: "code",
      state: "state",
      code_challenge: "A".repeat(43),
      code_challenge_method: "S256",
      scope: "codeview:read",
      resource: "https://other.example/mcp",
    }).toString();
    assert.equal((await fetch(badResource)).status, 400);

    const wrongPasswordAuthorizeUrl = new URL(`${baseUrl}/oauth/authorize`);
    wrongPasswordAuthorizeUrl.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URIS[CLIENT_ID]!,
      response_type: "code",
      state: "state",
      code_challenge: "A".repeat(43),
      code_challenge_method: "S256",
      scope: "codeview:read",
      resource: ctx.server.url,
    }).toString();
    const readOnly = await fetch(wrongPasswordAuthorizeUrl);
    assert.match(await readOnly.text(), /data-offline="false"/);
    const consentFields = Object.fromEntries(wrongPasswordAuthorizeUrl.searchParams);
    const badPassword = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...consentFields, password: "incorrect-password" }),
    });
    assert.equal(badPassword.status, 200);
    const retry = await badPassword.text();
    assert.match(retry, /incorrect/);
    assert.match(retry, /aria-invalid="true"/);
    assert.ok(!retry.includes("incorrect-password"));

    const consented = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        ...consentFields,
        password: ctx.credentials.ownerPassword,
      }),
      redirect: "manual",
    });
    assert.equal(consented.status, 302);
    const code = new URL(consented.headers.get("location")!).searchParams.get("code");
    assert.ok(code);
    const wrongVerifier = "z".repeat(43);
    const badPkce = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        client_secret: ctx.credentials.clients[CLIENT_ID]!,
        code,
        code_verifier: wrongVerifier,
        redirect_uri: REDIRECT_URIS[CLIENT_ID]!,
        resource: ctx.server.url,
      }),
    });
    assert.equal(badPkce.status, 400);

    const invalidClient = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        client_secret: "incorrect-client-secret",
        code: "fake-code",
        code_verifier: wrongVerifier,
        redirect_uri: REDIRECT_URIS[CLIENT_ID]!,
        resource: ctx.server.url,
      }),
    });
    assert.equal(invalidClient.status, 401);

    const expired = randomToken();
    getAuthDatabase()
      .prepare(
        "INSERT INTO auth_tokens (token_hash, client_id, token_type, issuer, scope, resource, expires_at) VALUES (?, ?, 'access', ?, ?, ?, ?)",
      )
      .run(
        hashToken(expired),
        CLIENT_ID,
        new URL(ctx.server.url).origin,
        "codeview:read",
        ctx.server.url,
        Date.now() - 1,
      );
    const expiredResponse = await fetch(ctx.server.url, {
      headers: { authorization: `Bearer ${expired}` },
    });
    assert.equal(expiredResponse.status, 401);

    const wrongAudience = randomToken();
    getAuthDatabase()
      .prepare(
        "INSERT INTO auth_tokens (token_hash, client_id, token_type, issuer, scope, resource, expires_at) VALUES (?, ?, 'access', ?, ?, ?, ?)",
      )
      .run(
        hashToken(wrongAudience),
        CLIENT_ID,
        new URL(ctx.server.url).origin,
        "codeview:read",
        "https://other.example/mcp",
        Date.now() + 60_000,
      );
    assert.equal(
      (
        await fetch(ctx.server.url, {
          headers: { authorization: `Bearer ${wrongAudience}` },
        })
      ).status,
      401,
    );

    const wrongIssuer = randomToken();
    getAuthDatabase()
      .prepare(
        "INSERT INTO auth_tokens (token_hash, client_id, token_type, issuer, scope, resource, expires_at) VALUES (?, ?, 'access', ?, ?, ?, ?)",
      )
      .run(
        hashToken(wrongIssuer),
        CLIENT_ID,
        "https://other.example",
        "codeview:read",
        ctx.server.url,
        Date.now() + 60_000,
      );
    assert.equal(
      (
        await fetch(ctx.server.url, {
          headers: { authorization: `Bearer ${wrongIssuer}` },
        })
      ).status,
      401,
    );

    const insufficient = randomToken();
    getAuthDatabase()
      .prepare(
        "INSERT INTO auth_tokens (token_hash, client_id, token_type, issuer, scope, resource, expires_at) VALUES (?, ?, 'access', ?, ?, ?, ?)",
      )
      .run(
        hashToken(insufficient),
        CLIENT_ID,
        new URL(ctx.server.url).origin,
        OFFLINE_SCOPE_ONLY,
        ctx.server.url,
        Date.now() + 60_000,
      );
    const insufficientResponse = await fetch(ctx.server.url, {
      headers: { authorization: `Bearer ${insufficient}` },
    });
    assert.equal(insufficientResponse.status, 403);
    assert.match(insufficientResponse.headers.get("www-authenticate") ?? "", /insufficient_scope/);
    const chatgptScopeFailure = await fetch(ctx.server.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${insufficient}`,
        "content-type": "application/json",
        "user-agent": "OpenAI ChatGPT",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "ping", arguments: {} },
      }),
    });
    assert.equal(chatgptScopeFailure.status, 200);
    const scopeFailureBody = (await chatgptScopeFailure.json()) as {
      result: { _meta: { "mcp/www_authenticate": string[] } };
    };
    assert.match(
      scopeFailureBody.result._meta["mcp/www_authenticate"][0]!,
      /error="insufficient_scope"/,
    );
  } finally {
    await ctx.cleanup();
  }
});

test("OAuth consent POST validates its submitted request without a browser session", async () => {
  const ctx = await startIsolatedServer();
  try {
    const tokens = await authorize(
      new URL(ctx.server.url).origin,
      ctx.server.url,
      ctx.credentials,
      {
        clientId: "gemini",
        redirectUri: "https://oauth-redirect.googleusercontent.com/r/another-user",
      },
    );
    assert.ok(tokens.accessToken);
    assert.ok(tokens.refreshToken);
  } finally {
    await ctx.cleanup();
  }
});

test("Gemini accepts Google-hosted callback IDs under the registered redirect prefix only", async () => {
  const ctx = await startIsolatedServer();
  try {
    const baseUrl = new URL(ctx.server.url).origin;
    const authorizeUrl = (redirectUri: string, clientId = "gemini", state = "state") => {
      const url = new URL(`${baseUrl}/oauth/authorize`);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        state,
        code_challenge: "A".repeat(43),
        code_challenge_method: "S256",
        scope: "codeview:read",
        resource: ctx.server.url,
      }).toString();
      return url;
    };

    assert.equal(
      (await fetch(authorizeUrl("https://oauth-redirect.googleusercontent.com/r/another-user")))
        .status,
      200,
    );
    assert.equal(
      (
        await fetch(
          authorizeUrl(
            "https://oauth-redirect.googleusercontent.com/r/another-user",
            "gemini",
            "s".repeat(2048),
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(
          authorizeUrl(
            "https://oauth-redirect.googleusercontent.com/r/another-user",
            "gemini",
            "s".repeat(4097),
          ),
        )
      ).status,
      400,
    );
    for (const [redirectUri, clientId] of [
      ["https://oauth-redirect.googleusercontent.com.evil.example/r/attacker", "gemini"],
      ["https://oauth-redirect.googleusercontent.com/other/attacker", "gemini"],
      [
        "https://oauth-redirect.googleusercontent.com/r/attacker?next=https://evil.example",
        "gemini",
      ],
      ["https://oauth-redirect.googleusercontent.com/r/another-user", "claude"],
    ]) {
      assert.equal((await fetch(authorizeUrl(redirectUri!, clientId!))).status, 400);
    }
  } finally {
    await ctx.cleanup();
  }
});

const OFFLINE_SCOPE_ONLY = "offline_access";

test("authenticated HTTP requests follow project changes and recover from invalid config", async () => {
  const ctx = await startIsolatedServer();
  const next = tempDir("codeview-next-");
  try {
    const { accessToken } = await authorize(
      new URL(ctx.server.url).origin,
      ctx.server.url,
      ctx.credentials,
    );
    const read = () =>
      fetch(ctx.server.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "read_file", arguments: { path: "example.txt" } },
        }),
        signal: AbortSignal.timeout(3000),
      });
    fs.writeFileSync(path.join(ctx.projectRoot, "example.txt"), "original project");
    fs.writeFileSync(path.join(next, "example.txt"), "next project");
    assert.match(await (await read()).text(), /original project/);
    fs.writeFileSync(path.join(ctx.configDir, "config.json"), "{");
    const unavailable = await read();
    assert.equal(unavailable.status, 503);
    assert.ok(!(await unavailable.text()).includes(ctx.configDir));
    saveConfig({ projectRoot: next, port: 1 });
    assert.match(await (await read()).text(), /next project/);
  } finally {
    await ctx.cleanup();
    fs.rmSync(next, { recursive: true, force: true });
  }
});
