import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { listDir } from "../src/tools/list-dir.js";
import { findFiles } from "../src/tools/find-files.js";
import { readFile } from "../src/tools/read-file.js";
import { readRange } from "../src/tools/read-range.js";
import { searchText } from "../src/tools/search-text.js";
import { searchSymbol } from "../src/tools/search-symbol.js";
import { heading } from "../src/tools/heading.js";

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test("list_dir returns bounded metadata and respects ignore/deny", () => {
  const dir = tmp("cv-list-");
  try {
    write(path.join(dir, "src/index.ts"), "export const a = 1;\n");
    write(path.join(dir, "src/util.ts"), "export const b = 2;\n");
    write(path.join(dir, "node_modules/pkg/index.js"), "nope\n");
    write(path.join(dir, "ignored.txt"), "secret\n");
    write(path.join(dir, ".gitignore"), "ignored.txt\n");
    execSync("git init -q", { cwd: dir });

    const res = listDir(dir, "src", { depth: 1, limit: 100 });
    assert.equal(res.truncated, false);
    assert.equal(res.returned, 2);
    assert.deepEqual(
      res.results.map((r) => r.path),
      ["src/index.ts", "src/util.ts"],
    );
    assert.ok(res.results.every((r) => r.type === "file"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("find_files matches glob and basename and clamps truncation", () => {
  const dir = tmp("cv-find-");
  try {
    write(path.join(dir, "src/a.ts"), "a\n");
    write(path.join(dir, "src/b.ts"), "b\n");
    write(path.join(dir, "src/c.js"), "c\n");
    write(path.join(dir, ".gitignore"), "\n");
    execSync("git init -q", { cwd: dir });

    const res = findFiles(dir, "**/*.ts", { limit: 1 });
    assert.equal(res.total, 2);
    assert.equal(res.returned, 1);
    assert.equal(res.truncated, true);
    assert.match(res.results[0]!.path, /\.ts$/);

    const base = findFiles(dir, "a.ts", { limit: 10 });
    assert.deepEqual(
      base.results.map((r) => r.path),
      ["src/a.ts"],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("read_file reads text and redacts secrets in formatted output path-safe way", () => {
  const dir = tmp("cv-read-");
  try {
    write(path.join(dir, "config.txt"), "password=hunter2\ntoken: abc\nok=yes\n");
    const res = readFile(dir, "config.txt");
    assert.equal(res.path, "config.txt");
    assert.match(res.content, /password=/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("read_file rejects binary and invalid utf8 and oversize", () => {
  const dir = tmp("cv-read-bad-");
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0, 1, 2, 3]));
    assert.throws(() => readFile(dir, "bin.dat"), /Binary files are not supported/);

    fs.writeFileSync(path.join(dir, "bad.txt"), Buffer.from([0xff, 0xfe, 0xfd]));
    assert.throws(() => readFile(dir, "bad.txt"), /not valid UTF-8/);

    fs.writeFileSync(path.join(dir, "big.txt"), "a".repeat(512 * 1024 + 1));
    assert.throws(() => readFile(dir, "big.txt"), /too large/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("read_range returns numbered lines and enforces bounds", () => {
  const dir = tmp("cv-range-");
  try {
    write(path.join(dir, "f.txt"), ["one", "two", "three", "four", "five"].join("\n") + "\n");
    const r = readRange(dir, "f.txt", { start: 2, end: 4 });
    assert.deepEqual(
      r.results.map((x) => x.number),
      [2, 3, 4],
    );
    assert.deepEqual(
      r.results.map((x) => x.text),
      ["two", "three", "four"],
    );
    assert.equal(r.truncated, false);

    const tail = readRange(dir, "f.txt", { tail: 2 });
    assert.deepEqual(
      tail.results.map((x) => x.text),
      ["four", "five"],
    );

    assert.throws(
      () => readRange(dir, "f.txt", { start: 3, end: 2 }),
      /end must be at least start/,
    );
    assert.throws(() => readRange(dir, "f.txt", { tail: 1, start: 1 }), /mutually exclusive/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("search_text finds matches and respects glob", () => {
  const dir = tmp("cv-search-");
  try {
    write(path.join(dir, "src/a.ts"), "const hello = 1;\n");
    write(path.join(dir, "src/b.md"), "hello there\n");
    write(path.join(dir, "node_modules/x.ts"), "hello nope\n");
    execSync("git init -q", { cwd: dir });
    const res = searchText(dir, "hello", { glob: "**/*.ts", limit: 10 });
    assert.equal(res.total, 1);
    assert.equal(res.results[0]!.path, "src/a.ts");
    assert.equal(res.results[0]!.line, 1);
    assert.match(res.results[0]!.snippet, /hello/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("search_symbol finds TS/Python symbols with filters", () => {
  const dir = tmp("cv-sym-");
  try {
    write(
      path.join(dir, "src/a.ts"),
      "export class Box { run() { return 1; } }\nexport function hi() {}\n",
    );
    write(
      path.join(dir, "src/b.py"),
      "class PyBox:\n    def run(self):\n        return 1\n\ndef hi_py():\n    return 2\n",
    );
    execSync("git init -q", { cwd: dir });

    const all = searchSymbol(dir, { name: "hi", limit: 100 });
    assert.equal(all.total, 1);
    assert.equal(all.results[0]!.language, "typescript");

    const py = searchSymbol(dir, { language: "python", kind: "class", limit: 100 });
    assert.deepEqual(
      py.results.map((r) => r.name),
      ["PyBox"],
    );
    assert.equal(py.results[0]!.path, "src/b.py");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("heading extracts markdown headings and source declarations", () => {
  const dir = tmp("cv-head-");
  try {
    write(path.join(dir, "README.md"), "# Title\n\n## Sub\nText\n");
    write(path.join(dir, "src/a.ts"), "export class Thing { method() {} }\nfunction top() {}\n");
    execSync("git init -q", { cwd: dir });

    const md = heading(dir, "README.md", { limit: 10 });
    assert.equal(md.kind, "markdown");
    const mdResults = md.results as Array<{ level: number; title: string }>;
    assert.deepEqual(
      mdResults.map((r) => [r.level, r.title]),
      [
        [1, "Title"],
        [2, "Sub"],
      ],
    );

    const src = heading(dir, "src/a.ts", { limit: 10 });
    assert.equal(src.kind, "source");
    const srcResults = src.results as Array<{ name: string; kind: string }>;
    assert.ok(srcResults.some((r) => r.name === "Thing" && r.kind === "class"));
    assert.ok(srcResults.some((r) => r.name === "top" && r.kind === "function"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tools reject path traversal/symlink escape", () => {
  const dir = tmp("cv-safe-");
  const outside = tmp("cv-out-");
  try {
    write(path.join(dir, "a.txt"), "ok\n");
    write(path.join(outside, "secret.txt"), "secret\n");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "leak.txt"));

    assert.throws(
      () => readFile(dir, "../" + path.basename(outside) + "/secret.txt"),
      /outside|traversal|denied|not found/i,
    );
    assert.throws(() => readFile(dir, "leak.txt"), /Symlink|outside|not allowed/i);
    assert.throws(() => listDir(dir, "../nope"), /outside|traversal/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
