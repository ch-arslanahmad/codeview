import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "../config.js";

let cached: Database.Database | undefined;
let cachedPath: string | undefined;

export function getAuthDatabase(): Database.Database {
  const dir = getConfigDir();
  const dbPath = path.join(dir, "auth.sqlite");
  if (cached?.open && cachedPath === dbPath) return cached;
  if (cached?.open) cached.close();
  cached = undefined;
  cachedPath = undefined;

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Best effort on platforms without POSIX mode bits.
  }

  const fd = fs.openSync(dbPath, "a", 0o600);
  fs.closeSync(fd);
  try {
    fs.chmodSync(dbPath, 0o600);
  } catch {
    // Best effort on platforms without POSIX mode bits.
  }
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      client_secret_hash TEXT NOT NULL,
      redirect_uris TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      session_hash TEXT PRIMARY KEY,
      csrf_hash TEXT NOT NULL,
      request_json TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_codes (
      code_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES auth_clients(client_id),
      redirect_uri TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      challenge TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_tokens (
      token_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES auth_clients(client_id),
      token_type TEXT NOT NULL CHECK(token_type IN ('access', 'refresh')),
      issuer TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0, 1)),
      last_used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS auth_tokens_client_idx ON auth_tokens(client_id);
  `);
  const schemaVersion = db
    .prepare("SELECT value FROM auth_meta WHERE key = 'schema-version'")
    .get() as { value: string } | undefined;
  if (!schemaVersion) {
    db.prepare("INSERT INTO auth_meta (key, value) VALUES ('schema-version', '1')").run();
  } else if (Number(schemaVersion.value) > 1) {
    db.close();
    throw new Error("OAuth database schema is newer than this Codeview version.");
  }
  cached = db;
  cachedPath = dbPath;
  return db;
}

export function closeAuthDatabase(): void {
  if (cached?.open) cached.close();
  cached = undefined;
  cachedPath = undefined;
}

export function resetAuthDatabaseForTests(): void {
  closeAuthDatabase();
}
