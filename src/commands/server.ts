import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "../config.js";

type ServerState = {
  pid: number;
  localUrl: string;
  tunnelUrl: string;
};

function statePath(): string {
  return path.join(getConfigDir(), "server.json");
}

function readState(): ServerState | null {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(), "utf8")) as Partial<ServerState>;
    if (
      Number.isInteger(state.pid) &&
      typeof state.localUrl === "string" &&
      typeof state.tunnelUrl === "string"
    ) {
      return state as ServerState;
    }
  } catch {
    return null;
  }
  return null;
}

export function writeServerState(state: ServerState): void {
  const dir = getConfigDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(statePath(), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

export function clearServerState(): void {
  try {
    fs.unlinkSync(statePath());
  } catch {
    // State may already have been removed.
  }
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export type ServerCommandResult = {
  ok: boolean;
  message: string;
  alreadyRunning?: boolean;
  pid?: number;
  localUrl?: string;
  tunnelUrl?: string;
  credentialsPath?: string;
};

export type ServerRuntimeStatus = {
  serverRunning: boolean;
  pid: number | null;
  localUrl: string | null;
  tunnelRunning: boolean | null;
  tunnelUrl: string | null;
  tunnelDetail: string;
};

export function getServerRuntimeStatus(): ServerRuntimeStatus {
  const state = readState();
  const serverRunning = Boolean(state && processIsRunning(state.pid));
  const result = spawnSync("tailscale", ["funnel", "status"], {
    encoding: "utf8",
    timeout: 5_000,
  });

  if (result.error) {
    return {
      serverRunning,
      pid: serverRunning && state ? state.pid : null,
      localUrl: serverRunning && state ? state.localUrl : null,
      tunnelRunning: null,
      tunnelUrl: serverRunning && state ? state.tunnelUrl : null,
      tunnelDetail: `Tailscale status unavailable: ${result.error.message}`,
    };
  }

  const output = `${result.stdout}\n${result.stderr}`.trim();
  const tunnelRunning = result.status === 0 && /Funnel on/i.test(output);
  const baseUrl = output.match(/https:\/\/[^\s/]+/)?.[0] ?? null;
  return {
    serverRunning,
    pid: serverRunning && state ? state.pid : null,
    localUrl: serverRunning && state ? state.localUrl : null,
    tunnelRunning,
    tunnelUrl:
      tunnelRunning && serverRunning && state
        ? state.tunnelUrl
        : tunnelRunning && baseUrl
          ? `${baseUrl}/mcp`
          : null,
    tunnelDetail: tunnelRunning ? "Funnel is active." : "Funnel is not active.",
  };
}

export async function startDetachedServer(
  options: { host?: string | undefined; port?: number | undefined } = {},
): Promise<ServerCommandResult> {
  const existing = readState();
  if (existing && processIsRunning(existing.pid)) {
    return {
      ok: true,
      alreadyRunning: true,
      message: `Codeview server is already running (PID ${existing.pid}); keeping it running.`,
      pid: existing.pid,
      localUrl: existing.localUrl,
      tunnelUrl: existing.tunnelUrl,
      credentialsPath: path.join(getConfigDir(), "oauth-credentials.json"),
    };
  }
  clearServerState();

  const entry = process.argv[1];
  if (!entry) return { ok: false, message: "Cannot locate the Codeview CLI entry point." };

  try {
    const args = [entry, "server", "run"];
    if (options.host) args.push("--host", options.host);
    if (options.port !== undefined) args.push("--port", String(options.port));
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const state = readState();
      if (state && child.pid !== undefined && state.pid === child.pid) {
        return {
          ok: true,
          message: "Codeview server and Tailscale Funnel are running in the background.",
          pid: state.pid,
          localUrl: state.localUrl,
          tunnelUrl: state.tunnelUrl,
          credentialsPath: path.join(getConfigDir(), "oauth-credentials.json"),
        };
      }
      if (child.pid && !processIsRunning(child.pid)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (child.pid) {
      try {
        process.kill(child.pid, "SIGTERM");
      } catch {
        // Child may already have exited.
      }
    }
    clearServerState();
    return {
      ok: false,
      message: "Codeview server did not become ready. Check the server output or Tailscale status.",
      ...(child.pid !== undefined ? { pid: child.pid } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function stopServer(): Promise<ServerCommandResult> {
  const state = readState();
  if (!state || !processIsRunning(state.pid)) {
    clearServerState();
    return { ok: false, message: "Codeview server is not running." };
  }

  try {
    process.kill(state.pid, "SIGTERM");
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), pid: state.pid };
  }

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && processIsRunning(state.pid)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (processIsRunning(state.pid)) {
    return {
      ok: false,
      message: `Server PID ${state.pid} did not stop within 10 seconds.`,
      pid: state.pid,
    };
  }
  clearServerState();
  return { ok: true, message: "Codeview server and Tailscale Funnel stopped.", pid: state.pid };
}
