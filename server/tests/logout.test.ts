import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'choirfriend-logout-'));
process.env.DATABASE_FILE = join(dir, 'test.db');
process.env.SESSION_SECRET = 'test-only-secret';
process.env.NODE_ENV = 'test';
process.env.AUTH_SGMC_IDENTITY_ENABLED = 'true';
process.env.AUTH_SGMC_IDENTITY_PUBLIC_URL = 'https://identity.choir.example';
process.env.AUTH_SGMC_IDENTITY_VERIFY_URL = 'http://127.0.0.1:9/verify';
process.env.AUTH_OIDC_ENABLED = 'false';
delete process.env.AUTH_SGMC_IDENTITY_COOKIE_DOMAIN;

const { default: Fastify } = await import('fastify');
const { default: cookie } = await import('@fastify/cookie');
const { authRoutes } = await import('../src/auth/routes.ts');
const { sharedCookieDomain } = await import('../src/auth/providers/sgmc-identity.ts');

test('the shared cookie domain is the parent of the identity host', () => {
  assert.equal(sharedCookieDomain('https://identity.sgmc.org.uk'), '.sgmc.org.uk');
  assert.equal(sharedCookieDomain('https://identity.choir.example/'), '.choir.example');
  assert.equal(sharedCookieDomain('http://localhost:3050'), undefined);
  assert.equal(sharedCookieDomain('http://127.0.0.1:3050'), undefined);
});

test('POST /auth/logout expires the identity cookie on the shared domain', async () => {
  const app = Fastify();
  await app.register(cookie, { secret: 'test-only-secret' });
  await app.register(authRoutes, { prefix: '/auth' });

  const res = await app.inject({ method: 'POST', url: '/auth/logout', cookies: { sgmc_token: 'stale' } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { signedIn: false });

  const cleared = res.cookies.find((c) => c.name === 'sgmc_token');
  assert.ok(cleared, 'sgmc_token is in Set-Cookie');
  assert.equal(cleared.value, '');
  assert.equal(cleared.domain, '.choir.example');
  assert.equal(cleared.path, '/');
  assert.ok(cleared.expires && cleared.expires.getTime() < Date.now(), 'expiry is in the past');
  await app.close();
});
