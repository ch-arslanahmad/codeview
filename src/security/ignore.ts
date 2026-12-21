import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export class IgnoreCheckError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function parseIgnoreOutput(stdout: string): Set<string> {
  // git check-ignore --no-index -z --stdin prints NUL-delimited matching paths
  const out = new Set<string>();
  for (const part of stdout.split("\0")) {
    if (!part) continue;
    out.add(part.replaceAll("\\", "/"));
  }
  return out;
}

export function filterIgnoredPaths(rootAbs: string, relPaths: string[]): string[] {
  if (relPaths.length === 0) return [];

  // Avoid invoking Git at all for ordinary folders. A .git directory or
  // worktree file marks a selected repository root.
  if (!fs.existsSync(path.join(rootAbs, ".git"))) return relPaths;
  const args = ["-C", rootAbs, "check-ignore", "-z", "--stdin"];

  const input = relPaths.map((p) => p.replaceAll("\\", "/")).join("\0") + "\0";
  let res;
  try {
    res = spawnSync("git", args, { encoding: "utf8", input, maxBuffer: 8 * 1024 * 1024 });
  } catch (err) {
    // Fail-safe: git unavailable or not a repository → treat no paths as ignored.
    const message = err instanceof Error ? err.message : String(err);
    console.warn(
      `[codeview] Could not run git check-ignore on "${rootAbs}" (${message}) — falling back to ignoring nothing.`,
    );
    return relPaths;
  }
  if (res.error) {
    throw new IgnoreCheckError(`Failed to run git check-ignore: ${res.error.message}`);
  }
  // exit 0 = some paths ignored, 1 = none ignored, 128 = error
  if (res.status !== 0 && res.status !== 1) {
    const msg =
      (res.stderr || res.stdout || "").trim() || `git check-ignore exited ${String(res.status)}`;
    throw new IgnoreCheckError(msg);
  }
  const ignored = parseIgnoreOutput(res.stdout);
  return relPaths.filter((p) => !ignored.has(p.replaceAll("\\", "/")));
}

export function isIgnored(rootAbs: string, relPath: string): boolean {
  return filterIgnoredPaths(rootAbs, [relPath]).length === 0;
}

export function readGitExcludeLines(rootAbs: string): string[] {
  try {
    const p = path.join(rootAbs, ".git", "info", "exclude");
    return fs.readFileSync(p, "utf8").split(/\r?\n/);
  } catch {
    return [];
  }
}
