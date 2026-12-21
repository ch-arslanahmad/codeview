import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Envelope } from "../src/envelope.js";
import type { InitData } from "../src/commands/init.js";

function runCli(args: string[], env: Record<string, string> = {}) {
  const configDir =
    env.CODEVIEW_CONFIG_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  return spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", CODEVIEW_CONFIG_DIR: configDir, ...env },
  });
}

test("init configures current directory by default and writes config", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const res = runCli(["init", "--json", "--no-install"], { CODEVIEW_CONFIG_DIR: configDir });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Envelope<InitData>;
  assert.equal(parsed.command, "init");
  assert.equal(parsed.status, 200);
  assert.equal(parsed.data.configured, true);
  assert.equal(parsed.data.configPath, path.join(configDir, "config.json"));
  // config file exists
  const saved = JSON.parse(fs.readFileSync(path.join(configDir, "config.json"), "utf8")) as {
    projectRoot: string;
    port: number;
  };
  assert.equal(saved.port, 17860);
  assert.equal(typeof saved.projectRoot, "string");
});

test("init with explicit path selects that project", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-proj-"));
  const res = runCli(["init", projectDir, "--json", "--no-install"], {
    CODEVIEW_CONFIG_DIR: configDir,
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Envelope<InitData>;
  assert.equal(parsed.data.projectRoot, projectDir);
  const saved = JSON.parse(fs.readFileSync(path.join(configDir, "config.json"), "utf8")) as {
    projectRoot: string;
  };
  assert.equal(saved.projectRoot, projectDir);
});

test("init with dot uses current directory", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-proj-"));
  const cli = path.join(process.cwd(), "src/cli.ts");
  const tsx = path.join(process.cwd(), "node_modules", "tsx", "dist", "esm", "index.mjs");
  const res = spawnSync(
    process.execPath,
    ["--import", tsx, cli, "init", ".", "--json", "--no-install"],
    {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", CODEVIEW_CONFIG_DIR: configDir },
    },
  );
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Envelope<InitData>;
  // Resolve both sides to handle /tmp -> /private/tmp or symlinked tmp dirs.
  assert.equal(fs.realpathSync(parsed.data.projectRoot ?? ""), fs.realpathSync(projectDir));
});

test("init reconfigures when run again with different path", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const a = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-proj-a-"));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-proj-b-"));
  let res = runCli(["init", a, "--json", "--no-install"], { CODEVIEW_CONFIG_DIR: configDir });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  res = runCli(["init", b, "--json", "--no-install"], { CODEVIEW_CONFIG_DIR: configDir });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const parsed = JSON.parse(res.stdout) as Envelope<InitData>;
  assert.equal(parsed.data.projectRoot, b);
  const saved = JSON.parse(fs.readFileSync(path.join(configDir, "config.json"), "utf8")) as {
    projectRoot: string;
  };
  assert.equal(saved.projectRoot, b);
});

test("init fails for missing project path", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const res = runCli(["init", "/nope/does-not-exist", "--json", "--no-install"], {
    CODEVIEW_CONFIG_DIR: configDir,
  });
  assert.equal(res.status, 1);
  const parsed = JSON.parse(res.stdout) as Envelope<InitData>;
  assert.equal(parsed.data.ok, false);
  assert.equal(parsed.data.configured, false);
});
