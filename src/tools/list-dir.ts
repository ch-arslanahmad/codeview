import fs from "node:fs";
import path from "node:path";
import { resolveSafePath } from "../security/path.js";
import { filterIgnoredPaths, isIgnored } from "../security/ignore.js";
import { isDeniedName } from "../security/path.js";
import { DEFAULTS, LIMITS, clampDepth, clampLimit, type ListResult } from "./common.js";

export type ListDirOptions = { depth?: number; limit?: number };
export type ListDirEntry = { path: string; type: "file" | "dir"; depth: number };

type Candidate = { abs: string; rel: string; name: string; isDir: boolean; depth: number };

export function listDir(
  root: string,
  inputPath: string,
  options: ListDirOptions = {},
): ListResult<ListDirEntry> {
  const rootAbs = fs.realpathSync(path.resolve(root));
  const target = resolveSafePath(rootAbs, inputPath);
  const st = fs.statSync(target.absPath);
  if (!st.isDirectory()) {
    throw new Error("list_dir path must be a directory.");
  }
  if (target.relPath !== "." && isIgnored(rootAbs, target.relPath)) {
    throw new Error("Path is excluded by ignore rules.");
  }

  const depthLimit = clampDepth(options.depth, DEFAULTS.listDirDepth);
  const limit = clampLimit(options.limit, DEFAULTS.listDirLimit);

  const results: ListDirEntry[] = [];
  let total = 0;
  let truncated = false;
  let discovered = 0;

  const walk = (dirAbs: string, dirRel: string, depth: number): void => {
    if (depth >= depthLimit || truncated) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => {
      const ad = a.isDirectory() ? 0 : 1;
      const bd = b.isDirectory() ? 0 : 1;
      if (ad !== bd) return ad - bd;
      return a.name.localeCompare(b.name);
    });

    const candidates: Candidate[] = [];
    for (const d of dirents) {
      if (isDeniedName(d.name) || d.isSymbolicLink()) continue;
      const isDir = d.isDirectory();
      const isFile = d.isFile();
      if (!isDir && !isFile) continue;
      const abs = path.join(dirAbs, d.name);
      const rel = dirRel === "." ? d.name : `${dirRel}/${d.name}`.replaceAll("\\", "/");
      discovered++;
      if (discovered > LIMITS.maxDiscoveredFiles) {
        truncated = true;
        return;
      }
      candidates.push({ abs, rel, name: d.name, isDir, depth: depth + 1 });
    }

    const visible = new Set(
      filterIgnoredPaths(
        rootAbs,
        candidates.map((c) => c.rel),
      ),
    );
    const allowed = candidates.filter((c) => visible.has(c.rel));
    total += allowed.length;

    for (const entry of allowed) {
      if (truncated) return;
      if (results.length >= limit) {
        truncated = true;
        return;
      }
      // Realpath check.
      let real: string;
      try {
        real = fs.realpathSync(entry.abs);
      } catch {
        continue;
      }
      const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
      if (real !== rootAbs && !real.startsWith(rootPrefix)) continue;

      results.push({
        path: entry.rel,
        type: entry.isDir ? "dir" : "file",
        depth: entry.depth,
      });
      if (entry.isDir) {
        walk(real, entry.rel, depth + 1);
      }
    }
  };

  walk(target.absPath, target.relPath, 0);
  return { results, truncated, total, returned: results.length };
}

export function formatListDir(result: ListResult<ListDirEntry>, dirPath: string): string {
  return JSON.stringify({ path: dirPath, ...result }, null, 2);
}
