import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "../config.js";
import { hashPassword, hashToken, randomToken } from "./core.js";
import { getAuthDatabase } from "./storage.js";

export const AUTH_CLIENTS = [
  {
    id: "claude",
    name: "Claude",
    redirects: ["https://claude.ai/api/mcp/auth_callback"],
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    redirects: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  },
  {
    id: "gemini",
    name: "Gemini",
    redirects: [
      "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-2bf5c976f6ac4f92e21668d9",
    ],
  },
] as const;

type BootstrapFile = {
  ownerPassword: string;
  clients: Record<string, string>;
};

function credentialsPath(): string {
  return path.join(getConfigDir(), "oauth-credentials.json");
}

function writePrivateFile(filePath: string, content: string): void {
  const tempPath = `${filePath}.tmp-${process.pid}-${randomToken(6)}`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  try {
    fs.renameSync(tempPath, filePath);
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

export function rotateBootstrapClientSecret(clientId: string, secret: string): string {
  const filePath = credentialsPath();
  const current = JSON.parse(fs.readFileSync(filePath, "utf8")) as BootstrapFile;
  if (!AUTH_CLIENTS.some((client) => client.id === clientId))
    throw new Error("Unknown OAuth client.");
  const previous = current.clients[clientId];
  current.clients[clientId] = secret;
  writePrivateFile(filePath, `${JSON.stringify(current, null, 2)}\n`);
  return previous!;
}

export async function ensureAuthBootstrap(): Promise<{ credentialsPath: string }> {
  const filePath = credentialsPath();
  const db = getAuthDatabase();
  const initialized = db.prepare("SELECT value FROM auth_meta WHERE key = 'bootstrap-v1'").get() as
    | { value: string }
    | undefined;
  const fileExists = fs.existsSync(filePath);

  if (initialized && !fileExists) {
    throw new Error(
      `OAuth credentials file is missing from private application state. Refusing to regenerate client secrets.`,
    );
  }

  let bootstrap: BootstrapFile;
  if (fileExists) {
    const fileStat = fs.lstatSync(filePath);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new Error("OAuth credentials path is not a regular file.");
    }
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Best effort on platforms without POSIX mode bits.
    }
    try {
      bootstrap = JSON.parse(fs.readFileSync(filePath, "utf8")) as BootstrapFile;
    } catch {
      throw new Error("OAuth credentials file is invalid. Refusing to overwrite it.");
    }
    if (
      typeof bootstrap.ownerPassword !== "string" ||
      !bootstrap.ownerPassword ||
      !bootstrap.clients ||
      AUTH_CLIENTS.some((client) => typeof bootstrap.clients[client.id] !== "string")
    ) {
      throw new Error("OAuth credentials file is incomplete. Refusing to overwrite it.");
    }
  } else {
    const envPassword = process.env.CODEVIEW_OWNER_PASSWORD;
    bootstrap = {
      ownerPassword: envPassword || randomToken(24),
      clients: Object.fromEntries(AUTH_CLIENTS.map((client) => [client.id, randomToken()])),
    };
    fs.mkdirSync(getConfigDir(), { recursive: true, mode: 0o700 });
    writePrivateFile(filePath, `${JSON.stringify(bootstrap, null, 2)}\n`);
  }

  const ownerExists = db.prepare("SELECT id FROM auth_owner WHERE id = 1").get();
  const ownerHash = ownerExists ? undefined : await hashPassword(bootstrap.ownerPassword);
  const transaction = db.transaction(() => {
    const owner = db.prepare("SELECT id FROM auth_owner WHERE id = 1").get();
    if (!owner && ownerHash)
      db.prepare("INSERT INTO auth_owner (id, password_hash) VALUES (1, ?)").run(ownerHash);
    for (const client of AUTH_CLIENTS) {
      const existing = db
        .prepare("SELECT client_id FROM auth_clients WHERE client_id = ?")
        .get(client.id);
      if (!existing) {
        db.prepare(
          "INSERT INTO auth_clients (client_id, client_name, client_secret_hash, redirect_uris) VALUES (?, ?, ?, ?)",
        ).run(
          client.id,
          client.name,
          hashToken(bootstrap.clients[client.id]!),
          JSON.stringify(client.redirects),
        );
      }
    }
    db.prepare(
      "INSERT OR REPLACE INTO auth_meta (key, value) VALUES ('bootstrap-v1', 'ready')",
    ).run();
  });
  transaction();
  return { credentialsPath: filePath };
}
