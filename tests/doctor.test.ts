import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Envelope } from "../src/envelope.js";
import type { DoctorData } from "../src/commands/doctor.js";

function runCli(args: string[], env: Record<string, string> = {}) {
  const configDir =
    env.CODEVIEW_CONFIG_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  return spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", CODEVIEW_CONFIG_DIR: configDir, ...env },
  });
}

test("doctor prints structured human-readable output by default", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const res = runCli(["doctor"], { CODEVIEW_CONFIG_DIR: configDir });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /codeview doctor/);
  assert.match(res.stdout, /Status\s+Setup needed/);
  assert.match(res.stdout, /No project folder configured/);
  assert.match(res.stdout, /✔ node/);
  assert.match(res.stdout, /✖ project/);
  assert.match(res.stdout, /TIP · Setup/);
  assert.doesNotMatch(res.stdout.trimStart(), /^\{/);
});

test("doctor returns JSON envelope with --json", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const res = runCli(["doctor", "--json"], { CODEVIEW_CONFIG_DIR: configDir });
  assert.equal(res.status, 1);
  const parsed = JSON.parse(res.stdout) as Envelope<DoctorData>;
  assert.equal(parsed.schema, "codeview/v1");
  assert.equal(parsed.command, "doctor");
  assert.equal(parsed.status, 200);
  assert.equal(parsed.data.ok, false);
  assert.equal(parsed.data.configured, false);
  assert.equal(parsed.data.projectRoot, null);
  assert.equal(parsed.data.configPath, path.join(configDir, "config.json"));
  assert.equal(
    parsed.data.checks.some((c) => c.name === "project" && c.ok === false),
    true,
  );
});

test("doctor reports configured project when config exists", () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-test-"));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-proj-"));
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "config.json"),
    JSON.stringify({ projectRoot: projectDir, port: 17860 }),
  );
  const res = runCli(["doctor", "--json"], { CODEVIEW_CONFIG_DIR: configDir });
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout) as Envelope<DoctorData>;
  assert.equal(parsed.data.ok, true);
  assert.equal(parsed.data.configured, true);
  assert.equal(parsed.data.projectRoot, projectDir);
});
