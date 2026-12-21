import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isIgnored } from "../security/ignore.js";
import { isDeniedName, isWithinRoot } from "../security/path.js";
import { DEFAULTS, LIMITS, clampLimit, walkSafe, type ListResult } from "./common.js";

export type SearchSymbolOptions = {
  name?: string;
  kind?: string;
  language?: string;
  limit?: number;
};

export type SearchSymbolEntry = {
  path: string;
  name: string;
  kind: string;
  language: string;
  line: number;
  parent: string | null;
};

const SUPPORTED_LANGUAGES = new Set(["typescript", "tsx", "python"]);
const SUPPORTED_EXT = new Set([".ts", ".tsx", ".py", ".mts", ".cts"]);

function normalizeLanguage(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "") return undefined;
  if (!SUPPORTED_LANGUAGES.has(v)) {
    throw new Error(`Unsupported language "${value}". Supported: TypeScript, TSX, Python.`);
  }
  return v;
}

function languageForFile(relPath: string): string | null {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "typescript";
  if (ext === ".tsx") return "tsx";
  if (ext === ".py") return "python";
  return null;
}

function languageMatchesFilter(fileLang: string, filter: string | undefined): boolean {
  if (!filter) return true;
  return fileLang === filter;
}

function tagLanguageToFilterValue(tagLang: string | undefined, relPath: string): string | null {
  // Prefer our file-based mapping for tsx disambiguation.
  const byExt = languageForFile(relPath);
  if (byExt) return byExt;
  const v = (tagLang ?? "").toLowerCase();
  if (v === "typescript") return "typescript";
  if (v === "python") return "python";
  if (v === "tsx") return "tsx";
  return null;
}

export function searchSymbol(
  root: string,
  options: SearchSymbolOptions = {},
): ListResult<SearchSymbolEntry> {
  const rootAbs = fs.realpathSync(path.resolve(root));
  const limit = clampLimit(options.limit, DEFAULTS.searchSymbolLimit);
  const nameFilter =
    typeof options.name === "string" && options.name.trim() !== "" ? options.name : undefined;
  const kindFilter =
    typeof options.kind === "string" && options.kind.trim() !== "" ? options.kind : undefined;
  const langFilter = normalizeLanguage(options.language);

  // Collect candidate files.
  const { entries, truncated: walkTruncated } = walkSafe(rootAbs, rootAbs, ".", {
    maxDepth: LIMITS.maxDepth,
    includeDirs: false,
    includeFiles: true,
  });

  const files = entries
    .filter((e) => SUPPORTED_EXT.has(path.extname(e.name).toLowerCase()))
    .filter((e) => {
      const l = languageForFile(e.rel);
      return l ? languageMatchesFilter(l, langFilter) : false;
    })
    .map((e) => e.rel);

  if (files.length === 0) {
    return { results: [], truncated: walkTruncated, total: 0, returned: 0 };
  }

  // Run ctags. Use -L - to pass file list via stdin (NUL not supported for -L; newlines ok for our paths).
  let res;
  try {
    res = spawnSync("ctags", ["--output-format=json", "--fields=+nKZ", "-L", "-", "-f", "-"], {
      cwd: rootAbs,
      encoding: "utf8",
      input: files.join("\n") + "\n",
      maxBuffer: LIMITS.maxSubprocessOutput,
      timeout: 30_000,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new Error("Universal Ctags (ctags) is required for search_symbol but was not found.");
    }
    throw err;
  }
  if (res.error) {
    if ((res.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Universal Ctags (ctags) is required for search_symbol but was not found.");
    }
    throw new Error(`search_symbol failed: ${res.error.message}`);
  }
  // ctags may exit non-zero on some parse issues but still emit tags; fail only when no output and error.
  const stdout = res.stdout ?? "";
  if (res.status !== 0 && stdout.trim() === "") {
    const err = (res.stderr || "").trim() || `ctags exited with ${String(res.status)}`;
    throw new Error(`search_symbol failed: ${err}`);
  }

  const results: SearchSymbolEntry[] = [];
  let total = 0;
  let truncated = walkTruncated;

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
    const rel = String(typeof rec.path === "string" ? rec.path : "")
      .replaceAll("\\", "/")
      .replace(/^\.\//, "");
    const name = typeof rec.name === "string" ? rec.name : "";
    const kind = typeof rec.kind === "string" ? rec.kind : "";
    const lineNum = typeof rec.line === "number" ? rec.line : Number(rec.line ?? 0);
    const tagLang = typeof rec.language === "string" ? rec.language : undefined;
    if (!rel || !name || !kind || !Number.isFinite(lineNum) || lineNum < 1) continue;
    if (rel.split("/").some((seg) => isDeniedName(seg))) continue;

    const lang = tagLanguageToFilterValue(tagLang, rel);
    if (!lang) continue;
    if (!languageMatchesFilter(lang, langFilter)) continue;
    if (nameFilter && name !== nameFilter) continue;
    if (kindFilter && kind !== kindFilter) continue;

    // Safety re-check
    const abs = path.resolve(rootAbs, rel);
    try {
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      const real = fs.realpathSync(abs);
      if (!isWithinRoot(rootAbs, real)) continue;
    } catch {
      continue;
    }
    if (isIgnored(rootAbs, rel)) continue;

    total++;
    if (results.length < limit) {
      results.push({
        path: rel,
        name,
        kind,
        language: lang,
        line: lineNum,
        parent: typeof rec.scope === "string" && rec.scope ? rec.scope : null,
      });
    } else {
      truncated = true;
    }
  }

  // Stable sort.
  results.sort((a, b) => {
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    if (a.line !== b.line) return a.line - b.line;
    if (a.name !== b.name) return a.name.localeCompare(b.name);
    return a.kind.localeCompare(b.kind);
  });

  return { results, truncated, total, returned: results.length };
}

export function formatSearchSymbol(result: ListResult<SearchSymbolEntry>): string {
  return JSON.stringify(result, null, 2);
}
