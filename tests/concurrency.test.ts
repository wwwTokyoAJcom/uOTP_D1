/**
 * Local D1 serialises statements, but requests interleave between awaits (read → verify → batch),
 * so these exercise the guard-miss paths. Must be re-run against remote staging D1
 * (scripts/concurrency-check.mjs) before release — see development-plan M6.3.
 */
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { T0, call, code, createProject, enroll, resetDb, setNow, step } from './helpers';

let apiKey: string;
const S = step(T0);
const N = 12;

beforeEach(async () => {
  await resetDb();
  setNow(T0);
  ({ apiKey } = await createProject());
});
afterEach(() => vi.restoreAllMocks());

const statuses = (rs: { status: number }[]) => rs.map((r) => r.status);
const count = (rs: { status: number }[], s: number) => rs.filter((r) => r.status === s).length;

describe('concurrency', () => {
  it('same OTP fired in parallel succeeds at most once', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const c = await code(secret, S + 1);
    const rs = await Promise.all(
      Array.from({ length: N }, (_, i) => call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: `c${i}`, code: c } })),
    );
    expect(count(rs, 200)).toBe(1);
    expect(statuses(rs).every((s) => [200, 422, 429].includes(s))).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_logs WHERE event='VERIFY' AND result='SUCCESS'").first('n')).toBe(1);
  });

  it('same recovery code fired in parallel succeeds at most once', async () => {
    const { recoveryCodes } = await enroll(apiKey, 'u1');
    const rs = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: `c${i}`, recovery_code: recoveryCodes[0] } }),
      ),
    );
    expect(count(rs, 200)).toBe(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NOT NULL').first('n')).toBe(1);
  });

  it('parallel activations: one success, exactly 10 recovery codes (guarded follow-ups did not run for losers)', async () => {
    const s = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    const c = await code(s.json.data.secret, S);
    const rs = await Promise.all(
      Array.from({ length: N }, () => call('/v1/totp/activate', { apiKey, body: { user_id: 'u1', enrollment_id: s.json.data.enrollment_id, code: c } })),
    );
    expect(count(rs, 200)).toBe(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first('n')).toBe(10);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_logs WHERE event='ACTIVATE' AND result='SUCCESS'").first('n')).toBe(1);
    const winner = rs.find((r) => r.status === 200)!;
    // the returned codes are the stored ones
    const ok = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: winner.json.data.recovery_codes[0] } });
    expect(ok.status).toBe(200);
  });

  it('parallel regenerate with the same code: one success and exactly 10 codes', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const c = await code(secret, S + 1);
    const rs = await Promise.all(Array.from({ length: N }, () => call('/v1/recovery/regenerate', { apiKey, body: { user_id: 'u1', code: c } })));
    expect(count(rs, 200)).toBe(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first('n')).toBe(10);
  });

  it('parallel wrong codes: counter is exact and locks at 5', async () => {
    await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const rs = await Promise.all(
      Array.from({ length: N }, () => call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: '000000' } })),
    );
    expect(count(rs, 422) + count(rs, 429)).toBe(N);
    const row = await env.DB.prepare("SELECT failed_attempts, locked_until FROM totp_credentials WHERE status='ACTIVE'").first();
    expect(row).toEqual({ failed_attempts: 5, locked_until: T0 + 30 + 300 });
  });

  it('parallel setups leave exactly one PENDING row', async () => {
    const rs = await Promise.all(Array.from({ length: N }, () => call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } })));
    expect(statuses(rs).every((s) => s === 200)).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM totp_credentials WHERE status='PENDING'").first('n')).toBe(1);
  });

  it('verify racing disable ends in a consistent state', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const [v, d] = await Promise.all([
      call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, S + 1) } }),
      call('/v1/totp/disable', { apiKey, body: { user_id: 'u1', code: await code(secret, S + 1) } }),
    ]);
    // both used step S+1: exactly one of them may win
    expect([v.status, d.status].filter((s) => s === 200)).toHaveLength(1);
    const creds = await env.DB.prepare('SELECT COUNT(*) AS n FROM totp_credentials').first<number>('n');
    const codes = await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first<number>('n');
    if (d.status === 200) expect([creds, codes]).toEqual([0, 0]);
    else expect([creds, codes]).toEqual([1, 10]);
  });

  it('activate racing reset-activation of the same user never leaves two ACTIVE rows', async () => {
    const old = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const r = await call('/v1/totp/reset', { apiKey, body: { user_id: 'u1', account_name: 'a', code: await code(old.secret, S + 1) } });
    const c = await code(r.json.data.secret, S + 1);
    const rs = await Promise.all(
      Array.from({ length: 6 }, () => call('/v1/totp/activate', { apiKey, body: { user_id: 'u1', enrollment_id: r.json.data.enrollment_id, code: c } })),
    );
    expect(count(rs, 200)).toBe(1);
    const { results } = await env.DB.prepare('SELECT id, status FROM totp_credentials').all<{ id: string; status: string }>();
    expect(results).toEqual([{ id: r.json.data.enrollment_id, status: 'ACTIVE' }]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first('n')).toBe(10);
  });
});
