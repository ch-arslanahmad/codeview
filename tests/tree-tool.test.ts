import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { buildTree } from "../src/tools/tree.js";

function mkRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-tree-"));
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored.txt\nsecret.env\n");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "index.ts"), "export const x = 1;\n");
  fs.writeFileSync(path.join(root, "ignored.txt"), "nope");
  fs.writeFileSync(path.join(root, ".env"), "API_KEY=abc123");
  return root;
}

test("tree is filesystem-based and omits built-in denied entries", () => {
  const root = mkRoot();
  const res = buildTree(root, ".", { depth: 4, limit: 100 });
  assert.match(res.text, /src\//);
  assert.match(res.text, /index\.ts/);
  assert.match(res.text, /ignored\.txt/);
  assert.doesNotMatch(res.text, /\.env/);
  assert.equal(res.truncated, false);
});

test("tree truncates with metadata", () => {
  const root = mkRoot();
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(root, `f${i}.txt`), "x");
  const res = buildTree(root, ".", { depth: 1, limit: 3 });
  assert.equal(res.truncated, true);
  assert.match(res.text, /\[truncated\]/);
});

test("tree works on a non-Git project and skips build directories", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-tree-no-git-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.mkdirSync(path.join(root, "dist"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "src", "index.ts"), "export {};\n");
  fs.writeFileSync(path.join(root, "dist", "bundle.js"), "built");
  fs.writeFileSync(path.join(root, "node_modules", "package.js"), "dependency");

  const originalPath = process.env.PATH;
  process.env.PATH = "";
  try {
    const result = buildTree(root, ".", { depth: 4, limit: 100 });
    assert.match(result.text, /Project: codeview-tree-no-git-/);
    assert.doesNotMatch(result.text, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(result.text, /src\//);
    assert.match(result.text, /index\.ts/);
    assert.doesNotMatch(result.text, /dist|node_modules|bundle\.js|package\.js/);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});

test("tree applies .gitignore only inside a Git repository", () => {
  const root = mkRoot();
  const init = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);

  const result = buildTree(root, ".", { depth: 4, limit: 100 });
  assert.doesNotMatch(result.text, /ignored\.txt/);
});
