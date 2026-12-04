import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { T0, call, code, createProject, enroll, resetDb, setNow, step } from './helpers';

let apiKey: string;

beforeEach(async () => {
  await resetDb();
  setNow(T0);
  ({ apiKey } = await createProject());
});
afterEach(() => vi.restoreAllMocks());

const S = step(T0);

describe('enrollment', () => {
  it('setup returns secret, otpauth URI and a 10 minute PENDING enrollment', async () => {
    const r = await call('/v1/totp/setup', { apiKey, body: { user_id: '100023', account_name: 'user@example.com' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect(r.headers.get('X-Request-Id')).toBeTruthy();
    const d = r.json.data;
    expect(d.enrollment_id).toMatch(/^enr_[a-z2-7]{26}$/);
    expect(d.secret).toMatch(/^[A-Z2-7]{32}$/); // 20 bytes
    expect(d.otpauth_uri).toBe(
      `otpauth://totp/MyService:user%40example.com?secret=${d.secret}&issuer=MyService&algorithm=SHA1&digits=6&period=30`,
    );
    expect(d).toMatchObject({ expires_in: 600, expires_at: T0 + 600, status: 'PENDING' });
  });

  it('secret is stored encrypted, never in plain text', async () => {
    const r = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    const row = await env.DB.prepare('SELECT encrypted_secret, encryption_iv, key_version FROM totp_credentials').first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(r.json.data.secret);
    expect(row?.key_version).toBe(1);
  });

  it('activate → ACTIVE with 10 formatted recovery codes; the activation step cannot be reused', async () => {
    const s = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    const c = await code(s.json.data.secret, S);
    const a = await call('/v1/totp/activate', { apiKey, body: { user_id: 'u1', enrollment_id: s.json.data.enrollment_id, code: c } });
    expect(a.status).toBe(200);
    expect(a.json.data.status).toBe('ACTIVE');
    expect(a.json.data.recovery_codes).toHaveLength(10);
    for (const rc of a.json.data.recovery_codes) expect(rc).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{5}-[A-Z2-7]{6}$/);
    expect(new Set(a.json.data.recovery_codes).size).toBe(10);

    const v = await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'mfa_1', code: c } });
    expect(v.status).toBe(422);
    expect(v.json.error.code).toBe('INVALID_OTP');
  });

  it('rejects a wrong activation code and counts the failure', async () => {
    const s = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    const a = await call('/v1/totp/activate', { apiKey, body: { user_id: 'u1', enrollment_id: s.json.data.enrollment_id, code: '000000' } });
    expect(a.status).toBe(422);
    const row = await env.DB.prepare('SELECT failed_attempts FROM totp_credentials').first<number>('failed_attempts');
    expect(row).toBe(1);
  });

  it('expired enrollment → 410', async () => {
    const s = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    setNow(T0 + 601);
    const a = await call('/v1/totp/activate', {
      apiKey, body: { user_id: 'u1', enrollment_id: s.json.data.enrollment_id, code: await code(s.json.data.secret, step(T0 + 601)) },
    });
    expect(a.status).toBe(410);
    expect(a.json.error.code).toBe('ENROLLMENT_EXPIRED');
  });

  it('enrollment of another user → 404', async () => {
    const s = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    const a = await call('/v1/totp/activate', {
      apiKey, body: { user_id: 'u2', enrollment_id: s.json.data.enrollment_id, code: await code(s.json.data.secret, S) },
    });
    expect(a.status).toBe(404);
    expect(a.json.error.code).toBe('ENROLLMENT_NOT_FOUND');
  });

  it('setup again replaces the PENDING enrollment; the old one is gone', async () => {
    const first = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    const second = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    expect(second.json.data.enrollment_id).not.toBe(first.json.data.enrollment_id);
    const a = await call('/v1/totp/activate', {
      apiKey, body: { user_id: 'u1', enrollment_id: first.json.data.enrollment_id, code: await code(first.json.data.secret, S) },
    });
    expect(a.status).toBe(404);
  });

  it('setup never overwrites an ACTIVE credential', async () => {
    await enroll(apiKey, 'u1');
    const r = await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('ALREADY_ACTIVE');
  });
});

describe('status', () => {
  it('reports NOT_ENROLLED → PENDING → ACTIVE', async () => {
    const st = async () => (await call('/v1/totp/status', { apiKey, body: { user_id: 'u1' } })).json.data;
    expect(await st()).toMatchObject({ status: 'NOT_ENROLLED', reset_pending: false, locked: false });
    await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    expect((await st()).status).toBe('PENDING');
    await resetDb();
    ({ apiKey } = await createProject());
    await enroll(apiKey, 'u1');
    expect(await st()).toMatchObject({ status: 'ACTIVE', activated_at: T0 });
  });

  it('expired PENDING reads as NOT_ENROLLED', async () => {
    await call('/v1/totp/setup', { apiKey, body: { user_id: 'u1', account_name: 'a' } });
    setNow(T0 + 601);
    expect((await call('/v1/totp/status', { apiKey, body: { user_id: 'u1' } })).json.data.status).toBe('NOT_ENROLLED');
  });
});

describe('verify', () => {
  it('accepts next step code, returns challenge id, rejects replay of the same code', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const c = await code(secret, S + 1);
    const ok = await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'mfa_97a3bc', code: c } });
    expect(ok.status).toBe(200);
    expect(ok.json.data).toEqual({ verified: true, user_id: 'u1', challenge_id: 'mfa_97a3bc', method: 'TOTP' });
    const replay = await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'mfa_2', code: c } });
    expect(replay.status).toBe(422);
  });

  it('accepts previous-step code (clock skew) but not 2 steps old', async () => {
    const { secret } = await enroll(apiKey, 'u1', T0 - 300);
    setNow(T0);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, S - 2) } })).status).toBe(422);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, S - 1) } })).status).toBe(200);
  });

  it('after using a future step, the current step is rejected', async () => {
    const { secret } = await enroll(apiKey, 'u1', T0 - 300);
    setNow(T0);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, S + 1) } })).status).toBe(200);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, S) } })).status).toBe(422);
  });

  it('unknown user → 404 CREDENTIAL_NOT_FOUND', async () => {
    const r = await call('/v1/totp/verify', { apiKey, body: { user_id: 'nobody', challenge_id: 'c', code: '123456' } });
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe('CREDENTIAL_NOT_FOUND');
  });

  it('validates input: code must be a 6 digit string', async () => {
    await enroll(apiKey, 'u1');
    for (const bad of [123456, '12345', '1234567', '12345a', ' 123456']) {
      const r = await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: bad } });
      expect(r.status).toBe(400);
      expect(r.json.error.code).toBe('INVALID_REQUEST');
    }
  });

  it('writes audit logs for success and failure', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'ch1', code: '000000' } });
    await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'ch2', code: await code(secret, S + 1) } });
    const { results } = await env.DB.prepare("SELECT event, result, error_code, challenge_id FROM auth_logs WHERE event = 'VERIFY' ORDER BY rowid").all();
    expect(results).toEqual([
      { event: 'VERIFY', result: 'FAIL', error_code: 'INVALID_OTP', challenge_id: 'ch1' },
      { event: 'VERIFY', result: 'SUCCESS', error_code: null, challenge_id: 'ch2' },
    ]);
  });
});

describe('lockout', () => {
  it('locks after 5 failures for 300 s without extending, then starts a new window', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const bad = () => call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: '000000' } });
    for (let i = 0; i < 4; i++) expect((await bad()).status).toBe(422);
    const fifth = await bad();
    expect(fifth.status).toBe(429);
    expect(fifth.json.error.code).toBe('ACCOUNT_LOCKED');
    expect(fifth.headers.get('Retry-After')).toBe('300');

    // correct code during lock is refused and does not extend the lock
    setNow(T0 + 200);
    const during = await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, step(T0 + 200)) } });
    expect(during.status).toBe(429);
    expect(during.headers.get('Retry-After')).toBe('130');
    const status = (await call('/v1/totp/status', { apiKey, body: { user_id: 'u1' } })).json.data;
    expect(status).toMatchObject({ locked: true, locked_until: T0 + 330 });

    // after expiry: first failure is attempt #1 of a new window
    setNow(T0 + 331);
    expect((await bad()).status).toBe(422);
    const row = await env.DB.prepare('SELECT failed_attempts, locked_until FROM totp_credentials').first();
    expect(row).toEqual({ failed_attempts: 1, locked_until: null });

    // success resets the counter
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(secret, step(T0 + 331)) } })).status).toBe(200);
    expect(await env.DB.prepare('SELECT failed_attempts FROM totp_credentials').first('failed_attempts')).toBe(0);
  });

  it('replays count as failures', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    const reused = await code(secret, S);
    for (let i = 0; i < 4; i++) {
      expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: reused } })).status).toBe(422);
    }
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: reused } })).status).toBe(429);
  });

  it('recovery code failures share the same lock', async () => {
    await enroll(apiKey, 'u1');
    const bad = 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAAA';
    for (let i = 0; i < 4; i++) {
      const r = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: bad } });
      expect(r.json.error.code).toBe('INVALID_RECOVERY_CODE');
    }
    expect((await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: bad } })).status).toBe(429);
  });
});

describe('recovery codes', () => {
  it('each code works once; input is case/separator insensitive; remaining count decreases', async () => {
    const { recoveryCodes } = await enroll(apiKey, 'u1');
    const loose = recoveryCodes[0]!.toLowerCase().replace(/-/g, ' ');
    const ok = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'mfa_r', recovery_code: loose } });
    expect(ok.status).toBe(200);
    expect(ok.json.data).toEqual({ verified: true, user_id: 'u1', challenge_id: 'mfa_r', method: 'RECOVERY_CODE', remaining_codes: 9 });
    const again = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'mfa_r', recovery_code: recoveryCodes[0] } });
    expect(again.status).toBe(422);
  });

  it('regenerate invalidates all previous codes', async () => {
    const { secret, recoveryCodes } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const r = await call('/v1/recovery/regenerate', { apiKey, body: { user_id: 'u1', code: await code(secret, S + 1) } });
    expect(r.status).toBe(200);
    expect(r.json.data.recovery_codes).toHaveLength(10);
    const old = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: recoveryCodes[1] } });
    expect(old.status).toBe(422);
    const fresh = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: r.json.data.recovery_codes[0] } });
    expect(fresh.status).toBe(200);
  });

  it('codes of one credential do not work for another user', async () => {
    const a = await enroll(apiKey, 'u1');
    await enroll(apiKey, 'u2');
    const r = await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u2', challenge_id: 'c', recovery_code: a.recoveryCodes[0] } });
    expect(r.status).toBe(422);
  });
});

describe('disable', () => {
  it('requires a valid factor; deletes credential and recovery codes; logs survive', async () => {
    const { secret } = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    expect((await call('/v1/totp/disable', { apiKey, body: { user_id: 'u1', code: '000000' } })).status).toBe(422);
    const r = await call('/v1/totp/disable', { apiKey, body: { user_id: 'u1', code: await code(secret, S + 1) } });
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ user_id: 'u1', status: 'NOT_ENROLLED' });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM totp_credentials').first('n')).toBe(0);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first('n')).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_logs WHERE event = 'DISABLE' AND result = 'SUCCESS'").first('n')).toBe(1);
  });

  it('accepts a recovery code; rejects both or neither factor', async () => {
    const { recoveryCodes } = await enroll(apiKey, 'u1');
    expect((await call('/v1/totp/disable', { apiKey, body: { user_id: 'u1' } })).status).toBe(400);
    expect((await call('/v1/totp/disable', { apiKey, body: { user_id: 'u1', code: '123456', recovery_code: recoveryCodes[0] } })).status).toBe(400);
    expect((await call('/v1/totp/disable', { apiKey, body: { user_id: 'u1', recovery_code: recoveryCodes[0] } })).status).toBe(200);
  });
});

describe('reset (re-enrollment)', () => {
  it('keeps the old credential working until the new one is activated', async () => {
    const old = await enroll(apiKey, 'u1');
    setNow(T0 + 30);
    const r = await call('/v1/totp/reset', { apiKey, body: { user_id: 'u1', account_name: 'new@example.com', code: await code(old.secret, S + 1) } });
    expect(r.status).toBe(200);
    expect(r.json.data.status).toBe('PENDING');
    expect((await call('/v1/totp/status', { apiKey, body: { user_id: 'u1' } })).json.data).toMatchObject({ status: 'ACTIVE', reset_pending: true });

    // user abandons the new QR: old OTP still works
    setNow(T0 + 60);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(old.secret, S + 2) } })).status).toBe(200);

    // activating the new one replaces the old credential and its recovery codes
    const newSecret = r.json.data.secret as string;
    const act = await call('/v1/totp/activate', { apiKey, body: { user_id: 'u1', enrollment_id: r.json.data.enrollment_id, code: await code(newSecret, S + 2) } });
    expect(act.status).toBe(200);
    expect((await call('/v1/totp/status', { apiKey, body: { user_id: 'u1' } })).json.data).toMatchObject({ status: 'ACTIVE', reset_pending: false });
    setNow(T0 + 90);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(old.secret, S + 3) } })).status).toBe(422);
    expect((await call('/v1/recovery/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', recovery_code: old.recoveryCodes[0] } })).status).toBe(422);
    expect((await call('/v1/totp/verify', { apiKey, body: { user_id: 'u1', challenge_id: 'c', code: await code(newSecret, S + 3) } })).status).toBe(200);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first('n')).toBe(10);
  });

  it('requires a valid factor and an ACTIVE credential', async () => {
    expect((await call('/v1/totp/reset', { apiKey, body: { user_id: 'u1', account_name: 'a', code: '123456' } })).status).toBe(404);
    await enroll(apiKey, 'u1');
    expect((await call('/v1/totp/reset', { apiKey, body: { user_id: 'u1', account_name: 'a', code: '000000' } })).status).toBe(422);
  });
});
