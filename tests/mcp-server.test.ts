import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../src/server/mcp.js";
import { getConfigPath, saveConfig } from "../src/config.js";

function mkProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-mcp-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "hello.ts"), "export const hello = 'hi';\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\n");
  fs.writeFileSync(path.join(root, "ignored.txt"), "not filtered by Git ignore rules");
  return root;
}

test("MCP routes require a bearer token and publish protected-resource metadata", async () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-cfg-"));
  const projectRoot = mkProject();
  const prev = process.env.CODEVIEW_CONFIG_DIR;
  const prevPassword = process.env.CODEVIEW_OWNER_PASSWORD;
  process.env.CODEVIEW_CONFIG_DIR = configDir;
  process.env.CODEVIEW_OWNER_PASSWORD = "fake-test-owner-password";
  try {
    saveConfig({ projectRoot, port: 1 });
    const server = await startServer({ host: "127.0.0.1", port: 0 });
    try {
      const response = await fetch(server.url, { method: "GET" });
      assert.equal(response.status, 401);
      assert.match(response.headers.get("www-authenticate") ?? "", /resource_metadata=/);
      assert.doesNotMatch(await response.text(), /hello|ignored\.txt/);

      const metadata = await fetch(new URL("/.well-known/oauth-protected-resource", server.url));
      assert.equal(metadata.status, 200);
      assert.deepEqual(await metadata.json(), {
        resource: server.url,
        authorization_servers: [new URL(server.url).origin],
        scopes_supported: ["codeview:read", "offline_access"],
        bearer_methods_supported: ["header"],
      });

      const creds = JSON.parse(
        fs.readFileSync(path.join(configDir, "oauth-credentials.json"), "utf8"),
      ) as { ownerPassword: string; clients: Record<string, string> };
      assert.equal(creds.ownerPassword, "fake-test-owner-password");
      assert.ok(creds.clients.claude);
      assert.equal(fs.statSync(path.join(configDir, "oauth-credentials.json")).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(configDir, "auth.sqlite")).mode & 0o777, 0o600);
    } finally {
      await server.close();
    }
  } finally {
    if (prevPassword === undefined) delete process.env.CODEVIEW_OWNER_PASSWORD;
    else process.env.CODEVIEW_OWNER_PASSWORD = prevPassword;
    process.env.CODEVIEW_CONFIG_DIR = configDir;
    assert.ok(getConfigPath().includes(configDir));
    if (prev === undefined) delete process.env.CODEVIEW_CONFIG_DIR;
    else process.env.CODEVIEW_CONFIG_DIR = prev;
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});
