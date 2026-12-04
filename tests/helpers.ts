import { env, exports } from 'cloudflare:workers';
import { vi } from 'vitest';
import { totpAt } from '../src/services/totp.service';
import { base32Decode } from '../src/utils/encoding';

export const BASE = 'https://otp.test';

/** Fixed clock: aligned to the start of a 30 s step so ±1 step math is deterministic. */
export const T0 = 1_800_000_000 - (1_800_000_000 % 30);

export function setNow(seconds: number): void {
  vi.spyOn(Date, 'now').mockReturnValue(seconds * 1000);
}

export async function call(path: string, init: { method?: string; body?: unknown; apiKey?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.apiKey) headers.Authorization = `Bearer ${init.apiKey}`;
  const worker = (exports as unknown as { default: Fetcher }).default;
  const res = await worker.fetch(
    new Request(BASE + path, { method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'), headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined }),
  );
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json, text };
}

export async function resetDb(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM recovery_codes'),
    env.DB.prepare('DELETE FROM totp_credentials'),
    env.DB.prepare('DELETE FROM auth_logs'),
    env.DB.prepare('DELETE FROM project_api_keys'),
    env.DB.prepare('DELETE FROM projects'),
  ]);
}

export async function createProject(name = 'Test', issuer = 'MyService') {
  const p = await call('/admin/api/projects', { body: { name, issuer } });
  if (p.status !== 201) throw new Error(`createProject failed: ${p.text}`);
  const k = await call(`/admin/api/projects/${p.json.data.id}/keys`, { body: { name: 'test key' } });
  if (k.status !== 201) throw new Error(`createKey failed: ${k.text}`);
  return { projectId: p.json.data.id as string, apiKey: k.json.data.api_key as string, keyId: k.json.data.key.id as string };
}

export function code(secretB32: string, step: number): Promise<string> {
  return totpAt(base32Decode(secretB32), step);
}

export const step = (seconds: number) => Math.floor(seconds / 30);

/** Enrolls and activates `userId`; activation consumes step(T0). Returns secret + recovery codes. */
export async function enroll(apiKey: string, userId: string, now = T0) {
  setNow(now);
  const setup = await call('/v1/totp/setup', { apiKey, body: { user_id: userId, account_name: `${userId}@example.com` } });
  if (setup.status !== 200) throw new Error(`setup failed: ${setup.text}`);
  const secret = setup.json.data.secret as string;
  const act = await call('/v1/totp/activate', {
    apiKey,
    body: { user_id: userId, enrollment_id: setup.json.data.enrollment_id, code: await code(secret, step(now)) },
  });
  if (act.status !== 200) throw new Error(`activate failed: ${act.text}`);
  return { secret, recoveryCodes: act.json.data.recovery_codes as string[], enrollmentId: setup.json.data.enrollment_id as string };
}
