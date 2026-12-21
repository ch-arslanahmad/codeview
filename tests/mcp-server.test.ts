import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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

test("mcp server exposes ping and tree tools over HTTP", async () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-cfg-"));
  const projectRoot = mkProject();
  const prev = process.env.CODEVIEW_CONFIG_DIR;
  process.env.CODEVIEW_CONFIG_DIR = configDir;
  try {
    saveConfig({ projectRoot, port: 1 });
    const server = await startServer({ host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "test-client", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      const names = tools.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "config",
        "find_files",
        "heading",
        "list_dir",
        "ping",
        "read_file",
        "read_range",
        "search_symbol",
        "search_text",
        "tree",
      ]);
      assert.doesNotMatch(
        tools.tools.map((tool) => tool.description ?? "").join("\n"),
        new RegExp(projectRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      );

      const ping = await client.callTool({ name: "ping", arguments: {} });
      assert.equal(ping.isError, undefined);
      const pingContent = ping.content as Array<{ type: string; text: string }>;
      assert.equal(pingContent[0]?.text, "pong");

      const config = await client.callTool({ name: "config", arguments: {} });
      const configContent = config.content as Array<{ type: string; text: string }>;
      assert.match(configContent[0]?.text ?? "", /projectName: codeview-mcp-/);
      assert.doesNotMatch(
        configContent[0]?.text ?? "",
        new RegExp(projectRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      );

      const tree = await client.callTool({ name: "tree", arguments: { depth: 3, limit: 50 } });
      assert.equal(tree.isError, undefined);
      const treeContent = tree.content as Array<{ type: string; text: string }>;
      const text = treeContent[0]?.text ?? "";
      assert.match(text, /Project: codeview-mcp-/);
      assert.doesNotMatch(text, new RegExp(projectRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(text, /src\//);
      assert.match(text, /hello\.ts/);
      assert.match(text, /ignored\.txt/);
    } finally {
      await transport.close().catch(() => {});
      await client.close().catch(() => {});
      await server.close();
    }
  } finally {
    if (prev === undefined) delete process.env.CODEVIEW_CONFIG_DIR;
    else process.env.CODEVIEW_CONFIG_DIR = prev;
    // sanity: config path resolves
    process.env.CODEVIEW_CONFIG_DIR = configDir;
    assert.ok(getConfigPath().includes(configDir));
  }
});
