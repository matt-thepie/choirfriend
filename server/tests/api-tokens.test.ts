import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'choirfriend-tokens-'));
process.env.DATABASE_FILE = join(dir, 'test.db');
process.env.SESSION_SECRET = 'test-only-secret';
process.env.NODE_ENV = 'test';
process.env.AUTH_SGMC_IDENTITY_ENABLED = 'false';
process.env.AUTH_OIDC_ENABLED = 'false';
process.env.ADMIN_ROLES = 'admin';
delete process.env.DEV_AUTH_BYPASS;

const { default: Fastify } = await import('fastify');
const { upsertUserByEmail } = await import('../src/db/index.ts');
const { createApiToken, revokeApiToken } = await import('../src/db/apiTokens.ts');
const { requireAuth, requireAdmin } = await import('../src/auth/middleware.ts');

upsertUserByEmail({ email: 'md@choir.example', displayName: 'MD', roles: ['admin'] });
upsertUserByEmail({ email: 'tenor@choir.example', displayName: 'Tenor', roles: ['member'] });

const app = Fastify();
app.get('/who', { preHandler: requireAuth }, async (req) => ({ email: req.user!.email, groups: req.user!.groups }));
app.get('/admin', { preHandler: requireAdmin }, async () => ({ ok: true }));

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

test('a valid token signs in as its member with their stored roles', async () => {
  const { token } = createApiToken('md@choir.example', 'test');
  const res = await app.inject({ url: '/who', headers: bearer(token) });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { email: 'md@choir.example', groups: ['admin'] });
  assert.equal((await app.inject({ url: '/admin', headers: bearer(token) })).statusCode, 200);
});

test("a member's token gets no admin rights", async () => {
  const { token } = createApiToken('tenor@choir.example', 'test');
  assert.equal((await app.inject({ url: '/admin', headers: bearer(token) })).statusCode, 403);
});

test('unknown, malformed and revoked tokens are rejected', async () => {
  assert.equal((await app.inject({ url: '/who', headers: bearer('cf_nope') })).statusCode, 401);
  assert.equal((await app.inject({ url: '/who', headers: bearer('not-a-token') })).statusCode, 401);
  const { id, token } = createApiToken('md@choir.example', 'revoke me');
  assert.ok(revokeApiToken(id));
  assert.equal((await app.inject({ url: '/who', headers: bearer(token) })).statusCode, 401);
});

test('creating a token for an unknown member fails', () => {
  assert.throws(() => createApiToken('nobody@choir.example', 'x'), /no user/);
});
