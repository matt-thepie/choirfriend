/**
 * API tokens: let a script or an MCP server act as an existing member without
 * a browser session. A token is sent as `Authorization: Bearer cf_…` and acts
 * with the roles stored on that member's row, i.e. the roles identity gave
 * them the last time they signed in. Only a SHA-256 hash is stored; the token
 * itself is shown once, when it is created (src/tools/api-token.ts).
 */

import { createHash, randomBytes } from 'node:crypto';
import { db } from './index.ts';

db.exec(`
  CREATE TABLE IF NOT EXISTS api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    last_used_at INTEGER,
    revoked_at INTEGER
  );
`);

const PREFIX = 'cf_';

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface TokenUser {
  userId: number;
  email: string;
  displayName: string | null;
  roles: string[];
}

const lookupStmt = db.prepare(`
  SELECT t.id AS token_id, u.id AS user_id, u.email, u.display_name, u.roles
  FROM api_tokens t JOIN users u ON u.id = t.user_id
  WHERE t.token_hash = ? AND t.revoked_at IS NULL
`);
const touchStmt = db.prepare(`UPDATE api_tokens SET last_used_at = unixepoch() WHERE id = ?`);

/** The member a token acts as, or null if it is unknown or revoked. */
export function userForApiToken(token: string): TokenUser | null {
  if (!token.startsWith(PREFIX)) return null;
  const row = lookupStmt.get(hash(token)) as
    | { token_id: number; user_id: number; email: string; display_name: string | null; roles: string }
    | undefined;
  if (!row) return null;
  touchStmt.run(row.token_id);
  let roles: string[] = [];
  try {
    const parsed = JSON.parse(row.roles);
    if (Array.isArray(parsed)) roles = parsed.filter((r): r is string => typeof r === 'string');
  } catch { /* treat bad JSON as no roles */ }
  return { userId: row.user_id, email: row.email, displayName: row.display_name, roles };
}

/** Create a token for the member with this email. Returns the token, which is
 *  not stored and cannot be shown again. */
export function createApiToken(email: string, label: string): { id: number; token: string } {
  const user = db.prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE`).get(email) as { id: number } | undefined;
  if (!user) throw new Error(`no user with email ${email}: they must sign in to choirfriend once first`);
  const token = PREFIX + randomBytes(32).toString('base64url');
  const { id } = db
    .prepare(`INSERT INTO api_tokens (user_id, label, token_hash) VALUES (?, ?, ?) RETURNING id`)
    .get(user.id, label, hash(token)) as { id: number };
  return { id, token };
}

export function listApiTokens(): Array<{ id: number; email: string; label: string; created_at: number; last_used_at: number | null; revoked_at: number | null }> {
  return db.prepare(`
    SELECT t.id, u.email, t.label, t.created_at, t.last_used_at, t.revoked_at
    FROM api_tokens t JOIN users u ON u.id = t.user_id ORDER BY t.id
  `).all() as never;
}

export function revokeApiToken(id: number): boolean {
  return Number(db.prepare(`UPDATE api_tokens SET revoked_at = unixepoch() WHERE id = ? AND revoked_at IS NULL`).run(id).changes) > 0;
}
