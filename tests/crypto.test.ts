import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, hmacHex } from '../src/services/crypto.service';
import { base64ToBytes, bytesToBase64 } from '../src/utils/encoding';

const aad = { projectId: 'prj_a', userId: 'u1', credentialId: 'enr_x' };
const secret = new Uint8Array(20).map((_, i) => i);

describe('AES-256-GCM secret encryption', () => {
  it('round-trips and uses a fresh 96-bit IV each time', async () => {
    const a = await encryptSecret(env, secret, aad);
    const b = await encryptSecret(env, secret, aad);
    expect(base64ToBytes(a.iv).byteLength).toBe(12);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(await decryptSecret(env, a, aad)).toEqual(secret);
  });

  it('fails when AAD differs (row moved to another project/user/credential)', async () => {
    const e = await encryptSecret(env, secret, aad);
    await expect(decryptSecret(env, e, { ...aad, userId: 'u2' })).rejects.toThrow();
    await expect(decryptSecret(env, e, { ...aad, projectId: 'prj_b' })).rejects.toThrow();
    await expect(decryptSecret(env, e, { ...aad, credentialId: 'enr_y' })).rejects.toThrow();
  });

  it('detects ciphertext tampering', async () => {
    const e = await encryptSecret(env, secret, aad);
    const bytes = base64ToBytes(e.ciphertext);
    bytes[0] = bytes[0]! ^ 1;
    await expect(decryptSecret(env, { ...e, ciphertext: bytesToBase64(bytes) }, aad)).rejects.toThrow();
  });

  it('decrypts with the stored key version after rotation', async () => {
    const v1 = await encryptSecret(env, secret, aad);
    expect(v1.keyVersion).toBe(1);
    const rotated = { ...env, OTP_CURRENT_KEY_VERSION: '2' };
    const v2 = await encryptSecret(rotated, secret, aad);
    expect(v2.keyVersion).toBe(2);
    expect(await decryptSecret(rotated, v1, aad)).toEqual(secret);
    expect(await decryptSecret(rotated, v2, aad)).toEqual(secret);
    await expect(decryptSecret(env, { ...v2, keyVersion: 1 }, aad)).rejects.toThrow();
  });

  it('rejects separator characters in AAD components', async () => {
    await expect(encryptSecret(env, secret, { ...aad, userId: 'a|b' })).rejects.toThrow();
  });
});

describe('hmacHex', () => {
  it('is deterministic per secret and differs across secrets', async () => {
    expect(await hmacHex('k1', 'm')).toBe(await hmacHex('k1', 'm'));
    expect(await hmacHex('k1', 'm')).not.toBe(await hmacHex('k2', 'm'));
  });
});
