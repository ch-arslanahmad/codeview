import { AUTH_CLIENTS, rotateBootstrapClientSecret } from "./bootstrap.js";
import { hashToken, randomToken } from "./core.js";
import { getAuthDatabase } from "./storage.js";

export type OAuthClientStatus = {
  id: string;
  name: string;
  connected: boolean;
  activeAccessTokens: number;
  activeRefreshTokens: number;
  expiresAt: string | null;
};

export function normalizeOAuthClientId(input: string): string | undefined {
  const key = input.trim().toLowerCase();
  const aliases: Record<string, string> = {
    google: "gemini",
    "google gemini": "gemini",
    "claude web": "claude",
    "chatgpt web": "chatgpt",
  };
  const resolved = aliases[key] ?? key;
  return AUTH_CLIENTS.some((client) => client.id === resolved) ? resolved : undefined;
}

function revokeClientAccess(clientId: string): void {
  const db = getAuthDatabase();
  db.prepare("DELETE FROM auth_codes WHERE client_id = ?").run(clientId);
  db.prepare("UPDATE auth_tokens SET revoked = 1 WHERE client_id = ?").run(clientId);
  for (const session of db
    .prepare("SELECT session_hash, request_json FROM auth_sessions")
    .all() as Array<{ session_hash: string; request_json: string }>) {
    try {
      const request = JSON.parse(session.request_json) as { clientId?: string };
      if (request.clientId === clientId)
        db.prepare("DELETE FROM auth_sessions WHERE session_hash = ?").run(session.session_hash);
    } catch {
      db.prepare("DELETE FROM auth_sessions WHERE session_hash = ?").run(session.session_hash);
    }
  }
}

export function getOAuthClientStatus(): OAuthClientStatus[] {
  const db = getAuthDatabase();
  const counts = db
    .prepare(
      `SELECT client_id,
        SUM(CASE WHEN token_type = 'access' AND revoked = 0 AND expires_at > ? THEN 1 ELSE 0 END) AS access_count,
        SUM(CASE WHEN token_type = 'refresh' AND revoked = 0 AND expires_at > ? THEN 1 ELSE 0 END) AS refresh_count,
        MAX(CASE WHEN token_type = 'refresh' AND revoked = 0 AND expires_at > ? THEN expires_at ELSE NULL END) AS expires_at
       FROM auth_tokens GROUP BY client_id`,
    )
    .all(Date.now(), Date.now(), Date.now()) as Array<{
    client_id: string;
    access_count: number;
    refresh_count: number;
    expires_at: number | null;
  }>;
  const byClient = new Map(counts.map((row) => [row.client_id, row]));
  return AUTH_CLIENTS.map((client) => {
    const count = byClient.get(client.id);
    const activeAccessTokens = count?.access_count ?? 0;
    const activeRefreshTokens = count?.refresh_count ?? 0;
    return {
      id: client.id,
      name: client.name,
      connected: activeRefreshTokens > 0,
      activeAccessTokens,
      activeRefreshTokens,
      expiresAt: count?.expires_at ? new Date(count.expires_at).toISOString() : null,
    };
  });
}

export function revokeOAuthClient(clientId: string): boolean {
  const resolved = normalizeOAuthClientId(clientId);
  if (!resolved) return false;
  const db = getAuthDatabase();
  const revoke = db.transaction(() => {
    revokeClientAccess(resolved);
  });
  revoke();
  return true;
}

export function rotateOAuthClientSecret(clientId: string): boolean {
  const resolved = normalizeOAuthClientId(clientId);
  if (!resolved) return false;
  const secret = randomToken();
  const previousSecret = rotateBootstrapClientSecret(resolved, secret);
  const db = getAuthDatabase();
  try {
    const rotate = db.transaction(() => {
      db.prepare("UPDATE auth_clients SET client_secret_hash = ? WHERE client_id = ?").run(
        hashToken(secret),
        resolved,
      );
      revokeClientAccess(resolved);
    });
    rotate();
  } catch (error) {
    rotateBootstrapClientSecret(resolved, previousSecret);
    throw error;
  }
  return true;
}
