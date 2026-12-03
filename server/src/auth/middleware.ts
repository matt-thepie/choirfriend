/**
 * Auth middleware. Walks every registered provider until one recognises
 * the request, attaches the user to req, otherwise responds 401.
 *
 * Dev-mode bypass: when NODE_ENV !== 'production' AND DEV_AUTH_BYPASS=true,
 * unauthenticated requests are treated as a synthetic dev user. Lets matt
 * test annotation persistence locally without /etc/hosts trickery to share
 * cookies with identity.sgmc.org.uk. The bypass refuses to activate in
 * production regardless of the env var — see resolveDevBypass below.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { listProviders } from './index.ts';
import { setUserSectionId, upsertUserByEmail } from '../db/index.ts';
import { sectionIdForVoicePart } from '../db/sections.ts';
import { getConfig } from '../config.ts';
import { userForApiToken } from '../db/apiTokens.ts';
import type { AuthUser } from './types.ts';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser & { internalId: number };
  }
}

function resolveDevBypass(): AuthUser | null {
  if (process.env.NODE_ENV === 'production') return null;
  if (process.env.DEV_AUTH_BYPASS !== 'true') return null;
  const email = process.env.DEV_AUTH_EMAIL ?? 'dev@choirfriend.local';
  const displayName = process.env.DEV_AUTH_NAME ?? 'Dev User';
  // Comma-separated role override so the dev bypass can pretend to be a
  // committee member or admin when exercising role-gated endpoints. Default
  // is just plain 'member' so we don't accidentally permit too much.
  const groups = (process.env.DEV_AUTH_ROLES ?? 'member')
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r.length > 0);
  return {
    providerUserId: email,
    email,
    displayName,
    groups,
    // Pretend identity supplied a part (e.g. DEV_AUTH_VOICE_PART=t2) to test the lock.
    voicePart: process.env.DEV_AUTH_VOICE_PART,
    raw: { devBypass: true },
  };
}

/** Does the user hold any admin role from config.adminRoles? */
export function isAdmin(user: { groups: string[] }): boolean {
  const { adminRoles } = getConfig();
  if (adminRoles.length === 0) return false;
  const userGroups = new Set(user.groups.map((g) => g.toLowerCase()));
  return adminRoles.some((r) => userGroups.has(r));
}

/** Admins manage every file; members manage only files they uploaded. */
export function canManageFile(user: { groups: string[]; internalId: number }, file: { created_by_user_id: number | null }): boolean {
  return isAdmin(user) || (file.created_by_user_id !== null && file.created_by_user_id === user.internalId);
}

/** May this user see editable scores (kind='score')? Admins always can; so can
 *  anyone holding a role in config.scoreRoles (the MD, section admins). */
export function canSeeScores(user: { groups: string[] }): boolean {
  if (isAdmin(user)) return true;
  const { scoreRoles } = getConfig();
  const userGroups = new Set(user.groups.map((g) => g.toLowerCase()));
  return scoreRoles.some((r) => userGroups.has(r));
}

/** A member acting through an API token (`Authorization: Bearer cf_…`),
 *  with the roles stored on their row. See db/apiTokens.ts. */
function resolveApiToken(req: FastifyRequest): AuthUser | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(cf_\S+)$/i.exec(header.trim());
  if (!match) return null;
  const tokenUser = userForApiToken(match[1]);
  if (!tokenUser) return null;
  return {
    providerUserId: tokenUser.email,
    email: tokenUser.email,
    displayName: tokenUser.displayName ?? tokenUser.email,
    groups: tokenUser.roles,
    raw: { apiToken: true },
  };
}

export async function resolveUser(req: FastifyRequest): Promise<AuthUser | null> {
  const tokenUser = resolveApiToken(req);
  if (tokenUser) return tokenUser;
  for (const provider of listProviders()) {
    const user = await provider.identifyUser(req);
    if (user) return user;
  }
  return resolveDevBypass();
}

/**
 * Use with `app.get('/x', { preHandler: requireAuth }, handler)`.
 * On success, req.user is set. On failure, replies 401 and the handler
 * never runs.
 */
export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const user = await resolveUser(req);
  if (!user) {
    reply.code(401).send({ error: 'unauthenticated' });
    return;
  }
  req.user = { ...user, internalId: syncUser(user) };
}

/** True when the identity provider owns this member's part, so choirfriend
 *  must not let them change it locally. */
export function partFromIdentity(user: AuthUser): boolean {
  return typeof user.voicePart === 'string' && sectionIdForVoicePart(user.voicePart) !== null;
}

/** Upsert the local user row and, when the provider supplies a voice part,
 *  make it the member's section so identity stays the source of truth. */
export function syncUser(user: AuthUser): number {
  const internalId = upsertUserByEmail({
    email: user.email,
    displayName: user.displayName,
    roles: user.groups,
  });
  if (typeof user.voicePart === 'string') {
    const sectionId = sectionIdForVoicePart(user.voicePart);
    if (sectionId !== null) setUserSectionId(internalId, sectionId);
  }
  return internalId;
}

/**
 * 401 if not signed in, 403 if signed in but not an admin (per
 * config.adminRoles). On success req.user is set as with requireAuth.
 */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return; // requireAuth already responded with 401
  if (!req.user || !isAdmin(req.user)) {
    reply.code(403).send({ error: 'forbidden', message: 'admin role required' });
  }
}
