import type { Env } from '../types';
import { base64ToBytes, bytesToBase64, bytesToHex, randomBytes } from '../utils/encoding';

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  keyVersion: number;
}

export interface AadParts {
  projectId: string;
  userId: string;
  credentialId: string;
}

/** Unambiguous: none of the fields may contain '|' (enforced by input validation / id format). */
export function buildAad(parts: AadParts): Uint8Array {
  for (const value of Object.values(parts)) {
    if (value.includes('|')) throw new Error('AAD component contains separator');
  }
  return new TextEncoder().encode(`v1|${parts.projectId}|${parts.userId}|${parts.credentialId}`);
}

const aesKeyCache = new Map<string, Promise<CryptoKey>>();
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

function currentKeyVersion(env: Env): number {
  const version = Number(env.OTP_CURRENT_KEY_VERSION);
  if (!Number.isInteger(version) || version < 1) throw new Error('OTP_CURRENT_KEY_VERSION is not configured');
  return version;
}

function aesKey(env: Env, version: number): Promise<CryptoKey> {
  const material = env[`OTP_MASTER_KEY_V${version}`];
  if (!material) throw new Error(`Encryption key version ${version} is not configured`);
  const cacheKey = `${version}:${material}`;
  let key = aesKeyCache.get(cacheKey);
  if (!key) {
    const raw = base64ToBytes(material);
    if (raw.byteLength !== 32) throw new Error(`Encryption key version ${version} must be 32 bytes`);
    key = crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    aesKeyCache.set(cacheKey, key);
  }
  return key;
}

export function needsReencryption(env: Env, keyVersion: number): boolean {
  return keyVersion !== currentKeyVersion(env);
}

export async function encryptSecret(env: Env, secret: Uint8Array, aad: AadParts): Promise<EncryptedSecret> {
  const keyVersion = currentKeyVersion(env);
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: buildAad(aad) },
    await aesKey(env, keyVersion),
    secret,
  );
  return { ciphertext: bytesToBase64(new Uint8Array(ciphertext)), iv: bytesToBase64(iv), keyVersion };
}

export async function decryptSecret(env: Env, stored: EncryptedSecret, aad: AadParts): Promise<Uint8Array> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(stored.iv), additionalData: buildAad(aad) },
    await aesKey(env, stored.keyVersion),
    base64ToBytes(stored.ciphertext),
  );
  return new Uint8Array(plaintext);
}

/** HMAC-SHA256 keyed by a Worker secret (the secret string's UTF-8 bytes). Hex output. */
export async function hmacHex(secret: string, message: string): Promise<string> {
  if (!secret) throw new Error('HMAC secret is not configured');
  let key = hmacKeyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    hmacKeyCache.set(secret, key);
  }
  const mac = await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode(message));
  return bytesToHex(new Uint8Array(mac));
}
