import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/index';
import { verifyAccessJwt } from '../src/middleware/admin-auth';
import { runCleanup } from '../src/scheduled';
import { base64UrlEncodeString, bytesToBase64 } from '../src/utils/encoding';
import { T0, call, code, createProject, enroll, resetDb, setNow, step } from './helpers';

beforeEach(async () => {
  await resetDb();
  setNow(T0);
});
afterEach(() => vi.restoreAllMocks());

describe('projects and keys', () => {
  it('creates, lists, updates projects with active user counts', async () => {
    const { projectId, apiKey } = await createProject('Shop', 'ShopIssuer');
    await enroll(apiKey, 'u1');
    const list = await call('/admin/api/projects');
    expect(list.json.data.items).toEqual([
      expect.objectContaining({ id: projectId, name: 'Shop', issuer: 'ShopIssuer', status: 'ACTIVE', active_users: 1 }),
    ]);
    const patched = await call(`/admin/api/projects/${projectId}`, { method: 'PATCH', body: { name: 'Shop2', status: 'DISABLED' } });
    expect(patched.json.data).toMatchObject({ name: 'Shop2', issuer: 'ShopIssuer', status: 'DISABLED' });
    expect((await call(`/admin/api/projects/${projectId}`, { method: 'PATCH', body: { status: 'NOPE' } })).status).toBe(400);
    expect((await call('/admin/api/projects/prj_aaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await call('/admin/api/projects', { body: { name: '', issuer: 'x' } })).status).toBe(400);
  });

  it('issues keys (raw value once) and revokes them', async () => {
    const { projectId } = await createProject();
    const k = await call(`/admin/api/projects/${projectId}/keys`, { body: { name: 'backend', expires_at: null } });
    expect(k.status).toBe(201);
    expect(k.json.data.api_key).toMatch(/^sk_project_[A-Z2-7]{52}$/);
    expect(k.json.data.key).toMatchObject({ name: 'backend', key_hint: k.json.data.api_key.slice(-4), revoked_at: null });
    const list = await call(`/admin/api/projects/${projectId}/keys`);
    expect(JSON.stringify(list.json)).not.toContain(k.json.data.api_key);
    expect(list.json.data.items[0]).not.toHaveProperty('key_hash');
    const del = await call(`/admin/api/projects/${projectId}/keys/${k.json.data.key.id}`, { method: 'DELETE' });
    expect(del.json.data.key.revoked_at).toBe(T0);
    expect((await call(`/admin/api/projects/${projectId}/keys`, { body: { name: 'x', expires_at: T0 - 1 } })).status).toBe(400);
  });
});

describe('users, logs, stats, overview', () => {
  it('lists users without secrets, filters and paginates', async () => {
    const { projectId, apiKey } = await createProject();
    for (let i = 0; i < 5; i++) {
      setNow(T0 + i);
      await enroll(apiKey, `user${i}`, T0 + i * 30);
    }
    setNow(T0 + 200);
    await call('/v1/totp/setup', { apiKey, body: { user_id: 'pending1', account_name: 'p' } });
    const p1 = await call(`/admin/api/projects/${projectId}/users?limit=4`);
    expect(p1.json.data.items).toHaveLength(4);
    expect(JSON.stringify(p1.json)).not.toMatch(/encrypted_secret|encryption_iv/);
    const p2 = await call(`/admin/api/projects/${projectId}/users?limit=4&cursor=${p1.json.data.next_cursor}`);
    expect(p2.json.data.items).toHaveLength(2);
    expect(p2.json.data.next_cursor).toBeNull();
    const ids = [...p1.json.data.items, ...p2.json.data.items].map((u: { user_id: string }) => u.user_id);
    expect(new Set(ids).size).toBe(6);
    const pending = await call(`/admin/api/projects/${projectId}/users?status=PENDING`);
    expect(pending.json.data.items.map((u: { user_id: string }) => u.user_id)).toEqual(['pending1']);
    const prefix = await call(`/admin/api/projects/${projectId}/users?user_id=user`);
    expect(prefix.json.data.items).toHaveLength(5);
    expect((await call(`/admin/api/projects/${projectId}/users?user_id=%25`)).json.data.items).toHaveLength(0); // LIKE wildcard escaped
    expect((await call(`/admin/api/projects/${projectId}/users?cursor=garbage`)).status).toBe(400);
  });

  it('logs filter + pagination, stats and overview aggregate correctly', async () => {
    const { projectId, apiKey } = await createProject();
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c1', code: '000000' } });
    await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c2', code: await code(secret, step(T0) + 1) } });

    const fails = await call(`/admin/api/projects/${projectId}/logs?result=FAIL`);
    expect(fails.json.data.items).toEqual([expect.objectContaining({ event: 'VERIFY', result: 'FAIL', error_code: 'INVALID_OTP', challenge_id: 'c1' })]);
    const page1 = await call(`/admin/api/projects/${projectId}/logs?limit=2`);
    expect(page1.json.data.items).toHaveLength(2);
    const page2 = await call(`/admin/api/projects/${projectId}/logs?limit=2&cursor=${page1.json.data.next_cursor}`);
    expect(page2.json.data.items).toHaveLength(2); // SETUP, ACTIVATE, VERIFY fail, VERIFY success
    expect(page2.json.data.next_cursor).toBeNull();
    expect((await call(`/admin/api/projects/${projectId}/logs?event=BOGUS`)).status).toBe(400);

    const stats = await call(`/admin/api/projects/${projectId}/stats?from=${T0 - 10}&to=${T0 + 30}`);
    expect(stats.json.data).toMatchObject({ total: 4, success: 3, fail: 1, success_rate: 0.75, active_users: 1, pending_users: 0 });
    expect(stats.json.data.by_event).toContainEqual({ event: 'VERIFY', success: 1, fail: 1 });
    expect(stats.json.data.daily).toHaveLength(1);
    expect((await call(`/admin/api/projects/${projectId}/stats?from=0&to=${T0}`)).status).toBe(400); // > 90 days

    const ov = await call('/admin/api/overview');
    expect(ov.json.data).toEqual({ projects: 1, active_projects: 1, active_users: 1, requests_24h: 4, success_24h: 3, success_rate_24h: 0.75 });
  });
});

describe('key rotation', () => {
  it('re-encrypts credentials to the current key version without breaking verification', async () => {
    const { apiKey } = await createProject();
    const { secret } = await enroll(apiKey, 'u1');
    const rotated = { ...env, OTP_CURRENT_KEY_VERSION: '2' };
    const res = await app.request('/admin/api/maintenance/reencrypt', { method: 'POST' }, rotated);
    expect((await res.json<{ data: unknown }>()).data).toEqual({ current_key_version: 2, updated: 1, skipped: 0, remaining: 0 });
    expect(await env.DB.prepare('SELECT key_version FROM totp_credentials').first('key_version')).toBe(2);
    setNow(T0 + 30);
    const v = await app.request(
      '/v1/totp/verify',
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ user_id: 'u1', challenge_id: 'c', code: await code(secret, step(T0) + 1) }) },
      { ...rotated, OTP_MASTER_KEY_V1: undefined },
    );
    expect(v.status).toBe(200);
  });
});

describe('admin authentication (Cloudflare Access)', () => {
  const TEAM = 'https://team.cloudflareaccess.com';
  const AUD = 'aud-123';
  const authEnv = () => ({ ...env, ADMIN_AUTH_DISABLED: 'false', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD });

  async function signer() {
    const pair = (await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify'],
    )) as CryptoKeyPair;
    const jwk = { ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey), kid: 'k1' };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ keys: [jwk] }));
    return async (claims: Record<string, unknown>, kid = 'k1') => {
      const h = base64UrlEncodeString(JSON.stringify({ alg: 'RS256', kid }));
      const p = base64UrlEncodeString(JSON.stringify(claims));
      const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${h}.${p}`)));
      return `${h}.${p}.${bytesToBase64(sig).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
    };
  }

  it('rejects requests without a token, including the console HTML', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const path of ['/admin/api/projects', '/admin/', '/admin/index.html']) {
      expect((await app.request(path, {}, authEnv())).status).toBe(401);
    }
    // misconfigured auth fails closed
    expect((await app.request('/admin/api/projects', {}, { ...env, ADMIN_AUTH_DISABLED: 'false', ACCESS_AUD: '' })).status).toBe(401);
  });

  it('accepts a valid Access JWT and exposes the email', async () => {
    const sign = await signer();
    const now = Math.floor(Date.now() / 1000);
    const token = await sign({ iss: TEAM, aud: [AUD], exp: now + 60, nbf: now - 1, email: 'ops@example.com' });
    const r = await app.request('/admin/api/me', { headers: { 'Cf-Access-Jwt-Assertion': token } }, authEnv());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ success: true, data: { email: 'ops@example.com' } });
  });

  it('rejects wrong audience, wrong issuer, expired token, unknown kid and bad signature', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sign = await signer();
    const now = Math.floor(Date.now() / 1000);
    const good = { iss: TEAM, aud: [AUD], exp: now + 60 };
    const cases = [
      await sign({ ...good, aud: ['other'] }),
      await sign({ ...good, iss: 'https://evil.cloudflareaccess.com' }),
      await sign({ ...good, exp: now - 120 }),
      await sign(good, 'unknown-kid'),
      (await sign(good)).replace(/\.[^.]+$/, '.AAAA'),
      'not-a-jwt',
    ];
    for (const token of cases) {
      const r = await app.request('/admin/api/me', { headers: { 'Cf-Access-Jwt-Assertion': token } }, authEnv());
      expect(r.status).toBe(401);
    }
    await expect(verifyAccessJwt(await sign(good), TEAM, AUD, now)).resolves.toMatchObject({});
  });
});

describe('console static assets', () => {
  it('serves the SPA under /admin/ with security headers and falls back to index.html', async () => {
    const index = await call('/admin/');
    expect(index.status).toBe(200);
    expect(index.text).toContain('<div id="root">');
    expect(index.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    const deep = await call('/admin/projects/some/route');
    expect(deep.status).toBe(200);
    expect(deep.text).toContain('<div id="root">');
    const redirect = await app.request('/admin', {}, env);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('Location')).toBe('/admin/');
    expect((await call('/admin/missing.js')).status).toBe(404);
    expect((await call('/admin/api/unknown')).status).toBe(404);
  });
});

describe('cron cleanup', () => {
  it('deletes expired PENDING rows and old logs but never ACTIVE credentials', async () => {
    const { apiKey } = await createProject();
    await enroll(apiKey, 'active-user');
    await call('/v1/totp/setup', { apiKey, body: { user_id: 'stale', account_name: 's' } });
    const later = T0 + 31 * 24 * 60 * 60;
    setNow(later);
    await call('/v1/totp/setup', { apiKey, body: { user_id: 'fresh', account_name: 'f' } });
    const result = await runCleanup(env, later);
    expect(result.pending_deleted).toBe(1);
    expect(result.logs_deleted).toBeGreaterThanOrEqual(3);
    const { results } = await env.DB.prepare('SELECT user_id, status FROM totp_credentials ORDER BY user_id').all();
    expect(results).toEqual([{ user_id: 'active-user', status: 'ACTIVE' }, { user_id: 'fresh', status: 'PENDING' }]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_logs').first('n')).toBe(1); // fresh SETUP log
  });
});
