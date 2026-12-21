import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isIgnored } from "../security/ignore.js";
import { resolveSafePath } from "../security/path.js";
import { DEFAULTS, LIMITS, clampLimit, readTextFileBounded, type ListResult } from "./common.js";

export type HeadingOptions = { limit?: number };

export type HeadingMarkdownEntry = { path: string; level: number; title: string; line: number };
export type HeadingDeclarationEntry = {
  path: string;
  name: string;
  kind: string;
  line: number;
  parent: string | null;
};
export type HeadingEntry = HeadingMarkdownEntry | HeadingDeclarationEntry;

export type HeadingResult = ListResult<HeadingEntry> & { kind: "markdown" | "source" };

const SOURCE_EXT = new Set([".ts", ".tsx", ".py", ".mts", ".cts"]);

function parseMarkdownHeadings(content: string, relPath: string): HeadingMarkdownEntry[] {
  const lines = content.split(/\r?\n/);
  const results: HeadingMarkdownEntry[] = [];
  let inFence = false;
  let fenceChar = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = line.match(/^(```+|~~~+)/);
    if (fence) {
      const ch = fence[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    const level = m[1]!.length;
    const title = m[2]!.trim();
    if (!title) continue;
    results.push({ path: relPath, level, title, line: i + 1 });
  }
  return results;
}

function languageForFile(relPath: string): string | null {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "typescript";
  if (ext === ".tsx") return "tsx";
  if (ext === ".py") return "python";
  return null;
}

function parseSourceDeclarations(rootAbs: string, relPath: string): HeadingDeclarationEntry[] {
  // Use ctags for supported source declarations (classes, methods, functions).
  let res;
  try {
    res = spawnSync("ctags", ["--output-format=json", "--fields=+nKZ", "-f", "-", relPath], {
      cwd: rootAbs,
      encoding: "utf8",
      maxBuffer: LIMITS.maxSubprocessOutput,
      timeout: 15_000,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new Error(
        "Universal Ctags (ctags) is required for heading on source files but was not found.",
      );
    }
    throw err;
  }
  if (res.error) {
    if ((res.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        "Universal Ctags (ctags) is required for heading on source files but was not found.",
      );
    }
    throw new Error(`heading failed: ${res.error.message}`);
  }
  const stdout = res.stdout ?? "";
  if (res.status !== 0 && stdout.trim() === "") {
    const err = (res.stderr || "").trim() || `ctags exited with ${String(res.status)}`;
    throw new Error(`heading failed: ${err}`);
  }

  const allowedKinds = new Set(["class", "method", "function"]);
  const out: HeadingDeclarationEntry[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let tag: unknown;
    try {
      tag = JSON.parse(line);
    } catch {
      continue;
    }
    if (!tag || typeof tag !== "object") continue;
    const rec = tag as Record<string, unknown>;
    if (rec._type !== "tag") continue;
    const kind = typeof rec.kind === "string" ? rec.kind : "";
    if (!allowedKinds.has(kind)) continue;
    const name = typeof rec.name === "string" ? rec.name : "";
    const lineNum = typeof rec.line === "number" ? rec.line : Number(rec.line ?? 0);
    if (!name || !Number.isFinite(lineNum) || lineNum < 1) continue;
    out.push({
      path: relPath,
      name,
      kind,
      line: lineNum,
      parent: typeof rec.scope === "string" && rec.scope ? rec.scope : null,
    });
  }
  out.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
  return out;
}

export function heading(
  root: string,
  inputPath: string,
  options: HeadingOptions = {},
): HeadingResult {
  if (typeof inputPath !== "string" || inputPath.trim() === "") {
    throw new Error("path is required.");
  }
  const rootAbs = fs.realpathSync(path.resolve(root));
  const target = resolveSafePath(rootAbs, inputPath);
  const st = fs.statSync(target.absPath);
  if (!st.isFile()) {
    throw new Error("heading path must be a file.");
  }
  if (target.relPath !== "." && isIgnored(rootAbs, target.relPath)) {
    throw new Error("Path is excluded by ignore rules.");
  }
  // realpath/symlink safety already handled by resolveSafePath.
  const limit = clampLimit(options.limit, DEFAULTS.headingLimit);
  const ext = path.extname(target.relPath).toLowerCase();

  if (ext === ".md" || ext === ".markdown") {
    const content = readTextFileBounded(target.absPath, target.relPath);
    const all = parseMarkdownHeadings(content, target.relPath);
    const total = all.length;
    const truncated = total > limit;
    const results = all.slice(0, limit);
    return { kind: "markdown", results, truncated, total, returned: results.length };
  }

  if (SOURCE_EXT.has(ext)) {
    // Ensure file is readable/utf8/bounded (and not binary) before shelling out.
    readTextFileBounded(target.absPath, target.relPath);
    const lang = languageForFile(target.relPath);
    if (!lang) {
      throw new Error(
        "heading supports Markdown files and source declarations for TypeScript, TSX, and Python.",
      );
    }
    const all = parseSourceDeclarations(rootAbs, target.relPath);
    const total = all.length;
    const truncated = total > limit;
    const results = all.slice(0, limit);
    return { kind: "source", results, truncated, total, returned: results.length };
  }

  throw new Error(
    "heading supports Markdown files (.md/.markdown) and source declarations for TypeScript, TSX, and Python.",
  );
}

export function formatHeading(result: HeadingResult): string {
  return JSON.stringify(result, null, 2);
}
