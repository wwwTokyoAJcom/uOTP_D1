import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/index';
import { T0, call, code, createProject, enroll, resetDb, setNow, step } from './helpers';

const S = step(T0);
let A: Awaited<ReturnType<typeof createProject>>;
let B: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  await resetDb();
  setNow(T0);
  A = await createProject('A', 'IssuerA');
  B = await createProject('B', 'IssuerB');
});
afterEach(() => vi.restoreAllMocks());

describe('API key authentication', () => {
  it('rejects missing, malformed and unknown keys with 401', async () => {
    for (const auth of [undefined, 'Bearer', 'Basic abc', `Bearer sk_project_${'A'.repeat(52)}`, `Bearer ${A.apiKey}x`]) {
      const r = await call('/v1/totp/status', { body: { user_id: 'u1' }, headers: auth ? { Authorization: auth } : {} });
      expect(r.status).toBe(401);
      expect(r.json).toEqual({ success: false, error: { code: 'INVALID_API_KEY', message: 'Invalid API key' } });
    }
  });

  it('blocks a key immediately after revocation', async () => {
    expect((await call('/v1/totp/status', { apiKey: A.apiKey, body: { user_id: 'u1' } })).status).toBe(200);
    await call(`/admin/api/projects/${A.projectId}/keys/${A.keyId}`, { method: 'DELETE' });
    expect((await call('/v1/totp/status', { apiKey: A.apiKey, body: { user_id: 'u1' } })).status).toBe(401);
  });

  it('blocks expired keys', async () => {
    const k = await call(`/admin/api/projects/${A.projectId}/keys`, { body: { name: 'short', expires_at: T0 + 10 } });
    expect((await call('/v1/totp/status', { apiKey: k.json.data.api_key, body: { user_id: 'u1' } })).status).toBe(200);
    setNow(T0 + 10);
    expect((await call('/v1/totp/status', { apiKey: k.json.data.api_key, body: { user_id: 'u1' } })).status).toBe(401);
  });

  it('disabled project → 403 PROJECT_DISABLED', async () => {
    await call(`/admin/api/projects/${A.projectId}`, { method: 'PATCH', body: { status: 'DISABLED' } });
    const r = await call('/v1/totp/status', { apiKey: A.apiKey, body: { user_id: 'u1' } });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('PROJECT_DISABLED');
  });

  it('stores only the HMAC of API keys', async () => {
    const rows = await env.DB.prepare('SELECT * FROM project_api_keys').all();
    expect(JSON.stringify(rows.results)).not.toContain(A.apiKey);
  });
});

describe('project isolation', () => {
  it('another project cannot see, verify, activate or disable a user', async () => {
    const { secret } = await enroll(A.apiKey, 'u1');
    const pending = await call('/v1/totp/setup', { apiKey: A.apiKey, body: { user_id: 'u2', account_name: 'a' } });
    setNow(T0 + 30);
    const c = await code(secret, S + 1);
    expect((await call('/v1/totp/status', { apiKey: B.apiKey, body: { user_id: 'u1' } })).json.data.status).toBe('NOT_ENROLLED');
    expect((await call('/v1/totp/verify', { apiKey: B.apiKey, body: { user_id: 'u1', challenge_id: 'c', code: c } })).status).toBe(404);
    expect((await call('/v1/totp/disable', { apiKey: B.apiKey, body: { user_id: 'u1', code: c } })).status).toBe(404);
    const act = await call('/v1/totp/activate', {
      apiKey: B.apiKey, body: { user_id: 'u2', enrollment_id: pending.json.data.enrollment_id, code: await code(pending.json.data.secret, S + 1) },
    });
    expect(act.status).toBe(404);
    // still valid in its own project
    expect((await call('/v1/totp/verify', { apiKey: A.apiKey, body: { user_id: 'u1', challenge_id: 'c', code: c } })).status).toBe(200);
  });

  it('the same user_id is independent per project and otpauth uses the project issuer', async () => {
    await enroll(A.apiKey, 'u1');
    const r = await call('/v1/totp/setup', { apiKey: B.apiKey, body: { user_id: 'u1', account_name: 'x' } });
    expect(r.status).toBe(200);
    expect(r.json.data.otpauth_uri).toContain('otpauth://totp/IssuerB:x?');
  });
});

describe('request handling', () => {
  it('rejects non-JSON, invalid JSON, arrays and oversized bodies', async () => {
    const send = (body: string, type = 'application/json') =>
      app.request('/v1/totp/status', { method: 'POST', body, headers: { 'Content-Type': type, Authorization: `Bearer ${A.apiKey}` } }, env);
    expect((await send('{"user_id":"u1"}', 'text/plain')).status).toBe(400);
    expect((await send('{bad')).status).toBe(400);
    expect((await send('[]')).status).toBe(400);
    expect((await send(JSON.stringify({ user_id: 'u1', pad: 'x'.repeat(20_000) }))).status).toBe(400);
  });

  it('validates user_id format', async () => {
    for (const user_id of ['', 'a|b', 'a b', 'x'.repeat(129), 5]) {
      expect((await call('/v1/totp/status', { apiKey: A.apiKey, body: { user_id } })).status).toBe(400);
    }
  });

  it('rejects colons in account_name and issuer (Key URI format)', async () => {
    expect((await call('/v1/totp/setup', { apiKey: A.apiKey, body: { user_id: 'u1', account_name: 'a:b' } })).status).toBe(400);
    expect((await call('/admin/api/projects', { body: { name: 'n', issuer: 'Evil:Issuer' } })).status).toBe(400);
    expect((await call(`/admin/api/projects/${A.projectId}`, { method: 'PATCH', body: { issuer: 'x:y' } })).status).toBe(400);
  });

  it('echoes a safe X-Request-Id and replaces an unsafe one', async () => {
    const ok = await call('/v1/health', { headers: { 'X-Request-Id': 'abc-123' } });
    expect(ok.headers.get('X-Request-Id')).toBe('abc-123');
    const bad = await call('/v1/health', { headers: { 'X-Request-Id': '<script>' } });
    expect(bad.headers.get('X-Request-Id')).toMatch(/^req_/);
  });

  it('every response is no-store, including errors and 404', async () => {
    for (const r of [await call('/v1/health'), await call('/nope'), await call('/v1/totp/status', { body: {} })]) {
      expect(r.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('health exposes nothing sensitive', async () => {
    expect((await call('/v1/health')).json).toEqual({ success: true, data: { status: 'ok' } });
  });
});

describe('fail closed', () => {
  function brokenDbEnv() {
    const db = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === 'batch') return () => Promise.reject(new Error('D1_ERROR: simulated outage'));
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return { ...env, DB: db };
  }

  it('a DB failure during verify returns 503, never success or "not enrolled"', async () => {
    const { secret } = await enroll(A.apiKey, 'u1');
    setNow(T0 + 30);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await app.request(
      '/v1/totp/verify',
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A.apiKey}` },
        body: JSON.stringify({ user_id: 'u1', challenge_id: 'c', code: await code(secret, S + 1) }) },
      brokenDbEnv(),
    );
    expect(r.status).toBe(503);
    const body = await r.json<{ error: { code: string; message: string } }>();
    expect(body.error).toEqual({ code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable' });
  });

  it('a DB failure during status returns 503', async () => {
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (!sql.includes('FROM totp_credentials')) return stmt;
            return { bind: () => ({ all: () => Promise.reject(new Error('D1_ERROR')) }) };
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await app.request(
      '/v1/totp/status',
      { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${A.apiKey}` }, body: '{"user_id":"u1"}' },
      { ...env, DB: db },
    );
    expect(r.status).toBe(503);
  });
});

describe('no sensitive data in logs', () => {
  it('secrets, codes, recovery codes, API keys and otpauth URIs never reach console output', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    }
    const { secret, recoveryCodes } = await enroll(A.apiKey, 'u1');
    setNow(T0 + 30);
    const c = await code(secret, S + 1);
    await call('/v1/totp/verify', { apiKey: A.apiKey, body: { user_id: 'u1', challenge_id: 'c', code: c } });
    await call('/v1/totp/verify', { apiKey: A.apiKey, body: { user_id: 'u1', challenge_id: 'c', code: '000000' } });
    await call('/v1/recovery/verify', { apiKey: A.apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: recoveryCodes[0] } });
    const out = lines.join('\n');
    for (const s of [secret, c, A.apiKey, 'otpauth://', ...recoveryCodes]) expect(out).not.toContain(s);
  });

  it('audit log rows contain no secrets', async () => {
    const { secret, recoveryCodes } = await enroll(A.apiKey, 'u1');
    const rows = JSON.stringify((await env.DB.prepare('SELECT * FROM auth_logs').all()).results);
    for (const s of [secret, ...recoveryCodes]) expect(rows).not.toContain(s);
  });

  it('recovery codes are stored hashed', async () => {
    const { recoveryCodes } = await enroll(A.apiKey, 'u1');
    const rows = JSON.stringify((await env.DB.prepare('SELECT * FROM recovery_codes').all()).results);
    for (const rc of recoveryCodes) {
      expect(rows).not.toContain(rc);
      expect(rows).not.toContain(rc.replace(/-/g, ''));
    }
  });
});
