#!/usr/bin/env node
// uOTP remote concurrency check (staging D1).
//
// Verifies against a real deployment that:
//   1. N parallel /v1/totp/verify with the same valid code    -> at most 1 success
//   2. N parallel /v1/recovery/verify with the same code      -> at most 1 success
//   3. N parallel wrong codes                                 -> /v1/totp/status reports locked
//
// Each check uses its own freshly generated user so that failures from one check
// (reuse attempts count as failures and lock the user) cannot mask another check.
//
// Usage:
//   BASE_URL=https://otp-staging.example.com API_KEY=sk_project_... node scripts/concurrency-check.mjs [options]
//   node scripts/concurrency-check.mjs --self-test
//
// Options:
//   --n <int>         parallel requests per burst (default 20, env N)
//   --regenerate      also run /v1/recovery/regenerate before the recovery burst
//   --timeout <ms>    per-request timeout (default 10000)
//   --i-know          allow a BASE_URL whose host contains "prod" (do not)
//   --self-test       run RFC 6238 / RFC 4648 self tests only (no network)
//
// Node 20+, no dependencies. Secrets, OTP codes and recovery codes are never printed in full.

import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PERIOD = 30;
const DIGITS = 6;
const LOCK_THRESHOLD = 5;

// ---------------------------------------------------------------------------
// RFC 4648 base32 (no padding) + RFC 4226 / RFC 6238 TOTP (HMAC-SHA1)
// ---------------------------------------------------------------------------

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** @param {string} input */
export function base32Decode(input) {
  const clean = input.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  // Leftover bits must be zero padding (< 5 bits); anything else is a malformed input.
  if (bits >= 5 || (value & ((1 << bits) - 1)) !== 0) throw new Error('invalid base32 length/padding');
  return Buffer.from(out);
}

/** @param {Buffer} buf */
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32_ALPHABET[(value >>> bits) & 31];
    }
    value &= 0xff; // keep only bits not yet emitted (bits <= 7 after the loop)
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * @param {Buffer} key
 * @param {bigint|number} counter
 * @param {number} digits
 */
export function hotp(key, counter, digits = DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter)); // 8-byte big-endian counter
  const mac = createHmac('sha1', key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f; // dynamic truncation
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/**
 * @param {Buffer} key
 * @param {number} unixSeconds
 */
export function totp(key, unixSeconds, digits = DIGITS, period = PERIOD) {
  return hotp(key, Math.floor(unixSeconds / period), digits);
}

function selfTest() {
  const seed = Buffer.from('12345678901234567890', 'ascii');
  const seedB32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  // RFC 6238 Appendix B, SHA1 column.
  const vectors = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  const results = [];
  const check = (name, ok, detail = '') => results.push({ name, ok, detail });

  check('base32 encode(seed)', base32Encode(seed) === seedB32);
  check('base32 decode(seed)', base32Decode(seedB32).equals(seed));
  check('base32 decode lowercase/space/hyphen', base32Decode('gezd gnbv-gy3tqojq gezdgnbvgy3tqojq').equals(seed));
  check('base32 rejects invalid char', throws(() => base32Decode('GEZ1')));
  for (const len of [1, 2, 3, 4, 5, 10, 16, 20, 32]) {
    const b = randomBytes(len);
    check(`base32 round-trip ${len}B`, base32Decode(base32Encode(b)).equals(b));
  }
  const key = base32Decode(seedB32);
  for (const [t, expected8] of vectors) {
    const got8 = totp(key, t, 8);
    check(`TOTP T=${t} 8 digits`, got8 === expected8, `got ${got8} expected ${expected8}`);
    const got6 = totp(key, t, 6);
    const expected6 = expected8.slice(-6);
    check(`TOTP T=${t} 6 digits`, got6 === expected6, `got ${got6} expected ${expected6}`);
  }
  // Zero padding: T=1111111109 -> 6 digits "081804" keeps the leading zero.
  check('6-digit zero padding', totp(key, 1111111109, 6) === '081804');
  // Step boundaries: t=29 and t=30 belong to different steps.
  check('step boundary 29/30 differ', totp(key, 29) !== totp(key, 30));
  check('step 30..59 identical', totp(key, 30) === totp(key, 59));

  printTable(results.map((r) => ({ check: r.name, result: r.ok ? 'PASS' : 'FAIL', detail: r.ok ? '' : r.detail })));
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed === 0 ? `\nself-test: all ${results.length} checks passed` : `\nself-test: ${failed} FAILED`);
  return failed === 0;
}

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

// ---------------------------------------------------------------------------
// Output helpers (masking)
// ---------------------------------------------------------------------------

/** Show only the first 2 and last 2 characters. */
function mask(value) {
  if (typeof value !== 'string' || value.length === 0) return '<empty>';
  if (value.length <= 6) return '*'.repeat(value.length);
  return `${value.slice(0, 2)}${'*'.repeat(Math.min(value.length - 4, 8))}${value.slice(-2)}`;
}

function printTable(rows) {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]);
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)));
  const line = (vals) => vals.map((v, i) => String(v ?? '').padEnd(widths[i])).join(' | ');
  console.log(line(cols));
  console.log(widths.map((w) => '-'.repeat(w)).join('-+-'));
  for (const r of rows) console.log(line(cols.map((c) => r[c])));
}

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

class Api {
  /** @param {{baseUrl: string, apiKey: string, timeoutMs: number, runId: string}} o */
  constructor(o) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.apiKey = o.apiKey;
    this.timeoutMs = o.timeoutMs;
    this.runId = o.runId;
    this.seq = 0;
  }

  /**
   * Never throws for HTTP errors; network errors/timeouts are returned as status 0.
   * @returns {Promise<{status: number, body: any, headers: Headers|null, requestId: string, error?: string}>}
   */
  async post(path, payload) {
    const requestId = `cc-${this.runId}-${++this.seq}`;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'X-Request-Id': requestId,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      let body = null;
      const text = await res.text();
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = { success: false, error: { code: 'NON_JSON_RESPONSE', message: text.slice(0, 120) } };
      }
      return { status: res.status, body, headers: res.headers, requestId };
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      return { status: 0, body: null, headers: null, requestId, error: name === 'TimeoutError' ? 'TIMEOUT' : `NETWORK:${name}` };
    }
  }
}

function errCode(r) {
  if (r.status === 0) return r.error ?? 'NETWORK';
  return r.body?.error?.code ?? `HTTP_${r.status}`;
}

/** Throws with a safe message (no secrets) if a setup-phase call fails. */
function expectOk(r, what) {
  if (r.status === 200 && r.body?.success === true) return r.body.data;
  throw new Error(`${what} failed: status=${r.status} code=${errCode(r)} request_id=${r.requestId}`);
}

function tally(results) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const r of results) {
    const k = r.status === 200 ? 'OK' : `${r.status}:${errCode(r)}`;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return Object.entries(counts)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
}

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

const nowSec = () => Date.now() / 1000;
const stepOf = (t) => Math.floor(t / PERIOD);

/** Sleep until `marginSec` seconds after the next step boundary. */
async function waitForNextStep(marginSec = 1.5) {
  const t = nowSec();
  const target = (stepOf(t) + 1) * PERIOD + marginSec;
  const ms = Math.ceil((target - t) * 1000);
  log(`waiting ${(ms / 1000).toFixed(1)}s for the next 30s TOTP step`);
  await sleep(ms);
}

/** Ensure we are not within `guardSec` of a step boundary (avoids computing a code that expires mid-request). */
async function avoidBoundary(guardSec = 3) {
  const intoStep = nowSec() % PERIOD;
  if (intoStep > PERIOD - guardSec) await waitForNextStep(1);
}

// ---------------------------------------------------------------------------
// Scenario steps
// ---------------------------------------------------------------------------

/** setup + activate a fresh user. Returns key, the activation step and recovery codes (kept in memory only). */
async function enrollFreshUser(api, userId) {
  const setup = expectOk(await api.post('/v1/totp/setup', { user_id: userId, account_name: `${userId}@loadtest.invalid` }), `setup(${userId})`);
  if (typeof setup.secret !== 'string' || typeof setup.enrollment_id !== 'string') {
    throw new Error(`setup(${userId}) returned an unexpected shape`);
  }
  log(`setup ${userId}: enrollment=${setup.enrollment_id} secret=${mask(setup.secret)}`);
  const key = base32Decode(setup.secret);

  await avoidBoundary();
  const t = nowSec();
  const code = totp(key, t);
  const act = expectOk(
    await api.post('/v1/totp/activate', { user_id: userId, enrollment_id: setup.enrollment_id, code }),
    `activate(${userId})`,
  );
  if (!Array.isArray(act.recovery_codes) || act.recovery_codes.length !== 10) {
    throw new Error(`activate(${userId}) did not return 10 recovery codes`);
  }
  log(`activate ${userId}: status=${act.status} recovery_codes=${act.recovery_codes.length} (first=${mask(act.recovery_codes[0])})`);
  return { key, activationStep: stepOf(t), recoveryCodes: /** @type {string[]} */ (act.recovery_codes) };
}

async function checkTotpConcurrency(api, n, userId) {
  const { key, activationStep } = await enrollFreshUser(api, userId);
  // The activation consumed its step; the burst must use a later step or every request is a reuse.
  await waitForNextStep();
  await avoidBoundary();
  const t = nowSec();
  if (stepOf(t) <= activationStep) throw new Error('internal: verify step must be after activation step');
  const code = totp(key, t);
  log(`firing ${n} parallel /v1/totp/verify with the same code (${mask(code)})`);
  const results = await Promise.all(
    Array.from({ length: n }, (_, i) => api.post('/v1/totp/verify', { user_id: userId, challenge_id: `cc-totp-${i}`, code })),
  );
  const successes = results.filter((r) => r.status === 200 && r.body?.data?.verified === true).length;
  const transport = results.filter((r) => r.status === 0 || r.status >= 500).length;
  return {
    check: 'same TOTP x N -> success <= 1',
    pass: successes <= 1,
    detail: `successes=${successes} ${tally(results)}`,
    warn:
      successes === 0
        ? 'no success: lock may have won the race or server rejected the code (clock skew?) — re-run to confirm'
        : transport > 0
          ? `${transport} transport/5xx responses`
          : '',
  };
}

async function checkRegenerate(api, userId, enrolled) {
  await waitForNextStep();
  await avoidBoundary();
  const code = totp(enrolled.key, nowSec());
  const r = await api.post('/v1/recovery/regenerate', { user_id: userId, code });
  const data = expectOk(r, `regenerate(${userId})`);
  if (!Array.isArray(data.recovery_codes) || data.recovery_codes.length !== 10) {
    throw new Error('regenerate did not return 10 recovery codes');
  }
  // Old codes must be revoked. A single sequential attempt (counts as 1 failure, below the lock threshold).
  const old = await api.post('/v1/recovery/verify', {
    user_id: userId,
    challenge_id: 'cc-old-code',
    recovery_code: enrolled.recoveryCodes[0],
  });
  const oldRejected = old.status === 422 && errCode(old) === 'INVALID_RECOVERY_CODE';
  log(`regenerate ${userId}: new codes=${data.recovery_codes.length} (first=${mask(data.recovery_codes[0])}), old code -> ${old.status}:${errCode(old)}`);
  return {
    newCodes: /** @type {string[]} */ (data.recovery_codes),
    row: {
      check: 'regenerate revokes old codes',
      pass: oldRejected,
      detail: `old code -> ${old.status}:${errCode(old)}`,
      warn: '',
    },
  };
}

async function checkRecoveryConcurrency(api, n, userId, withRegenerate) {
  const enrolled = await enrollFreshUser(api, userId);
  const rows = [];
  let codes = enrolled.recoveryCodes;
  if (withRegenerate) {
    const regen = await checkRegenerate(api, userId, enrolled);
    rows.push(regen.row);
    codes = regen.newCodes;
  }
  const recoveryCode = codes[1];
  log(`firing ${n} parallel /v1/recovery/verify with the same recovery code (${mask(recoveryCode)})`);
  const results = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      api.post('/v1/recovery/verify', { user_id: userId, challenge_id: `cc-rc-${i}`, recovery_code: recoveryCode }),
    ),
  );
  const successes = results.filter((r) => r.status === 200 && r.body?.data?.verified === true);
  const remaining = successes[0]?.body?.data?.remaining_codes;
  rows.push({
    check: 'same recovery code x N -> success <= 1',
    pass: successes.length <= 1,
    detail: `successes=${successes.length}${remaining !== undefined ? ` remaining_codes=${remaining}` : ''} ${tally(results)}`,
    warn: successes.length === 0 ? 'no success: lock may have won the race — re-run to confirm' : '',
  });
  return rows;
}

async function checkLockout(api, n, userId) {
  const { key } = await enrollFreshUser(api, userId);
  // Pick a 6-digit code that is NOT valid for steps -1/0/+1 around now (server window is ±1).
  const t = nowSec();
  const valid = new Set([-1, 0, 1, 2].map((d) => totp(key, t + d * PERIOD)));
  let wrong;
  do {
    wrong = String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0');
  } while (valid.has(wrong));

  const burst = Math.max(n, LOCK_THRESHOLD);
  log(`firing ${burst} parallel /v1/totp/verify with a wrong code`);
  const results = await Promise.all(
    Array.from({ length: burst }, (_, i) =>
      api.post('/v1/totp/verify', { user_id: userId, challenge_id: `cc-wrong-${i}`, code: wrong }),
    ),
  );
  const wrongSuccess = results.filter((r) => r.status === 200).length;
  const locked429 = results.filter((r) => r.status === 429 && errCode(r) === 'ACCOUNT_LOCKED');
  const retryAfterOk = locked429.every((r) => /^\d+$/.test(r.headers?.get('retry-after') ?? ''));

  const st = expectOk(await api.post('/v1/totp/status', { user_id: userId }), `status(${userId})`);
  const now = Math.floor(nowSec());
  const lockedUntilOk =
    typeof st.locked_until === 'number' && st.locked_until > now && st.locked_until <= now + 300 + 5;

  // While locked, even a correct code must be refused with 429 (no code verification during lock).
  await avoidBoundary();
  const correct = await api.post('/v1/totp/verify', { user_id: userId, challenge_id: 'cc-locked-correct', code: totp(key, nowSec()) });

  return [
    {
      check: 'N wrong codes -> status.locked',
      pass: st.locked === true && wrongSuccess === 0,
      detail: `locked=${st.locked} locked_until=${st.locked_until ?? 'null'} ${tally(results)}`,
      warn: lockedUntilOk ? '' : 'locked_until not within (now, now+300s] — check server clock / lock duration',
    },
    {
      check: '429 ACCOUNT_LOCKED has Retry-After',
      pass: retryAfterOk,
      detail: `429 responses=${locked429.length}`,
      warn: locked429.length === 0 ? 'no 429 in burst (all requests may have raced before the lock)' : '',
    },
    {
      check: 'correct code during lock -> 429',
      pass: correct.status === 429 && errCode(correct) === 'ACCOUNT_LOCKED',
      detail: `${correct.status}:${errCode(correct)}`,
      warn: '',
    },
  ];
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const { values } = parseArgs({
    options: {
      n: { type: 'string' },
      regenerate: { type: 'boolean', default: false },
      timeout: { type: 'string', default: '10000' },
      'i-know': { type: 'boolean', default: false },
      'self-test': { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values['self-test']) {
    process.exit(selfTest() ? 0 : 1);
  }

  // Never run network checks if the local TOTP implementation is broken.
  if (!selfTestQuiet()) {
    console.error('TOTP self-test failed; run with --self-test for details');
    process.exit(2);
  }

  const baseUrl = process.env.BASE_URL;
  const apiKey = process.env.API_KEY;
  if (!baseUrl || !apiKey) {
    console.error('BASE_URL and API_KEY environment variables are required (staging only).');
    process.exit(2);
  }
  let host;
  try {
    host = new URL(baseUrl).host.toLowerCase();
  } catch {
    console.error('BASE_URL is not a valid URL');
    process.exit(2);
  }
  if (host.includes('prod') && !values['i-know']) {
    console.error(`Refusing to run against "${host}": host contains "prod". This script creates users and locks them.`);
    process.exit(2);
  }
  if (!apiKey.startsWith('sk_project_')) {
    console.error('API_KEY does not look like a project key (sk_project_...)');
    process.exit(2);
  }

  const n = Number.parseInt(values.n ?? process.env.N ?? '20', 10);
  const timeoutMs = Number.parseInt(values.timeout, 10);
  if (!Number.isInteger(n) || n < 2 || n > 200) {
    console.error('--n must be an integer in [2, 200]');
    process.exit(2);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100) {
    console.error('--timeout must be an integer >= 100 (ms)');
    process.exit(2);
  }

  const runId = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const api = new Api({ baseUrl, apiKey, timeoutMs, runId });
  log(`target=${host} n=${n} run=${runId} key=${mask(apiKey)}`);

  const health = await fetch(`${api.baseUrl}/v1/health`, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
  if (!health || health.status !== 200) {
    console.error(`health check failed (status=${health?.status ?? 'network error'})`);
    process.exit(2);
  }

  const users = {
    totp: `cc-${runId}-totp`,
    recovery: `cc-${runId}-rc`,
    lock: `cc-${runId}-lock`,
  };

  /** @type {{check: string, pass: boolean, detail: string, warn: string}[]} */
  const rows = [];
  const run = async (name, fn) => {
    try {
      const r = await fn();
      rows.push(...(Array.isArray(r) ? r : [r]));
    } catch (err) {
      rows.push({ check: name, pass: false, detail: err instanceof Error ? err.message : String(err), warn: '' });
    }
  };

  await run('same TOTP x N', () => checkTotpConcurrency(api, n, users.totp));
  await run('same recovery code x N', () => checkRecoveryConcurrency(api, n, users.recovery, values.regenerate));
  await run('lockout', () => checkLockout(api, n, users.lock));

  console.log('');
  printTable(rows.map((r) => ({ result: r.pass ? 'PASS' : 'FAIL', check: r.check, detail: r.detail, note: r.warn })));
  console.log(`\ntest users (left in place, locked/consumed): ${Object.values(users).join(', ')}`);
  const failed = rows.filter((r) => !r.pass).length;
  console.log(failed === 0 ? '\nRESULT: PASS' : `\nRESULT: FAIL (${failed} check(s))`);
  process.exit(failed === 0 ? 0 : 1);
}

function selfTestQuiet() {
  const key = base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  return totp(key, 59, 8) === '94287082' && totp(key, 1111111109, 6) === '081804';
}

// Run only when executed directly, so the TOTP helpers can be imported by other tools.
const invokedDirectly = (() => {
  try {
    return process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((err) => {
    console.error(`fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
