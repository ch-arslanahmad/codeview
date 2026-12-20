import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { folderCompleter } from "../src/prompts.js";

test("folderCompleter completes sibling directories", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-comp-"));
  fs.mkdirSync(path.join(parent, "alpha"));
  fs.mkdirSync(path.join(parent, "alphabet"));
  fs.mkdirSync(path.join(parent, "beta"));
  const [hits] = folderCompleter(path.join(parent, "al"));
  assert.deepEqual(hits.sort(), ["alpha/", "alphabet/"]);
});

test("folderCompleter returns no hits for unknown partial", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-comp-"));
  fs.mkdirSync(path.join(parent, "alpha"));
  const [hits] = folderCompleter(path.join(parent, "zz"));
  assert.deepEqual(hits, []);
});

test("folderCompleter completes relative from current directory", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-comp-"));
  fs.mkdirSync(path.join(parent, "zeta"));
  const previous = process.cwd();
  process.chdir(parent);
  try {
    const [, partial] = folderCompleter("");
    assert.equal(partial, "");
    const [hits] = folderCompleter("ze");
    assert.deepEqual(hits, ["zeta/"]);
  } finally {
    process.chdir(previous);
  }
});
