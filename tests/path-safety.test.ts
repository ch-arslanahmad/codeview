import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveSafePath, PathAccessError, normalizeRelativeInput } from "../src/security/path.js";

function mkRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "codeview-root-"));
}

test("rejects traversal and absolute paths", () => {
  mkRoot();
  assert.throws(
    () => normalizeRelativeInput("../x"),
    (e: unknown) => e instanceof PathAccessError && e.code === "OUT_OF_ROOT",
  );
  assert.throws(
    () => normalizeRelativeInput("/etc/passwd"),
    (e: unknown) => e instanceof PathAccessError && e.code === "OUT_OF_ROOT",
  );
  assert.throws(
    () => normalizeRelativeInput("C:\\Windows\\system32"),
    (e: unknown) => e instanceof PathAccessError && e.code === "OUT_OF_ROOT",
  );
});

test("rejects symlink escape", () => {
  const root = mkRoot();
  const outside = mkRoot();
  fs.writeFileSync(path.join(outside, "secret.txt"), "x");
  fs.symlinkSync(outside, path.join(root, "linked"));
  assert.throws(
    () => resolveSafePath(root, "linked/secret.txt"),
    (e: unknown) => e instanceof PathAccessError && /Symlink|outside/i.test(e.message),
  );
});

test("allows normal file inside root", () => {
  const root = mkRoot();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "a.txt"), "ok");
  const res = resolveSafePath(root, "src/a.txt");
  assert.equal(res.relPath, "src/a.txt");
  assert.ok(res.absPath.endsWith(path.join("src", "a.txt")));
});
