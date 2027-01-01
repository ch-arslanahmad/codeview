import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_PORT, getConfigDir, loadConfig } from "../config.js";

type ServerState = {
  pid: number;
  localUrl: string;
  tunnelUrl: string;
  projectRoot?: string;
};

function statePath(): string {
  return path.join(getConfigDir(), "server.json");
}

function readState(): ServerState | null {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(), "utf8")) as Partial<ServerState>;
    if (
      typeof state.pid === "number" &&
      state.pid > 0 &&
      Number.isInteger(state.pid) &&
      typeof state.localUrl === "string" &&
      typeof state.tunnelUrl === "string" &&
      (state.projectRoot === undefined || typeof state.projectRoot === "string")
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
  tunnelOrphaned: boolean;
  tunnelUrl: string | null;
  orphanTunnelUrl: string | null;
  tunnelDetail: string;
};

type FunnelStatus = {
  running: boolean | null;
  baseUrl: string | null;
  proxyTarget: string | null;
  detail: string;
};

function getFunnelStatus(): FunnelStatus {
  const result = spawnSync("tailscale", ["funnel", "status"], {
    encoding: "utf8",
    timeout: 5_000,
  });

  if (result.error) {
    return {
      running: null,
      baseUrl: null,
      proxyTarget: null,
      detail: `Tailscale status unavailable: ${result.error.message}`,
    };
  }

  const output = `${result.stdout}\n${result.stderr}`.trim();
  const running = result.status === 0 && /Funnel on/i.test(output);
  return {
    running,
    baseUrl: output.match(/https:\/\/[^\s/]+/)?.[0] ?? null,
    proxyTarget: output.match(/proxy\s+(\S+)/i)?.[1] ?? null,
    detail: running ? "Funnel is active." : "Funnel is not active.",
  };
}

function codeviewPort(state: ServerState | null): number | null {
  try {
    if (state?.localUrl) {
      const port = Number(new URL(state.localUrl).port);
      if (Number.isInteger(port) && port > 0) return port;
    }
    return loadConfig()?.port ?? DEFAULT_PORT;
  } catch {
    return null;
  }
}

function funnelTargetsPort(funnel: FunnelStatus, port: number | null): boolean {
  if (!funnel.proxyTarget) return false;
  try {
    return Number(new URL(funnel.proxyTarget).port) === port;
  } catch {
    return false;
  }
}

export function stopFunnel(): { ok: boolean; detail: string } {
  const result = spawnSync("tailscale", ["funnel", "--https=443", "off"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.error) {
    return { ok: false, detail: `Tailscale Funnel could not be stopped: ${result.error.message}` };
  }
  if (result.status !== 0) {
    const reason = (result.stderr || result.stdout || "").trim() || `exit ${String(result.status)}`;
    return { ok: false, detail: `Tailscale Funnel could not be stopped: ${reason}` };
  }
  if (getFunnelStatus().running) {
    return { ok: false, detail: "Tailscale Funnel is still active after stop." };
  }
  return { ok: true, detail: "Funnel stopped." };
}

export function stopCodeviewFunnel(port: number): { ok: boolean; detail: string } | null {
  const funnel = getFunnelStatus();
  if (funnel.running !== true || !funnelTargetsPort(funnel, port)) return null;
  return stopFunnel();
}

export function getServerRuntimeStatus(): ServerRuntimeStatus {
  const state = readState();
  const serverRunning = Boolean(state && processIsRunning(state.pid));
  const funnel = getFunnelStatus();
  const tunnelRunning = funnel.running;
  const tunnelOrphaned = tunnelRunning === true && !serverRunning;
  return {
    serverRunning,
    pid: serverRunning && state ? state.pid : null,
    localUrl: serverRunning && state ? state.localUrl : null,
    tunnelRunning,
    tunnelOrphaned,
    tunnelUrl:
      serverRunning && tunnelRunning === true
        ? (state?.tunnelUrl ?? (funnel.baseUrl ? `${funnel.baseUrl}/mcp` : null))
        : null,
    orphanTunnelUrl: tunnelOrphaned && funnel.baseUrl ? `${funnel.baseUrl}/mcp` : null,
    tunnelDetail:
      tunnelOrphaned && funnelTargetsPort(funnel, codeviewPort(state))
        ? "Tunnel is up but no Codeview server is behind it. Run 'codeview server start' to bring both up, or 'codeview server stop' to clear the tunnel."
        : funnel.detail,
  };
}

export async function startDetachedServer(
  options: { host?: string | undefined; port?: number | undefined } = {},
): Promise<ServerCommandResult> {
  let config;
  try {
    config = loadConfig();
  } catch {
    return { ok: false, message: "Cannot read Codeview configuration. Check config.json." };
  }
  if (!config) return { ok: false, message: "Run codeview init before starting the server." };
  const existing = readState();
  if (existing && processIsRunning(existing.pid)) {
    if (existing.projectRoot === config.projectRoot) {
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
    const stopped = await stopServer();
    if (!stopped.ok) {
      return { ok: false, message: `Cannot switch project root: ${stopped.message}` };
    }
  }
  clearServerState();

  const cleaned = stopCodeviewFunnel(options.port ?? codeviewPort(existing) ?? config.port);
  if (cleaned && !cleaned.ok) {
    return { ok: false, message: `Cannot start cleanly: ${cleaned.detail}` };
  }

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
  const port = codeviewPort(state);
  if (port === null) {
    return {
      ok: false,
      message: "Cannot determine the Codeview port. Check server.json and config.json.",
    };
  }
  const hadServer = Boolean(state && processIsRunning(state.pid));
  const stoppedPid = hadServer && state ? state.pid : undefined;

  if (state && hadServer) {
    try {
      process.kill(state.pid, "SIGTERM");
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        pid: state.pid,
      };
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
  }
  clearServerState();

  const cleaned = stopCodeviewFunnel(port);
  if (cleaned && !cleaned.ok) {
    return {
      ok: false,
      message: hadServer
        ? `Server stopped, but ${cleaned.detail}`
        : `Orphaned tunnel cleanup failed: ${cleaned.detail}`,
      ...(stoppedPid !== undefined ? { pid: stoppedPid } : {}),
    };
  }
  const cleanedOrphan = Boolean(cleaned);

  if (!hadServer && !cleanedOrphan) {
    return { ok: false, message: "Codeview server is not running." };
  }
  return {
    ok: true,
    message: hadServer
      ? cleanedOrphan
        ? "Codeview server and Tailscale Funnel stopped."
        : "Codeview server stopped."
      : "Codeview server was not running; orphaned Tailscale Funnel stopped.",
    ...(stoppedPid !== undefined ? { pid: stoppedPid } : {}),
  };
}
