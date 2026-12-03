/**
 * Manage API tokens (see src/db/apiTokens.ts).
 *
 *   node --env-file=../.env src/tools/api-token.ts create <email> <label>
 *   node --env-file=../.env src/tools/api-token.ts list
 *   node --env-file=../.env src/tools/api-token.ts revoke <id>
 *
 * The member must have signed in to choirfriend at least once. A token acts
 * with that member's roles as identity last reported them.
 */
import { createApiToken, listApiTokens, revokeApiToken } from '../db/apiTokens.ts';

const [, , cmd, ...args] = process.argv;
const fmt = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '-');

if (cmd === 'create' && args.length >= 2) {
  const [email, ...label] = args;
  const { id, token } = createApiToken(email, label.join(' '));
  console.log(`token #${id} for ${email} (shown once, store it now):\n${token}`);
} else if (cmd === 'list') {
  for (const t of listApiTokens()) {
    console.log(`#${t.id}  ${t.email}  "${t.label}"  created ${fmt(t.created_at)}  used ${fmt(t.last_used_at)}${t.revoked_at ? `  REVOKED ${fmt(t.revoked_at)}` : ''}`);
  }
} else if (cmd === 'revoke' && args[0] && Number.isInteger(Number(args[0]))) {
  console.log(revokeApiToken(Number(args[0])) ? `revoked #${args[0]}` : `no active token #${args[0]}`);
} else {
  console.error('usage: api-token.ts create <email> <label> | list | revoke <id>');
  process.exit(2);
}
