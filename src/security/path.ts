import fs from "node:fs";
import path from "node:path";

export type SafePathResult = {
  absPath: string;
  relPath: string;
};

export class PathAccessError extends Error {
  code: "OUT_OF_ROOT" | "DENIED" | "NOT_FOUND" | "INVALID";
  constructor(code: PathAccessError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const DENIED_NAMES = new Set([".git", ".env", ".env.local", ".env.production", ".env.development"]);
const DEFAULT_DENIED_NAMES = new Set([
  "node_modules",
  "dist",
  "build",
  ".cache",
  "tmp",
  "temp",
  ".next",
  ".turbo",
  ".vite",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "coverage",
  ".pytest_cache",
  ".mypy_cache",
  ".output",
]);
const DENIED_BASENAME_PATTERNS = [
  /^id_rsa(\.|$)/i,
  /^id_ed25519(\.|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.kdbx?$/i,
  /\.(?:tmp|temp|log)$/i,
];

function decodeSegments(input: string): string {
  let out = input;
  for (let i = 0; i < 3; i++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(out);
    } catch {
      throw new PathAccessError("INVALID", "Path contains malformed percent-encoding.");
    }
    if (decoded === out) return out;
    out = decoded;
  }
  return out;
}

export function isDeniedName(name: string): boolean {
  if (DENIED_NAMES.has(name)) return true;
  if (DEFAULT_DENIED_NAMES.has(name)) return true;
  return DENIED_BASENAME_PATTERNS.some((re) => re.test(name));
}

export function hasDeniedSegment(relPath: string): boolean {
  return relPath
    .split(/[\\/]/)
    .filter(Boolean)
    .some((seg) => isDeniedName(seg));
}

export function normalizeRelativeInput(inputPath: string | undefined): string {
  if (inputPath === undefined || inputPath.trim() === "" || inputPath === ".") return ".";
  const decoded = decodeSegments(inputPath);
  if (decoded.includes("\0")) {
    throw new PathAccessError("INVALID", "Path contains a NUL byte.");
  }
  if (path.isAbsolute(decoded) || /^[a-zA-Z]:[\\/]/.test(decoded) || decoded.startsWith("\\\\")) {
    throw new PathAccessError("OUT_OF_ROOT", "Absolute paths are not allowed.");
  }
  const normalized = path.posix.normalize(decoded.replaceAll("\\", "/"));
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new PathAccessError("OUT_OF_ROOT", "Path traversal is not allowed.");
  }
  if (normalized === ".") return ".";
  return normalized.replace(/^\/+/, "");
}

export function resolveSafePath(root: string, inputPath?: string): SafePathResult {
  const rootAbs = fs.realpathSync(path.resolve(root));
  const relPath = normalizeRelativeInput(inputPath);
  if (hasDeniedSegment(relPath)) {
    throw new PathAccessError("DENIED", "Path is denied by safety policy.");
  }
  const absPath = path.resolve(rootAbs, relPath);
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  if (absPath !== rootAbs && !absPath.startsWith(rootPrefix)) {
    throw new PathAccessError("OUT_OF_ROOT", "Path resolves outside the configured project root.");
  }

  let st: fs.Stats;
  try {
    st = fs.lstatSync(absPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new PathAccessError("NOT_FOUND", `Path not found: ${relPath}`);
    throw err;
  }

  if (st.isSymbolicLink()) {
    throw new PathAccessError("OUT_OF_ROOT", "Symlinks are not allowed.");
  }

  const real = fs.realpathSync(absPath);
  if (real !== rootAbs && !real.startsWith(rootPrefix)) {
    throw new PathAccessError("OUT_OF_ROOT", "Symlink escape is not allowed.");
  }

  return { absPath: real, relPath: relPath === "." ? "." : relPath };
}

export function isWithinRoot(rootAbs: string, absPath: string): boolean {
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
  return absPath === rootAbs || absPath.startsWith(rootPrefix);
}
