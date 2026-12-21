import fs from "node:fs";
import path from "node:path";
import { isDeniedName, isWithinRoot, resolveSafePath } from "../security/path.js";
import { filterIgnoredPaths, isIgnored } from "../security/ignore.js";
import { PathAccessError } from "../security/path.js";

export const DEFAULTS = {
  treeDepth: 1,
  treeLimit: 100,
  listDirDepth: 1,
  listDirLimit: 100,
  findFilesLimit: 100,
  searchTextContext: 0,
  searchTextLimit: 50,
  searchSymbolLimit: 100,
  headingLimit: 100,
} as const;

export const LIMITS = {
  maxDepth: 12,
  maxLimit: 1000,
  maxDiscoveredFiles: 10_000,
  maxReadableBytes: 512 * 1024,
  maxRangeLines: 200,
  maxSearchContext: 5,
  maxSubprocessOutput: 8 * 1024 * 1024,
} as const;

export type ListResult<T> = {
  results: T[];
  truncated: boolean;
  total: number;
  returned: number;
};

export function clampInt(value: number | undefined, def: number, min: number, max: number): number {
  if (value === undefined) return def;
  if (!Number.isFinite(value)) throw new Error(`Expected a finite integer, got ${String(value)}`);
  const v = Math.trunc(value);
  if (v !== value) throw new Error(`Expected an integer, got ${String(value)}`);
  if (v < min || v > max) throw new Error(`Expected value between ${min} and ${max}, got ${v}`);
  return v;
}

export function clampLimit(value: number | undefined, def: number): number {
  return clampInt(value, def, 1, LIMITS.maxLimit);
}

export function clampDepth(value: number | undefined, def: number): number {
  return clampInt(value, def, 0, LIMITS.maxDepth);
}

export function clampContext(value: number | undefined): number {
  if (value === undefined) return DEFAULTS.searchTextContext;
  if (!Number.isFinite(value))
    throw new Error(`Expected a finite integer context, got ${String(value)}`);
  const v = Math.trunc(value);
  if (v !== value) throw new Error(`Expected an integer context, got ${String(value)}`);
  if (v < 0 || v > LIMITS.maxSearchContext) {
    throw new Error(`Context must be between 0 and ${LIMITS.maxSearchContext}, got ${v}`);
  }
  return v;
}

export function normalizeRel(rootAbs: string, absPath: string): string {
  const rel = path.relative(rootAbs, absPath).replaceAll("\\", "/");
  return rel === "" ? "." : rel;
}

export function ensureInsideRoot(rootAbs: string, absPath: string): void {
  const real = fs.realpathSync(absPath);
  if (!isWithinRoot(rootAbs, real)) {
    throw new PathAccessError("OUT_OF_ROOT", "Path resolves outside the configured project root.");
  }
}

export type WalkEntry = {
  abs: string;
  rel: string;
  name: string;
  isDir: boolean;
  depth: number; // relative to walk start
};

export type WalkOptions = {
  maxDepth: number;
  includeDirs?: boolean;
  includeFiles?: boolean;
};

/**
 * Walks a directory safely. Skips denied names, symlinks, and git-ignored paths.
 * Returns {entries, truncated, discovered}. Discovery is capped at maxDiscoveredFiles.
 */
export function walkSafe(
  rootAbs: string,
  startAbs: string,
  startRel: string,
  options: WalkOptions,
): { entries: WalkEntry[]; truncated: boolean; discovered: number } {
  const includeDirs = options.includeDirs ?? true;
  const includeFiles = options.includeFiles ?? true;
  const entries: WalkEntry[] = [];
  let discovered = 0;
  let truncated = false;

  const visit = (dirAbs: string, dirRel: string, depth: number): void => {
    if (truncated) return;
    if (depth > options.maxDepth) return;

    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }

    // Stable sort for deterministic output.
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    const candidates: Array<{ dirent: fs.Dirent; abs: string; rel: string; isDir: boolean }> = [];
    for (const dirent of dirents) {
      if (isDeniedName(dirent.name)) continue;
      if (dirent.isSymbolicLink()) continue;
      // only regular files/dirs
      const isDir = dirent.isDirectory();
      const isFile = dirent.isFile();
      if (!isDir && !isFile) continue;
      const abs = path.join(dirAbs, dirent.name);
      const rel = dirRel === "." ? dirent.name : `${dirRel}/${dirent.name}`;
      candidates.push({ dirent, abs, rel: rel.replaceAll("\\", "/"), isDir });
    }

    const visible = new Set(
      filterIgnoredPaths(
        rootAbs,
        candidates.map((c) => c.rel),
      ),
    );
    for (const c of candidates) {
      if (truncated) return;
      if (!visible.has(c.rel)) continue;
      // Realpath check against root escape (paranoia for TOCTOU / odd filesystems).
      let real: string;
      try {
        real = fs.realpathSync(c.abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(rootAbs, real)) continue;

      discovered++;
      if (discovered > LIMITS.maxDiscoveredFiles) {
        truncated = true;
        return;
      }

      const entry: WalkEntry = {
        abs: real,
        rel: c.rel,
        name: c.dirent.name,
        isDir: c.isDir,
        depth,
      };

      if ((c.isDir && includeDirs) || (!c.isDir && includeFiles)) {
        entries.push(entry);
      }

      if (c.isDir && depth < options.maxDepth) {
        visit(real, c.rel, depth + 1);
      }
    }
  };

  // If start is the root/dir itself at depth 0, we walk its children as depth 1 entries.
  visit(startAbs, startRel, 1);
  return { entries, truncated, discovered };
}

export function resolveAllowedDir(
  rootAbs: string,
  inputPath?: string,
): { abs: string; rel: string } {
  const target = resolveSafePath(rootAbs, inputPath);
  const st = fs.statSync(target.absPath);
  if (!st.isDirectory()) {
    throw new PathAccessError("INVALID", "Path is not a directory.");
  }
  // Re-check ignore for explicit non-root paths.
  if (target.relPath !== "." && isIgnored(rootAbs, target.relPath)) {
    throw new PathAccessError("DENIED", "Path is excluded by ignore rules.");
  }
  return { abs: target.absPath, rel: target.relPath };
}

export function resolveAllowedFile(
  rootAbs: string,
  inputPath: string,
): { abs: string; rel: string } {
  const target = resolveSafePath(rootAbs, inputPath);
  const st = fs.statSync(target.absPath);
  if (!st.isFile()) {
    throw new PathAccessError("INVALID", "Path is not a file.");
  }
  if (target.relPath !== "." && isIgnored(rootAbs, target.relPath)) {
    throw new PathAccessError("DENIED", "Path is excluded by ignore rules.");
  }
  return { abs: target.absPath, rel: target.relPath };
}

export function readTextFileBounded(absPath: string, relPath: string): string {
  const st = fs.statSync(absPath);
  if (!st.isFile()) throw new PathAccessError("INVALID", "Path is not a file.");
  if (st.size > LIMITS.maxReadableBytes) {
    throw new Error(
      `File is too large to read (${st.size} bytes). Maximum readable size is ${LIMITS.maxReadableBytes} bytes: ${relPath}`,
    );
  }
  const buf = fs.readFileSync(absPath);
  if (buf.includes(0)) {
    throw new Error(`Binary files are not supported: ${relPath}`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new Error(`File is not valid UTF-8: ${relPath}`);
  }
}

export function globToRegExp(pattern: string): RegExp {
  // Supports **, *, ?, and character classes [abc] minimally. Escapes regex chars.
  let re = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // **/ matches zero or more directories
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
          continue;
        }
        re += ".*";
        i += 2;
        continue;
      }
      re += "[^/]*";
      i++;
      continue;
    }
    if (ch === "?") {
      re += "[^/]";
      i++;
      continue;
    }
    if (ch === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end > i + 1) {
        const inner = pattern.slice(i + 1, end);
        // Only allow simple safe char classes.
        if (/^[!^]?[A-Za-z0-9_\-./]+$/.test(inner)) {
          const neg = inner.startsWith("!") || inner.startsWith("^");
          const body = neg ? inner.slice(1) : inner;
          re += `[${neg ? "^" : ""}${body.replace(/\\/g, "\\\\")}]`;
          i = end + 1;
          continue;
        }
      }
      re += "\\[";
      i++;
      continue;
    }
    // Escape regex metacharacters.
    if (".+^${}()|\\".includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i++;
  }
  re += "$";
  return new RegExp(re);
}

export function matchGlob(pattern: string, relPath: string): boolean {
  const normalizedPattern = pattern.replaceAll("\\", "/").replace(/^\.\/+/, "");
  const normalizedPath = relPath.replaceAll("\\", "/");
  const re = globToRegExp(normalizedPattern);
  if (re.test(normalizedPath)) return true;
  // Match against basename when pattern has no path separator.
  if (!normalizedPattern.includes("/")) {
    const base = path.posix.basename(normalizedPath);
    return re.test(base);
  }
  return false;
}

export function isBinaryBuffer(buf: Buffer): boolean {
  // NUL byte check; also consider high proportion of non-text bytes.
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.includes(0)) return true;
  return false;
}

export function decodeUtf8OrThrow(buf: Buffer, relPath: string): string {
  if (isBinaryBuffer(buf)) {
    throw new Error(`Binary files are not supported: ${relPath}`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new Error(`File is not valid UTF-8: ${relPath}`);
  }
}
