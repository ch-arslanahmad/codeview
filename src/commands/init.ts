import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CancelledError, PromptSession } from "../prompts.js";
import {
  DEFAULT_PORT,
  getConfigDir,
  getConfigPath,
  loadConfig,
  resolveProjectRoot,
  saveConfig,
} from "../config.js";

export type InitData = {
  ok: boolean;
  configured: boolean;
  projectRoot: string | null;
  previousProjectRoot: string | null;
  configPath: string;
  configDir: string;
  port: number;
  install: {
    attempted: boolean;
    ok: boolean;
    path: string | null;
    detail: string;
  };
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  message: string;
  error?: string;
};

function getCliEntrypoint(): string {
  // dist/commands/init.js -> ../cli.js (built)
  // src/commands/init.ts  -> ../../dist/cli.js (when running via tsx)
  const here = path.dirname(fileURLToPath(import.meta.url));
  const built = path.resolve(here, "..", "cli.js");
  if (fs.existsSync(built) && path.basename(path.resolve(here, "..")) === "dist") {
    return built;
  }
  const fromSrc = path.resolve(here, "..", "..", "dist", "cli.js");
  if (fs.existsSync(fromSrc)) return fromSrc;
  return built;
}

function getBinDir(): string {
  const xdg = process.env.XDG_BIN_HOME?.trim();
  if (xdg) return path.resolve(xdg);
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  return path.join(home, ".local", "bin");
}

export function installCliToPath(): { ok: boolean; path: string | null; detail: string } {
  const entry = getCliEntrypoint();
  if (!fs.existsSync(entry)) {
    return {
      ok: false,
      path: null,
      detail: `CLI entrypoint not found at ${entry}. Run 'npm run build' first, then re-run 'codeview init'.`,
    };
  }

  const binDir = getBinDir();
  const target = path.join(binDir, "codeview");
  try {
    fs.mkdirSync(binDir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      path: target,
      detail: `Could not create bin directory ${binDir}: ${(err as Error).message}`,
    };
  }

  try {
    try {
      fs.chmodSync(entry, 0o755);
    } catch {
      // best-effort
    }
    const existing = fs.lstatSync(target, { throwIfNoEntry: false });
    if (existing) {
      if (existing.isSymbolicLink()) {
        const current = fs.readlinkSync(target);
        if (path.resolve(current) === path.resolve(entry)) {
          return { ok: true, path: target, detail: `Already installed (${target})` };
        }
      }
      if (existing.isSymbolicLink() || existing.isFile()) {
        fs.unlinkSync(target);
      } else {
        return {
          ok: false,
          path: target,
          detail: `Refusing to overwrite non-file at ${target}`,
        };
      }
    }
    fs.symlinkSync(entry, target);
    return { ok: true, path: target, detail: `Installed ${target} -> ${entry}` };
  } catch (err) {
    return {
      ok: false,
      path: target,
      detail: `Failed to install CLI: ${(err as Error).message}`,
    };
  }
}

function isOnPath(binDir: string): boolean {
  const pathEnv = process.env.PATH ?? "";
  const parts = pathEnv.split(path.delimiter).filter((p) => p.length > 0);
  return parts.map((p) => path.resolve(p)).includes(path.resolve(binDir));
}

function validateProjectRoot(projectRoot: string): { ok: boolean; detail: string } {
  let st: fs.Stats;
  try {
    st = fs.statSync(projectRoot);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      return { ok: false, detail: `Project path does not exist: ${projectRoot}` };
    return { ok: false, detail: `Cannot access project path: ${(err as Error).message}` };
  }
  if (!st.isDirectory()) {
    return { ok: false, detail: `Project path is not a directory: ${projectRoot}` };
  }
  return { ok: true, detail: `Project directory exists: ${projectRoot}` };
}

export type InitOptions = {
  projectArg?: string;
  port?: number;
  noInstall?: boolean;
  interactive?: boolean;
};

export async function runInit(options: InitOptions = {}): Promise<InitData> {
  const configPath = getConfigPath();
  const configDir = getConfigDir();
  const port = options.port ?? DEFAULT_PORT;
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  // 1) Install CLI to PATH (idempotent) unless suppressed.
  let installResult: InitData["install"];
  if (options.noInstall) {
    installResult = { attempted: false, ok: true, path: null, detail: "Skipped (--no-install)." };
  } else {
    const r = installCliToPath();
    installResult = { attempted: true, ...r };
  }
  checks.push({ name: "install", ok: installResult.ok, detail: installResult.detail });

  // 2) PATH hint (not fatal)
  const binDir = getBinDir();
  const onPath = isOnPath(binDir);
  checks.push({
    name: "PATH",
    ok: onPath,
    detail: onPath
      ? `${binDir} is on PATH`
      : `${binDir} is not on PATH. Add it to your shell profile: export PATH="${binDir}:$PATH"`,
  });

  // 3) Load existing config (if any)
  let existing: ReturnType<typeof loadConfig> = null;
  let configReadError: string | null = null;
  try {
    existing = loadConfig();
  } catch (err) {
    configReadError = (err as Error).message;
  }
  if (configReadError) {
    checks.push({ name: "config", ok: false, detail: configReadError });
    return {
      ok: false,
      configured: false,
      projectRoot: null,
      previousProjectRoot: null,
      configPath,
      configDir,
      port,
      install: installResult,
      checks,
      message: "Existing config could not be read.",
      error: configReadError,
    };
  }

  const previousProjectRoot = existing?.projectRoot ?? null;

  // 4) Resolve the target project root.
  //    Explicit path (including '.') is always honored without prompting.
  //    Bare `codeview init` in an interactive terminal asks which folder to serve
  //    (with tab completion) and, if a config exists, asks whether to change it.
  const cwd = process.cwd();
  let projectRoot: string;
  let keptExisting = false;
  const ask = options.interactive === true && options.projectArg === undefined;
  let session: PromptSession | null = null;
  try {
    if (options.projectArg !== undefined) {
      projectRoot = resolveProjectRoot(options.projectArg);
    } else if (ask) {
      session = new PromptSession();
      const folder = await session.askFolder(cwd);
      const target = resolveProjectRoot(folder);
      if (existing && target !== existing.projectRoot) {
        const change = await session.askConfirm(
          `Change the configured project folder from "${existing.projectRoot}" to "${target}"?`,
          false,
        );
        if (change) {
          projectRoot = target;
        } else {
          projectRoot = existing.projectRoot;
          keptExisting = true;
        }
      } else {
        projectRoot = target;
      }
    } else {
      projectRoot = resolveProjectRoot(".");
    }
  } catch (err) {
    session?.close();
    if (err instanceof CancelledError) {
      return {
        ok: false,
        configured: existing !== null,
        projectRoot: existing?.projectRoot ?? null,
        previousProjectRoot,
        configPath,
        configDir,
        port,
        install: installResult,
        checks,
        message: "Cancelled.",
        error: "Cancelled",
      };
    }
    throw err;
  } finally {
    session?.close();
  }

  const projectCheck = validateProjectRoot(projectRoot);
  checks.push({ name: "project", ok: projectCheck.ok, detail: projectCheck.detail });

  if (!projectCheck.ok) {
    return {
      ok: false,
      configured: existing !== null,
      projectRoot: existing?.projectRoot ?? null,
      previousProjectRoot,
      configPath,
      configDir,
      port,
      install: installResult,
      checks,
      message: "Project folder was not configured.",
      error: projectCheck.detail,
    };
  }

  // 5) Keep the existing config as-is when the user declined to change it.
  if (keptExisting) {
    checks.push({ name: "config", ok: true, detail: `Kept existing config at ${configPath}` });
    return {
      ok: installResult.ok,
      configured: true,
      projectRoot,
      previousProjectRoot,
      configPath,
      configDir,
      port: existing?.port ?? port,
      install: installResult,
      checks,
      message: `Kept existing project folder: ${projectRoot}`,
    };
  }

  // 6) Save config
  const nextPort = existing?.port ?? port;
  try {
    saveConfig({ projectRoot, port: nextPort });
  } catch (err) {
    const detail = `Failed to write config: ${(err as Error).message}`;
    checks.push({ name: "config", ok: false, detail });
    return {
      ok: false,
      configured: existing !== null,
      projectRoot: existing?.projectRoot ?? null,
      previousProjectRoot,
      configPath,
      configDir,
      port: nextPort,
      install: installResult,
      checks,
      message: "Failed to save configuration.",
      error: detail,
    };
  }
  checks.push({ name: "config", ok: true, detail: `Saved config to ${configPath}` });

  const changed = previousProjectRoot !== null && previousProjectRoot !== projectRoot;
  const fresh = previousProjectRoot === null;
  const message = fresh
    ? `Project folder configured: ${projectRoot}`
    : changed
      ? `Project folder updated: ${projectRoot}`
      : `Project folder already configured: ${projectRoot}`;

  return {
    ok: installResult.ok,
    configured: true,
    projectRoot,
    previousProjectRoot,
    configPath,
    configDir,
    port: nextPort,
    install: installResult,
    checks,
    message,
  };
}
