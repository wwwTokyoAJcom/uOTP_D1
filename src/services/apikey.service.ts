import { SECURITY_CONFIG } from '../config';
import type { Env } from '../types';
import { base32Encode, randomBytes } from '../utils/encoding';
import { hmacHex } from './crypto.service';

const API_KEY_PATTERN = new RegExp(`^${SECURITY_CONFIG.apiKeyPrefix}[A-Z2-7]{52}$`);

export function generateApiKey(): string {
  return SECURITY_CONFIG.apiKeyPrefix + base32Encode(randomBytes(SECURITY_CONFIG.apiKeyBytes));
}

export function isWellFormedApiKey(key: string): boolean {
  return API_KEY_PATTERN.test(key);
}

export function hashApiKey(env: Env, key: string): Promise<string> {
  return hmacHex(env.API_KEY_HASH_SECRET, `api-key:v1:${key}`);
}

export function apiKeyHint(key: string): string {
  return key.slice(-4);
}
