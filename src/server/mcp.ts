import http from "node:http";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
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
import { ensureAuthBootstrap } from "../auth/bootstrap.js";
import { allowMcpRequest, handleOAuthRequest, verifyAccessToken } from "../auth/oauth.js";
import { closeAuthDatabase } from "../auth/storage.js";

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
  const oauthMeta = {
    securitySchemes: [{ type: "oauth2", scopes: ["codeview:read"] }],
  };

  server.registerTool(
    "ping",
    {
      description: "Confirm the Codeview MCP server is responsive.",
      inputSchema: z.object({}),
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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
      _meta: oauthMeta,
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

export async function startStdioServer(): Promise<void> {
  const config = loadConfig();
  if (!config) {
    throw new Error("No project folder configured. Run `codeview init <project-path>` first.");
  }
  const server = createCodeviewMcpServer(config.projectRoot);
  await server.connect(new StdioServerTransport());
}

async function sendChatGptToolAuthError(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  metadataUrl: string,
  error: "invalid_token" | "insufficient_scope",
): Promise<boolean> {
  if (req.method !== "POST" || !/chatgpt|openai/i.test(req.headers["user-agent"] ?? ""))
    return false;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > 1024 * 1024) return false;
    chunks.push(data);
  }
  let message: { id?: unknown; method?: unknown };
  try {
    message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: unknown;
      method?: unknown;
    };
  } catch {
    return false;
  }
  if (message.method !== "tools/call" || message.id === undefined) return false;
  const description =
    error === "invalid_token"
      ? "Authentication is required for this request."
      : "The access token does not include the required read scope.";
  const challenge =
    `Bearer error="${error}", error_description="${description}", ` +
    `resource_metadata="${metadataUrl}", scope="codeview:read"`;
  res.statusCode = 200;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(
    JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: description }],
        isError: true,
        _meta: { "mcp/www_authenticate": [challenge] },
      },
    }),
  );
  return true;
}

export async function startServer(options: ServeOptions = {}): Promise<{
  url: string;
  credentialsPath: string;
  projectRoot: string;
  close: () => Promise<void>;
  setPublicUrl: (url: string) => void;
}> {
  const config = loadConfig();
  if (!config) {
    throw new Error("No project folder configured. Run `codeview init <project-path>` first.");
  }
  const host = options.host ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
    throw new Error("Codeview only binds to loopback addresses.");
  }
  const port = options.port ?? config.port ?? 17860;
  const authBootstrap = await ensureAuthBootstrap();
  let publicBaseUrl: string;

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const baseUrl = publicBaseUrl;
    try {
      if (await handleOAuthRequest(req, res, url, baseUrl)) return;
    } catch {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify({ error: "server_error" }));
      return;
    }
    if (url.pathname !== "/mcp") {
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const authHeader = req.headers.authorization;
    const bearer = authHeader?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
    const auth = bearer ? verifyAccessToken(bearer) : undefined;
    const metadataUrl = `${baseUrl}/.well-known/oauth-protected-resource`;
    if (!auth || auth.issuer !== baseUrl || auth.resource !== `${baseUrl}/mcp`) {
      if (await sendChatGptToolAuthError(req, res, metadataUrl, "invalid_token")) return;
      res.statusCode = 401;
      res.setHeader(
        "www-authenticate",
        `Bearer resource_metadata="${metadataUrl}", scope="codeview:read"`,
      );
      res.setHeader("cache-control", "no-store");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (!auth.scopes.includes("codeview:read")) {
      if (await sendChatGptToolAuthError(req, res, metadataUrl, "insufficient_scope")) return;
      res.statusCode = 403;
      res.setHeader(
        "www-authenticate",
        `Bearer error="insufficient_scope", scope="codeview:read", resource_metadata="${metadataUrl}"`,
      );
      res.setHeader("cache-control", "no-store");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "insufficient_scope" }));
      return;
    }
    if (!allowMcpRequest(auth.clientId)) {
      res.statusCode = 429;
      res.setHeader("retry-after", "60");
      res.setHeader("cache-control", "no-store");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "rate_limited" }));
      return;
    }

    const currentConfig = loadConfig();
    if (!currentConfig) {
      res.statusCode = 503;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "No project folder is currently configured." }));
      return;
    }
    const server = createCodeviewMcpServer(currentConfig.projectRoot);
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
      if (
        parsedBody &&
        typeof parsedBody === "object" &&
        "method" in parsedBody &&
        parsedBody.method === "tools/list"
      ) {
        const chunks: Buffer[] = [];
        let writeHeadArgs: unknown[] | undefined;
        const originalEnd = res.end.bind(res);
        const originalWriteHead = res.writeHead.bind(res);
        res.writeHead = ((...args: unknown[]) => {
          writeHeadArgs = args;
          return res;
        }) as typeof res.writeHead;
        res.write = ((chunk: string | Uint8Array) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          return true;
        }) as typeof res.write;
        res.end = ((chunk?: string | Uint8Array, ...args: unknown[]) => {
          if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          let output = Buffer.concat(chunks);
          try {
            const payload = JSON.parse(output.toString("utf8")) as {
              result?: { tools?: Array<Record<string, unknown>> };
            };
            for (const tool of payload.result?.tools ?? []) {
              const schemes = [{ type: "oauth2", scopes: ["codeview:read"] }];
              tool.securitySchemes = schemes;
              const meta =
                tool._meta && typeof tool._meta === "object"
                  ? (tool._meta as Record<string, unknown>)
                  : {};
              tool._meta = { ...meta, securitySchemes: schemes };
            }
            output = Buffer.from(JSON.stringify(payload));
            res.removeHeader("content-length");
            res.setHeader("content-length", output.length);
          } catch {
            // Preserve non-JSON transport output unchanged.
          }
          const explicitHeaders = writeHeadArgs?.at(-1);
          if (explicitHeaders && typeof explicitHeaders === "object") {
            (explicitHeaders as Record<string, string | number>)["content-length"] = output.length;
          }
          if (writeHeadArgs) Reflect.apply(originalWriteHead, res, writeHeadArgs);
          return originalEnd(output, ...(args as never[]));
        }) as typeof res.end;
      }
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
  publicBaseUrl = `http://${host === "::1" ? "[::1]" : host}:${actualPort}`;

  return {
    url,
    credentialsPath: authBootstrap.credentialsPath,
    projectRoot: config.projectRoot,
    setPublicUrl: (input) => {
      const parsed = new URL(input);
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/"
      ) {
        throw new Error("Public Codeview URL must be an HTTPS origin.");
      }
      publicBaseUrl = parsed.origin;
    },
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        httpServer.close((err) => (err ? reject(err) : resolve())),
      );
      closeAuthDatabase();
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
