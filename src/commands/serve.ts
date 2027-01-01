import { execFileSync } from "node:child_process";
import { startServer } from "../server/mcp.js";
import { clearServerState, stopCodeviewFunnel, writeServerState } from "./server.js";

export type ServeData = {
  ok: boolean;
  url?: string;
  host: string;
  port: number;
  tunnelUrl?: string;
  credentialsPath?: string;
  projectRoot?: string;
  message: string;
  error?: string;
};

export async function runServe(
  options: { host?: string | undefined; port?: number | undefined } = {},
): Promise<ServeData & { close?: () => Promise<void> }> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 17860;
  let closeServer: (() => Promise<void>) | undefined;
  let actualPort: number | undefined;
  try {
    const server = await startServer({ host, port });
    closeServer = server.close;
    actualPort = Number(new URL(server.url).port);
    const output = execFileSync("tailscale", ["funnel", "--bg", "--yes", `${host}:${actualPort}`], {
      encoding: "utf8",
      timeout: 15_000,
    });
    const tunnelUrl = output.match(/https:\/\/[^\s/]+/)?.[0];
    if (!tunnelUrl) {
      throw new Error(
        `Tailscale Funnel started, but its HTTPS URL was not reported.\n${output.trim()}`,
      );
    }
    server.setPublicUrl(tunnelUrl);
    const mcpTunnelUrl = `${tunnelUrl}/mcp`;
    writeServerState({
      pid: process.pid,
      localUrl: server.url,
      tunnelUrl: mcpTunnelUrl,
      projectRoot: server.projectRoot,
    });
    return {
      ok: true,
      url: server.url,
      host,
      port: Number(actualPort),
      tunnelUrl: mcpTunnelUrl,
      credentialsPath: server.credentialsPath,
      message: `Codeview MCP server listening at ${server.url}`,
      close: async () => {
        try {
          const result = stopCodeviewFunnel(actualPort ?? port);
          if (result && !result.ok) process.stderr.write(`${result.detail}\n`);
        } finally {
          clearServerState();
          await server.close();
        }
      },
    };
  } catch (err) {
    if (closeServer) await closeServer().catch(() => {});
    if (actualPort !== undefined) stopCodeviewFunnel(actualPort);
    return {
      ok: false,
      host,
      port,
      message: "Failed to start Codeview MCP server.",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
