import http from "node:http";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as z from "zod/v4";
import { loadConfig } from "../config.js";
import { getConfig } from "../tools/config.js";
import { buildTree } from "../tools/tree.js";
import { listDir, formatListDir } from "../tools/list-dir.js";
import { findFiles, formatFindFiles } from "../tools/find-files.js";
import { readFile, formatReadFile } from "../tools/read-file.js";
import { readRange, formatReadRange } from "../tools/read-range.js";
import { searchText, formatSearchText } from "../tools/search-text.js";
import { searchSymbol, formatSearchSymbol } from "../tools/search-symbol.js";
import { heading, formatHeading } from "../tools/heading.js";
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
    async ({ path: inputPath, depth, limit }) => {
      try {
        const opts: { depth?: number; limit?: number } = {};
        if (depth !== undefined) opts.depth = depth;
        if (limit !== undefined) opts.limit = limit;
        const result = buildTree(projectRoot, inputPath, opts);
        return textResult(result.text);
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "list_dir",
    {
      description: `List directory entries for a project-relative path in ${projectName}. Returns bounded results with truncation metadata. Respects ignore/deny rules.`,
      inputSchema: z.object({
        path: z.string().describe("Project-relative directory path."),
        depth: z.number().int().min(0).max(12).optional(),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ path: inputPath, depth, limit }) => {
      try {
        const opts: { depth?: number; limit?: number } = {};
        if (depth !== undefined) opts.depth = depth;
        if (limit !== undefined) opts.limit = limit;
        const result = listDir(projectRoot, inputPath, opts);
        return textResult(formatListDir(result, inputPath));
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "find_files",
    {
      description: `Find project files matching a glob pattern in ${projectName}. Matches dotfiles and basenames. Respects ignore/deny rules.`,
      inputSchema: z.object({
        pattern: z
          .string()
          .describe("Glob pattern matched against project-relative paths (and basenames)."),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ pattern, limit }) => {
      try {
        const opts: { limit?: number } = {};
        if (limit !== undefined) opts.limit = limit;
        const result = findFiles(projectRoot, pattern, opts);
        return textResult(formatFindFiles(result, pattern));
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "read_file",
    {
      description: `Read a UTF-8 text file from ${projectName} (max 512 KB). Binary/invalid UTF-8 files are rejected. Redacts common secret values.`,
      inputSchema: z.object({
        path: z.string().describe("Project-relative file path."),
      }),
    },
    async ({ path: inputPath }) => {
      try {
        const result = readFile(projectRoot, inputPath);
        return textResult(formatReadFile(result));
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "read_range",
    {
      description: `Read a bounded line range from a UTF-8 text file in ${projectName}. Returns numbered lines and truncation metadata. Max 200 lines.`,
      inputSchema: z.object({
        path: z.string().describe("Project-relative file path."),
        start: z.number().int().min(1).optional().describe("1-based start line."),
        end: z.number().int().min(1).optional().describe("1-based inclusive end line."),
        tail: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Return last N lines (mutually exclusive with start/end)."),
      }),
    },
    async ({ path: inputPath, start, end, tail }) => {
      try {
        const opts: { start?: number; end?: number; tail?: number } = {};
        if (start !== undefined) opts.start = start;
        if (end !== undefined) opts.end = end;
        if (tail !== undefined) opts.tail = tail;
        const result = readRange(projectRoot, inputPath, opts);
        return textResult(formatReadRange(result));
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "search_text",
    {
      description: `Search text in ${projectName} using ripgrep. Returns bounded matches with path/line/snippet metadata. Respects ignore/deny rules.`,
      inputSchema: z.object({
        query: z.string().describe("Search query (ripgrep regex)."),
        glob: z.string().optional().describe("Optional glob filter for matching files."),
        context: z.number().int().min(0).max(5).optional().describe("Context lines (0-5)."),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ query, glob, context, limit }) => {
      try {
        const opts: { glob?: string; context?: number; limit?: number } = {};
        if (glob !== undefined) opts.glob = glob;
        if (context !== undefined) opts.context = context;
        if (limit !== undefined) opts.limit = limit;
        const result = searchText(projectRoot, query, opts);
        return textResult(formatSearchText(result, query));
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "search_symbol",
    {
      description: `Find code symbols in ${projectName} using Universal Ctags (TypeScript, TSX, Python). Returns bounded symbol metadata.`,
      inputSchema: z.object({
        name: z.string().optional().describe("Exact symbol name filter."),
        kind: z.string().optional().describe("Exact symbol kind filter."),
        language: z
          .string()
          .optional()
          .describe("Case-insensitive language filter (TypeScript, TSX, Python)."),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ name, kind, language, limit }) => {
      try {
        const opts: { name?: string; kind?: string; language?: string; limit?: number } = {};
        if (name !== undefined) opts.name = name;
        if (kind !== undefined) opts.kind = kind;
        if (language !== undefined) opts.language = language;
        if (limit !== undefined) opts.limit = limit;
        const result = searchSymbol(projectRoot, opts);
        return textResult(formatSearchSymbol(result));
      } catch (err) {
        return textResult(errorText(err), true);
      }
    },
  );

  server.registerTool(
    "heading",
    {
      description: `Extract Markdown headings or supported source declarations (classes, methods, functions for TS/TSX/Python) from a file in ${projectName}.`,
      inputSchema: z.object({
        path: z.string().describe("Project-relative Markdown or supported source file path."),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ path: inputPath, limit }) => {
      try {
        const opts: { limit?: number } = {};
        if (limit !== undefined) opts.limit = limit;
        const result = heading(projectRoot, inputPath, opts);
        return textResult(formatHeading(result));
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
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
      console.error("[codeview] MCP request error:", err);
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
    if (total > 2 * 1024 * 1024) {
      throw new Error("Request body too large.");
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return undefined;
  return JSON.parse(raw);
}
