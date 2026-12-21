import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isIgnored } from "../security/ignore.js";
import { isDeniedName, isWithinRoot } from "../security/path.js";
import {
  DEFAULTS,
  LIMITS,
  clampContext,
  clampLimit,
  matchGlob,
  type ListResult,
} from "./common.js";

export type SearchTextOptions = { glob?: string; context?: number; limit?: number };
export type SearchTextEntry = { path: string; line: number; snippet: string };

function rgArgs(query: string, context: number): string[] {
  // --json for structured parsing; --no-mmap stable; --color never; -n line numbers.
  const args = [
    "--json",
    "--no-mmap",
    "--color",
    "never",
    "--line-number",
    "--max-filesize",
    "512K",
  ];
  if (context > 0) args.push("-C", String(context));
  // basic fixed-ish behavior? No: query is plain text search by rg default regex; PROMPT says "query".
  // Use --fixed-strings? No; not specified. Keep as regex but handle invalid regex errors.
  args.push("--", query, ".");
  return args;
}

function isRgUnavailable(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export function searchText(
  root: string,
  query: string,
  options: SearchTextOptions = {},
): ListResult<SearchTextEntry> {
  if (typeof query !== "string" || query.trim() === "") {
    throw new Error("query is required.");
  }
  const rootAbs = fs.realpathSync(path.resolve(root));
  const context = clampContext(options.context);
  const limit = clampLimit(options.limit, DEFAULTS.searchTextLimit);
  const glob =
    typeof options.glob === "string" && options.glob.trim() !== "" ? options.glob : undefined;

  let res;
  try {
    res = spawnSync("rg", rgArgs(query, context), {
      cwd: rootAbs,
      encoding: "utf8",
      maxBuffer: LIMITS.maxSubprocessOutput,
      timeout: 20_000,
    });
  } catch (err) {
    if (isRgUnavailable(err)) {
      throw new Error("ripgrep (rg) is required for search_text but was not found.");
    }
    throw err;
  }
  if (res.error) {
    if ((res.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("ripgrep (rg) is required for search_text but was not found.");
    }
    throw new Error(`search_text failed: ${res.error.message}`);
  }
  // rg exit codes: 0 matches, 1 no matches, 2 error
  if (res.status === 1) {
    return { results: [], truncated: false, total: 0, returned: 0 };
  }
  if (res.status !== 0) {
    const err = (res.stderr || "").trim() || `rg exited with ${String(res.status)}`;
    throw new Error(`search_text failed: ${err}`);
  }

  const results: SearchTextEntry[] = [];
  let total = 0;
  let truncated = false;

  // Parse rg --json lines.
  const lines = res.stdout.split("\n").filter(Boolean);
  for (const line of lines) {
    let evt: unknown;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (!evt || typeof evt !== "object") continue;
    const rec = evt as { type?: unknown; data?: unknown };
    if (rec.type !== "match" || !rec.data || typeof rec.data !== "object") continue;
    const data = rec.data as {
      path?: { text?: unknown };
      line_number?: unknown;
      lines?: { text?: unknown };
    };
    const rawPath = typeof data.path?.text === "string" ? data.path.text : undefined;
    const lineNumber = typeof data.line_number === "number" ? data.line_number : undefined;
    const linesText = typeof data.lines?.text === "string" ? data.lines.text : undefined;
    if (!rawPath || typeof lineNumber !== "number" || typeof linesText !== "string") continue;

    // Normalize to project-relative.
    const rel = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
    if (rel.split("/").some((seg) => isDeniedName(seg))) continue;
    if (glob && !matchGlob(glob, rel)) continue;

    // Safety checks: ensure within root and not ignored.
    let abs: string;
    let real: string;
    try {
      abs = path.resolve(rootAbs, rel);
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      real = fs.realpathSync(abs);
    } catch {
      continue;
    }
    if (!isWithinRoot(rootAbs, real)) continue;
    if (isIgnored(rootAbs, rel)) continue;

    // Binary/UTF-8 guard on snippet context is not needed; rg matched text. But guard the file?
    // We'll skip files that are binary by checking bytes quickly for NUL.
    try {
      const fd = fs.openSync(real, "r");
      try {
        const buf = Buffer.alloc(512);
        const n = fs.readSync(fd, buf, 0, 512, 0);
        if (buf.subarray(0, n).includes(0)) continue;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }

    // Build snippet. Include bounded context lines when requested.
    let snippet = linesText.replace(/\r?\n$/, "");
    if (context > 0) {
      try {
        const content = fs.readFileSync(real);
        if (!content.subarray(0, Math.min(content.length, 8192)).includes(0)) {
          const text = new TextDecoder("utf-8", { fatal: false }).decode(content);
          const fileLines = text.split(/\r?\n/);
          const from = Math.max(1, lineNumber - context);
          const to = Math.min(fileLines.length, lineNumber + context);
          const parts: string[] = [];
          for (let n = from; n <= to; n++) {
            parts.push(`${n}: ${fileLines[n - 1] ?? ""}`);
          }
          snippet = parts.join("\n");
        }
      } catch {
        // fall back to match line
      }
    }

    total++;
    if (results.length < limit) {
      results.push({ path: rel, line: lineNumber, snippet });
    } else {
      truncated = true;
      // don't break; we need total? total counts all matches (including beyond limit) up to scan.
      // But keep scanning can be expensive; we already have cap from rg? no.
      // We'll keep counting but can be bounded by subprocess output; reasonable.
    }
  }

  // If output was truncated by maxBuffer, spawnSync throws; we handled. Also mark truncated.
  return { results, truncated, total, returned: results.length };
}

export function formatSearchText(result: ListResult<SearchTextEntry>, query: string): string {
  return JSON.stringify({ query, ...result }, null, 2);
}
