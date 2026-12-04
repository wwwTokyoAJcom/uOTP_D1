import { describe, expect, it } from 'vitest';
import { buildOtpauthUri, hotp, matchCode, totpAt } from '../src/services/totp.service';
import { base32Decode, base32Encode } from '../src/utils/encoding';

const enc = new TextEncoder();
const SEED_SHA1 = enc.encode('12345678901234567890');
const SEED_SHA256 = enc.encode('12345678901234567890123456789012');
const SEED_SHA512 = enc.encode('1234567890123456789012345678901234567890123456789012345678901234');

// RFC 6238 Appendix B
const VECTORS: [number, string, string, string][] = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];

describe('RFC 6238 test vectors', () => {
  it.each(VECTORS)('T=%i', async (t, sha1, sha256, sha512) => {
    const counter = Math.floor(t / 30);
    expect(await hotp(SEED_SHA1, counter, 8, 'SHA1')).toBe(sha1);
    expect(await hotp(SEED_SHA256, counter, 8, 'SHA256')).toBe(sha256);
    expect(await hotp(SEED_SHA512, counter, 8, 'SHA512')).toBe(sha512);
    // 6-digit truncation is the same binary value mod 10^6
    expect(await totpAt(SEED_SHA1, counter, 6)).toBe(sha1.slice(-6));
  });

  it('preserves leading zeros (T=1111111109 → 081804)', async () => {
    expect(await totpAt(SEED_SHA1, Math.floor(1111111109 / 30), 6)).toBe('081804');
  });
});

describe('matchCode window', () => {
  const now = 1_800_000_000 - (1_800_000_000 % 30); // start of a step
  const s = Math.floor(now / 30);

  it('accepts previous, current and next step; rejects ±2', async () => {
    for (const d of [-1, 0, 1]) {
      const r = await matchCode({ secret: SEED_SHA1, code: await totpAt(SEED_SHA1, s + d), nowSeconds: now, lastUsedStep: -1 });
      expect(r).toEqual({ kind: 'match', step: s + d });
    }
    for (const d of [-2, 2]) {
      const r = await matchCode({ secret: SEED_SHA1, code: await totpAt(SEED_SHA1, s + d), nowSeconds: now, lastUsedStep: -1 });
      expect(r.kind).toBe('mismatch');
    }
  });

  it('boundary seconds 29/30/31 shift the current step', async () => {
    const c = await totpAt(SEED_SHA1, s - 1);
    expect((await matchCode({ secret: SEED_SHA1, code: c, nowSeconds: now + 29, lastUsedStep: -1 })).kind).toBe('match');
    expect((await matchCode({ secret: SEED_SHA1, code: c, nowSeconds: now + 30, lastUsedStep: -1 })).kind).toBe('mismatch');
  });

  it('reports replay for steps at or before last_used_step', async () => {
    const r = await matchCode({ secret: SEED_SHA1, code: await totpAt(SEED_SHA1, s), nowSeconds: now, lastUsedStep: s });
    expect(r).toEqual({ kind: 'replay', step: s });
    // a future step was used → the current step is now rejected too
    const r2 = await matchCode({ secret: SEED_SHA1, code: await totpAt(SEED_SHA1, s), nowSeconds: now, lastUsedStep: s + 1 });
    expect(r2.kind).toBe('replay');
  });
});

describe('base32', () => {
  it('round-trips RFC 4648 vectors', () => {
    const cases: [string, string][] = [['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']];
    for (const [plain, encoded] of cases) {
      expect(base32Encode(enc.encode(plain))).toBe(encoded);
      expect(new TextDecoder().decode(base32Decode(encoded))).toBe(plain);
    }
  });
  it('accepts lower-case, spaces and padding; rejects invalid characters', () => {
    expect(new TextDecoder().decode(base32Decode('mzxw 6ytb oi======'))).toBe('foobar');
    expect(() => base32Decode('MZXW1')).toThrow();
  });
});

describe('otpauth URI', () => {
  it('encodes label and issuer', () => {
    const uri = buildOtpauthUri({ issuer: 'My Service', accountName: 'user@example.com', secret: SEED_SHA1 });
    expect(uri).toBe(
      `otpauth://totp/My%20Service:user%40example.com?secret=${base32Encode(SEED_SHA1)}&issuer=My%20Service&algorithm=SHA1&digits=6&period=30`,
    );
  });
});
