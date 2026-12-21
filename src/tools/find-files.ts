import fs from "node:fs";
import path from "node:path";
import { DEFAULTS, LIMITS, clampLimit, matchGlob, type ListResult } from "./common.js";
import { resolveAllowedDir } from "./common.js";
import { isDeniedName, isWithinRoot } from "../security/path.js";
import { filterIgnoredPaths } from "../security/ignore.js";

export type FindFilesOptions = { limit?: number };
export type FindFileEntry = { path: string };

export function findFiles(
  root: string,
  pattern: string,
  options: FindFilesOptions = {},
): ListResult<FindFileEntry> {
  if (typeof pattern !== "string" || pattern.trim() === "") {
    throw new Error("pattern is required.");
  }
  const rootAbs = fs.realpathSync(path.resolve(root));
  const start = resolveAllowedDir(rootAbs, ".");

  const limit = clampLimit(options.limit, DEFAULTS.findFilesLimit);

  const results: FindFileEntry[] = [];
  let total = 0;
  let truncated = false;
  let discovered = 0;

  // Walk full project (bounded by maxDepth/maxDiscoveredFiles). Depth cap 12.
  const stack: Array<{ abs: string; rel: string; depth: number }> = [
    { abs: start.abs, rel: start.rel, depth: 0 },
  ];

  while (stack.length > 0) {
    const cur = stack.shift()!;
    if (cur.depth > LIMITS.maxDepth) continue;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(cur.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    const candidates: Array<{
      abs: string;
      rel: string;
      name: string;
      isDir: boolean;
      isFile: boolean;
    }> = [];
    for (const d of dirents) {
      if (isDeniedName(d.name) || d.isSymbolicLink()) continue;
      const isDir = d.isDirectory();
      const isFile = d.isFile();
      if (!isDir && !isFile) continue;
      const abs = path.join(cur.abs, d.name);
      const rel = (cur.rel === "." ? d.name : `${cur.rel}/${d.name}`).replaceAll("\\", "/");
      discovered++;
      if (discovered > LIMITS.maxDiscoveredFiles) {
        truncated = true;
        stack.length = 0;
        break;
      }
      candidates.push({ abs, rel, name: d.name, isDir, isFile });
    }
    if (candidates.length === 0) continue;
    const visible = new Set(
      filterIgnoredPaths(
        rootAbs,
        candidates.map((c) => c.rel),
      ),
    );
    for (const c of candidates) {
      if (!visible.has(c.rel)) continue;
      let real: string;
      try {
        real = fs.realpathSync(c.abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(rootAbs, real)) continue;
      if (c.isFile) {
        if (matchGlob(pattern, c.rel)) {
          total++;
          if (results.length < limit) results.push({ path: c.rel });
          else truncated = true;
        }
      } else if (c.isDir && cur.depth < LIMITS.maxDepth) {
        stack.push({ abs: real, rel: c.rel, depth: cur.depth + 1 });
      }
    }
  }

  return { results, truncated, total, returned: results.length };
}

export function formatFindFiles(result: ListResult<FindFileEntry>, pattern: string): string {
  return JSON.stringify({ pattern, ...result }, null, 2);
}
