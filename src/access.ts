import { createPublicKey, type KeyObject, verify } from 'node:crypto';

async function keys(team: string) {
  const response = await fetch(`https://${team}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (response.status !== 200) throw new Error('Access keys unavailable');
  const found = new Map<string, KeyObject>();
  const { keys } = await response.json();
  if (!Array.isArray(keys)) throw new Error('Invalid Access keys');
  for (const key of keys) {
    if (key.kty !== 'RSA' || (key.alg && key.alg !== 'RS256') || (key.use && key.use !== 'sig')) continue;
    if (typeof key.kid !== 'string' || !key.kid || found.has(key.kid)) throw new Error('Invalid Access key id');
    found.set(key.kid, createPublicKey({ key, format: 'jwk' }));
  }
  if (!found.size) throw new Error('No Access keys');
  return found;
}

function decode(part: string) {
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw new Error('Invalid JWT encoding');
  return bytes;
}

/** One cache per team configuration. Share even the first fetch, but never reuse a failed fetch. */
export function access(env: NodeJS.ProcessEnv) {
  const team = env.CONSOLE_ACCESS_TEAM?.trim();
  const aud = env.CONSOLE_ACCESS_AUD?.trim();
  const origin = env.CONSOLE_ORIGIN?.trim();
  const writers = env.CONSOLE_WRITERS?.split(',')
    .map((email) => email.trim())
    .filter(Boolean);
  if (!team || !aud || !origin || !writers?.length) return;
  if (!/^[a-z0-9.-]+$/i.test(team) || !URL.canParse(origin) || new URL(origin).origin !== origin || origin === 'null')
    return;
  let held: Promise<Map<string, KeyObject>> | undefined;
  let until = 0;
  return async (from: string | undefined, token: string | undefined) => {
    if (from !== origin) return { reason: 'origin' };
    if (!token) return { reason: 'no_token' };
    try {
      const parts = token.split('.');
      const [head, body, signature] = parts;
      if (parts.length !== 3 || !head || !body || !signature) return { reason: 'invalid_token' };
      const { alg, kid } = JSON.parse(decode(head).toString());
      if (alg !== 'RS256' || typeof kid !== 'string' || !kid) return { reason: 'invalid_token' };
      if (!held || Date.now() >= until) {
        until = Date.now() + 3_600_000;
        held = keys(team).catch((error) => {
          held = undefined;
          throw error;
        });
      }
      const key = (await held).get(kid);
      if (!key || !verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, decode(signature)))
        return { reason: 'signature' };
      const claims = JSON.parse(decode(body).toString());
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!audiences.every((tag: unknown) => typeof tag === 'string') || !audiences.includes(aud))
        return { reason: 'audience' };
      if (!Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000) return { reason: 'expired' };
      const email: unknown = claims.email;
      if (typeof email !== 'string' || !writers.includes(email)) return { reason: 'not_allowed' };
      return { email };
    } catch {
      return { reason: 'invalid_token' };
    }
  };
}
