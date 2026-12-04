import { SECURITY_CONFIG } from '../config';
import type { Env } from '../types';
import { base32Encode, randomBytes } from '../utils/encoding';
import { hmacHex } from './crypto.service';

/** Returns normalised 26-char codes (no separators). */
export function generateRecoveryCodes(): string[] {
  return Array.from({ length: SECURITY_CONFIG.recoveryCodeCount }, () =>
    base32Encode(randomBytes(SECURITY_CONFIG.recoveryCodeBytes)),
  );
}

/** XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX */
export function formatRecoveryCode(normalised: string): string {
  return [0, 5, 10, 15, 20].map((start, i) => normalised.slice(start, i === 4 ? undefined : start + 5)).join('-');
}

/** Bound to the credential so identical hashes never correlate across credentials. */
export function hashRecoveryCode(env: Env, credentialId: string, normalised: string): Promise<string> {
  return hmacHex(env.RECOVERY_CODE_HASH_SECRET, `recovery:v1:${credentialId}:${normalised}`);
}
