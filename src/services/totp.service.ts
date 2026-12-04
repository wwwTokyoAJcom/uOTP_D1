import { TOTP_CONFIG } from '../config';
import { base32Encode, randomBytes, timingSafeEqualString } from '../utils/encoding';

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

const HASH_NAME: Record<TotpAlgorithm, string> = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' };

export function generateSecret(): Uint8Array {
  return randomBytes(TOTP_CONFIG.secretLength);
}

export function timeStep(nowSeconds: number, period: number = TOTP_CONFIG.period): number {
  return Math.floor(nowSeconds / period);
}

/** RFC 4226 HOTP with RFC 6238 hash selection. */
export async function hotp(secret: Uint8Array, counter: number, digits: number, algorithm: TotpAlgorithm = 'SHA1'): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: HASH_NAME[algorithm] }, false, ['sign']);
  const msg = new Uint8Array(8);
  // counter fits in 53 bits; split into high/low 32-bit words for big-endian encoding
  const view = new DataView(msg.buffer);
  view.setUint32(0, Math.floor(counter / 0x1_0000_0000));
  view.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return (binary % 10 ** digits).toString().padStart(digits, '0');
}

export function totpAt(secret: Uint8Array, step: number, digits: number = TOTP_CONFIG.digits, algorithm: TotpAlgorithm = 'SHA1') {
  return hotp(secret, step, digits, algorithm);
}

export type MatchResult =
  | { kind: 'match'; step: number }
  | { kind: 'replay'; step: number }
  | { kind: 'mismatch' };

/**
 * Finds which step within ±window the code belongs to. Candidates are checked current-first,
 * then past, then future. Every candidate is computed and compared so timing does not leak
 * which step matched. A matching step at or before `lastUsedStep` is reported as a replay.
 */
export async function matchCode(params: {
  secret: Uint8Array;
  code: string;
  nowSeconds: number;
  lastUsedStep: number;
  digits?: number;
  period?: number;
  window?: number;
}): Promise<MatchResult> {
  const { secret, code, nowSeconds, lastUsedStep } = params;
  const digits = params.digits ?? TOTP_CONFIG.digits;
  const period = params.period ?? TOTP_CONFIG.period;
  const window = params.window ?? TOTP_CONFIG.window;
  const current = timeStep(nowSeconds, period);

  const steps = [current];
  for (let d = 1; d <= window; d++) steps.push(current - d, current + d);

  const candidates = await Promise.all(steps.map((s) => (s >= 0 ? totpAt(secret, s, digits) : Promise.resolve(''))));
  let matched: number | undefined;
  for (let i = 0; i < steps.length; i++) {
    const equal = timingSafeEqualString(candidates[i]!, code);
    if (equal && matched === undefined) matched = steps[i];
  }
  if (matched === undefined) return { kind: 'mismatch' };
  return matched > lastUsedStep ? { kind: 'match', step: matched } : { kind: 'replay', step: matched };
}

/** Key URI per https://github.com/google/google-authenticator/wiki/Key-Uri-Format */
export function buildOtpauthUri(params: { issuer: string; accountName: string; secret: Uint8Array }): string {
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.accountName)}`;
  const query = [
    `secret=${base32Encode(params.secret)}`,
    `issuer=${encodeURIComponent(params.issuer)}`,
    `algorithm=${TOTP_CONFIG.algorithm}`,
    `digits=${TOTP_CONFIG.digits}`,
    `period=${TOTP_CONFIG.period}`,
  ].join('&');
  return `otpauth://totp/${label}?${query}`;
}
