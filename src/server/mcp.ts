import http from "node:http";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod/v4";
import { loadConfig } from "../config.js";
import { getConfig } from "../tools/config.js";
import { buildTree } from "../tools/tree.js";
import { PathAccessError } from "../security/path.js";
import { IgnoreCheckError } from "../security/ignore.js";
import { redactText } from "../security/redact.js";

export type ServeOptions = {
  host?: string;
  port?: number;
};

function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text: redactText(text) }],
    ...(isError ? { isError: true } : {}),
  };
}

function errorText(err: unknown): string {
  if (err instanceof PathAccessError)
    return `Access denied or invalid path (${err.code}): ${err.message}`;
  if (err instanceof IgnoreCheckError) return `Git ignore evaluation failed: ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function createCodeviewMcpServer(projectRoot: string): McpServer {
  const server = new McpServer({ name: "codeview", version: "0.0.0" });
  const projectName = path.basename(projectRoot);

  server.registerTool(
    "ping",
    {
      description: "Confirm the Codeview MCP server is responsive.",
      inputSchema: z.object({}),
    },
    async () => textResult("pong"),
  );

  server.registerTool(
    "tree",
    {
      description: `List a bounded project tree for ${projectName}. The result includes the project name but does not reveal the machine's absolute path. Respects ignore/deny rules and blocks traversal/symlink escapes.`,
      inputSchema: z.object({
        path: z.string().optional().describe("Project-relative directory path. Defaults to root."),
        depth: z.number().int().min(0).max(12).optional(),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ path, depth, limit }) => {
      try {
        const opts: { depth?: number; limit?: number } = {};
        if (depth !== undefined) opts.depth = depth;
        if (limit !== undefined) opts.limit = limit;
        const result = buildTree(projectRoot, path, opts);
        return textResult(result.text);
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "config",
    {
      description: `Return safe project configuration: project name (${projectName}) and server port. The machine's absolute path is not exposed.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const config = getConfig();
        return textResult(`projectName: ${config.projectName}\nport: ${config.port}`);
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  return server;
}

export async function startServer(
  options: ServeOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const config = loadConfig();
  if (!config) {
    throw new Error("No project folder configured. Run `codeview init <project-path>` first.");
  }
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? config.port ?? 17860;

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${port}`}`);
    if (url.pathname !== "/mcp") {
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const server = createCodeviewMcpServer(config.projectRoot);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined as unknown as () => string,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      const parsedBody = await parseJsonBody(req);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: errorText(err) }));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => resolve());
  });

  const address = httpServer.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host}:${actualPort}/mcp`;
  return {
    url,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        httpServer.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}

async function parseJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1_048_576) {
      throw new Error("Request body too large.");
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return undefined;
  return JSON.parse(text) as unknown;
}
