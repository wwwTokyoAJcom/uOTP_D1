import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../app-types';
import { base64UrlDecodeString, base64UrlDecodeToBytes } from '../utils/encoding';
import { ApiError } from '../utils/errors';
import { errorFields, log } from '../utils/logger';

interface AccessJwk extends JsonWebKey {
  kid?: string;
}

interface JwksCache {
  url: string;
  fetchedAt: number;
  keys: Map<string, Promise<CryptoKey>>;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
let jwksCache: JwksCache | null = null;

async function loadJwks(url: string, force: boolean): Promise<JwksCache> {
  if (!force && jwksCache && jwksCache.url === url && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) return jwksCache;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`JWKS fetch failed with ${res.status}`);
  const body = (await res.json()) as { keys?: AccessJwk[] };
  const keys = new Map<string, Promise<CryptoKey>>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    keys.set(jwk.kid, crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
  }
  jwksCache = { url, fetchedAt: Date.now(), keys };
  return jwksCache;
}

export interface AccessClaims {
  email?: string;
  sub?: string;
}

/** Verifies a Cloudflare Access application token (RS256) against the team JWKS. */
export async function verifyAccessJwt(token: string, teamDomain: string, audience: string, nowSec: number): Promise<AccessClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];
  const header = JSON.parse(base64UrlDecodeString(rawHeader)) as { alg?: string; kid?: string };
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Unsupported token header');

  const url = `${teamDomain}/cdn-cgi/access/certs`;
  let key = (await loadJwks(url, false)).keys.get(header.kid);
  if (!key) key = (await loadJwks(url, true)).keys.get(header.kid); // signing key rotation
  if (!key) throw new Error('Unknown signing key');

  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    await key,
    base64UrlDecodeToBytes(rawSignature),
    new TextEncoder().encode(`${rawHeader}.${rawPayload}`),
  );
  if (!valid) throw new Error('Invalid signature');

  const payload = JSON.parse(base64UrlDecodeString(rawPayload)) as {
    iss?: string; aud?: string | string[]; exp?: number; nbf?: number; email?: string; sub?: string;
  };
  if (payload.iss !== teamDomain) throw new Error('Unexpected issuer');
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(audience)) throw new Error('Unexpected audience');
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < nowSec) throw new Error('Token expired');
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > nowSec) throw new Error('Token not yet valid');
  return { email: payload.email, sub: payload.sub };
}

/**
 * Admin routes trust only a verified Access JWT, never the mere presence of Access headers
 * (blocks requests that bypass Access). MVP: every authenticated admin can manage all projects.
 */
export const adminAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.env.ADMIN_AUTH_DISABLED === 'true') {
    c.set('adminEmail', null);
    return next();
  }
  const teamDomain = c.env.ACCESS_TEAM_DOMAIN?.replace(/\/+$/, '');
  const audience = c.env.ACCESS_AUD;
  if (!teamDomain || !audience) {
    log('error', 'admin_auth_not_configured', { request_id: c.get('requestId') });
    throw new ApiError('UNAUTHORIZED');
  }
  const token = c.req.header('Cf-Access-Jwt-Assertion');
  if (!token) throw new ApiError('UNAUTHORIZED');
  try {
    const claims = await verifyAccessJwt(token, teamDomain, audience, Math.floor(Date.now() / 1000));
    c.set('adminEmail', claims.email ?? null);
  } catch (error) {
    log('warn', 'admin_auth_failed', { request_id: c.get('requestId'), ...errorFields(error) });
    throw new ApiError('UNAUTHORIZED');
  }
  await next();
};
