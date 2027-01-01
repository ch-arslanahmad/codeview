import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = ["--import", "tsx", "src/cli.ts", "stdio"];

test("stdio keeps startup errors off stdout", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-stdio-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, args, {
    env: { ...process.env, CODEVIEW_CONFIG_DIR: dir },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /codeview init/);
});

test("stdio serves local tools without OAuth and keeps its startup project", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-stdio-"));
  const client = new Client({ name: "stdio-test", version: "1" });
  t.after(async () => {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const configure = (name: string) => {
    const projectRoot = path.join(dir, name);
    fs.mkdirSync(projectRoot);
    fs.writeFileSync(path.join(projectRoot, "example.txt"), name);
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ projectRoot, port: 1234 }));
  };
  configure("first");
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args,
      env: { CODEVIEW_CONFIG_DIR: dir },
    }),
  );
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);
  assert.ok(tools.every((tool) => !tool._meta?.securitySchemes));
  configure("second");
  const config = await client.callTool({ name: "config", arguments: {} });
  assert.match(JSON.stringify(config.content), /projectName: first/);
  const read = await client.callTool({ name: "read_file", arguments: { path: "example.txt" } });
  assert.match(JSON.stringify(read.content), /first/);
  assert.ok(!fs.existsSync(path.join(dir, "auth.sqlite")));
});
