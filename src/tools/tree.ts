import fs from "node:fs";
import path from "node:path";
import { resolveSafePath } from "../security/path.js";
import { filterIgnoredPaths } from "../security/ignore.js";
import { isDeniedName } from "../security/path.js";

export type TreeOptions = {
  depth?: number;
  limit?: number;
};

export type TreeResult = {
  text: string;
  truncated: boolean;
  total: number;
  returned: number;
};

const DEFAULT_DEPTH = 1;
const DEFAULT_LIMIT = 100;
const MAX_DEPTH = 12;
const MAX_LIMIT = 1000;
const MAX_DISCOVERED = 10000;

function clampInt(value: number | undefined, def: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return def;
  const v = Math.floor(value);
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

type Entry = { abs: string; rel: string; name: string; isDir: boolean; depth: number };

function sortEntries(entries: Entry[]): Entry[] {
  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function buildTree(
  root: string,
  inputPath: string | undefined,
  options: TreeOptions = {},
): TreeResult {
  const rootAbs = fs.realpathSync(path.resolve(root));
  const target = resolveSafePath(rootAbs, inputPath);
  const st = fs.statSync(target.absPath);
  if (!st.isDirectory()) {
    throw new Error("tree path must be a directory.");
  }

  const depthLimit = clampInt(options.depth, DEFAULT_DEPTH, 0, MAX_DEPTH);
  const limit = clampInt(options.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);

  const lines: string[] = [
    `Project: ${path.basename(rootAbs)}`,
    ...(target.relPath === "." ? [] : [`Directory: ${target.relPath}`]),
  ];
  let returned = 0;
  let total = 0;
  let truncated = false;
  let discovered = 0;

  const walk = (dirAbs: string, dirRel: string, depth: number, prefix: string): void => {
    if (depth >= depthLimit || truncated) return;

    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }

    const candidates: Entry[] = [];
    for (const d of dirents) {
      if (isDeniedName(d.name)) continue;
      if (d.isSymbolicLink()) continue; // no symlink escape/exposure
      const abs = path.join(dirAbs, d.name);
      const rel = dirRel === "." ? d.name : `${dirRel}/${d.name}`;
      discovered++;
      if (discovered > MAX_DISCOVERED) {
        truncated = true;
        return;
      }
      candidates.push({
        abs,
        rel: rel.replaceAll("\\", "/"),
        name: d.name,
        isDir: d.isDirectory(),
        depth: depth + 1,
      });
    }

    const visible = new Set(
      filterIgnoredPaths(
        rootAbs,
        candidates.map((entry) => entry.rel),
      ),
    );
    const allowed = candidates.filter((entry) => visible.has(entry.rel));
    const sorted = sortEntries(allowed);
    total += sorted.length;

    sorted.forEach((entry, index) => {
      if (truncated) return;
      if (returned >= limit) {
        truncated = true;
        return;
      }
      const isLast = index === sorted.length - 1;
      const connector = isLast ? "└── " : "├── ";
      lines.push(`${prefix}${connector}${entry.name}${entry.isDir ? "/" : ""}`);
      returned++;

      if (entry.isDir) {
        const nextPrefix = `${prefix}${isLast ? "    " : "│   "}`;
        walk(entry.abs, entry.rel, depth + 1, nextPrefix);
      }
    });
  };

  walk(target.absPath, target.relPath, 0, "");

  if (truncated) {
    lines.push("");
    lines.push(
      `[truncated] returned=${returned} total>=${total} limit=${limit} maxDepth=${depthLimit}`,
    );
  }

  return { text: lines.join("\n"), truncated, total, returned };
}
