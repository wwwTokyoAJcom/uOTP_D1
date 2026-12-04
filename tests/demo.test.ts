import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { T0, call, code, resetDb, setNow, step } from './helpers';

const DEMO_PROJECT = 'prj_demotest';
const S = step(T0);

async function insertDemoProject(status: 'ACTIVE' | 'DISABLED' = 'ACTIVE') {
  await env.DB.prepare("INSERT INTO projects (id, name, issuer, status, created_at, updated_at) VALUES (?1, 'uOTP Demo', 'uOTP Demo', ?2, ?3, ?3)")
    .bind(DEMO_PROJECT, status, T0)
    .run();
}

/** Minimal cookie jar for the demo session cookie. */
function session() {
  let cookie: string | undefined;
  return {
    async post(path: string, body: unknown = {}, headers: Record<string, string> = {}) {
      const r = await call(`/demo/api/${path}`, { body, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
      const set = r.headers.get('Set-Cookie');
      if (set) cookie = set.split(';')[0];
      return { ...r, setCookie: set };
    },
  };
}

beforeEach(async () => {
  await resetDb();
  setNow(T0);
  await insertDemoProject();
});
afterEach(() => vi.restoreAllMocks());

describe('demo page', () => {
  it('redirects /demo to /demo/', async () => {
    const { app } = await import('../src/index');
    const r = await app.request('/demo', {}, env);
    expect(r.status).toBe(302);
    expect(r.headers.get('Location')).toBe('/demo/');
  });

  it('serves the page and script with a strict CSP', async () => {
    const html = await call('/demo/');
    expect(html.status).toBe(200);
    expect(html.headers.get('Content-Type')).toContain('text/html');
    expect(html.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    expect(html.text).toContain('/demo/app.js');
    const js = await call('/demo/app.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('Content-Type')).toContain('javascript');
    expect(js.text).not.toContain('innerHTML');
  });
});

describe('demo flow', () => {
  it('runs setup → activate → verify → replay → recovery → disable on a cookie-bound user', async () => {
    const s = session();
    expect((await s.post('status')).json.data).toMatchObject({ user_id: null, status: 'NOT_ENROLLED' });

    const setup = await s.post('setup');
    expect(setup.status).toBe(200);
    expect(setup.setCookie).toMatch(/^uotp_demo=demo_[a-z2-7]{26}; .*HttpOnly/i);
    expect(setup.setCookie).toMatch(/SameSite=Strict/i);
    expect(setup.json.data.qr_data_url).toMatch(/^data:image\/gif;base64,/);
    expect(setup.json.data.otpauth_uri).toContain('issuer=uOTP%20Demo');
    const secret = setup.json.data.secret as string;

    const act = await s.post('activate', { enrollment_id: setup.json.data.enrollment_id, code: await code(secret, S) });
    expect(act.status).toBe(200);
    expect(act.json.data.recovery_codes).toHaveLength(10);

    setNow(T0 + 30);
    const ok = await s.post('verify', { code: await code(secret, S + 1) });
    expect(ok.status).toBe(200);
    expect(ok.json.data.challenge_id).toMatch(/^chl_/);
    expect((await s.post('verify', { code: await code(secret, S + 1) })).json.error.code).toBe('INVALID_OTP');

    const rec = await s.post('recovery', { recovery_code: act.json.data.recovery_codes[0] });
    expect(rec.json.data.remaining_codes).toBe(9);

    setNow(T0 + 60);
    expect((await s.post('disable', { code: await code(secret, S + 2) })).json.data.status).toBe('NOT_ENROLLED');

    // Everything lands in the demo project, visible in the admin Console.
    const logs = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_logs WHERE project_id = ?1').bind(DEMO_PROJECT).first<{ n: number }>();
    expect(logs?.n).toBeGreaterThanOrEqual(6);
  });

  it('locks after 5 failures and reports Retry-After', async () => {
    const s = session();
    const setup = await s.post('setup');
    await s.post('activate', { enrollment_id: setup.json.data.enrollment_id, code: await code(setup.json.data.secret, S) });
    let last;
    for (let i = 0; i < 5; i++) last = await s.post('verify', { code: '000000' });
    expect(last!.status).toBe(429);
    expect(last!.headers.get('Retry-After')).toBe('300');
    expect((await s.post('status')).json.data.locked).toBe(true);
  });
});

describe('demo isolation', () => {
  it('ignores client-supplied user ids and rejects forged cookie formats', async () => {
    const r = await call('/demo/api/verify', { body: { user_id: 'victim', code: '123456' }, headers: { Cookie: 'uotp_demo=victim' } });
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe('CREDENTIAL_NOT_FOUND');
  });

  it('rejects cross-origin writes', async () => {
    const r = await call('/demo/api/setup', { body: {}, headers: { Origin: 'https://evil.example' } });
    expect(r.status).toBe(403);
  });

  it('restart drops the session cookie', async () => {
    const s = session();
    await s.post('setup');
    const r = await s.post('restart');
    expect(r.setCookie).toMatch(/uotp_demo=;.*Max-Age=0/i);
  });

  it('returns 403 when the demo project is disabled', async () => {
    await env.DB.prepare("UPDATE projects SET status = 'DISABLED' WHERE id = ?1").bind(DEMO_PROJECT).run();
    expect((await call('/demo/api/setup', { body: {} })).status).toBe(403);
  });
});
