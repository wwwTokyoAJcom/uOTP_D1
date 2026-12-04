import { all, batch, first, run } from '../repositories/db';
import type { Env } from '../types';
import { type Cursor, encodeCursor } from '../utils/cursor';
import { randomId } from '../utils/encoding';
import { ApiError } from '../utils/errors';
import { apiKeyHint, generateApiKey, hashApiKey } from './apikey.service';
import { decryptSecret, encryptSecret, needsReencryption } from './crypto.service';

export interface ProjectDto {
  id: string;
  name: string;
  issuer: string;
  status: 'ACTIVE' | 'DISABLED';
  created_at: number;
  updated_at: number;
  active_users: number;
}

export interface ApiKeyDto {
  id: string;
  project_id: string;
  name: string;
  key_hint: string;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
}

const PROJECT_SELECT = `SELECT p.id, p.name, p.issuer, p.status, p.created_at, p.updated_at,
  (SELECT COUNT(*) FROM totp_credentials c WHERE c.project_id = p.id AND c.status = 'ACTIVE') AS active_users
  FROM projects p`;
const KEY_SELECT = 'SELECT id, project_id, name, key_hint, created_at, expires_at, revoked_at FROM project_api_keys';

export function listProjects(db: D1Database): Promise<ProjectDto[]> {
  return all<ProjectDto>(db.prepare(`${PROJECT_SELECT} ORDER BY p.created_at DESC, p.id DESC`));
}

export async function getProject(db: D1Database, id: string): Promise<ProjectDto> {
  const project = await first<ProjectDto>(db.prepare(`${PROJECT_SELECT} WHERE p.id = ?1`).bind(id));
  if (!project) throw new ApiError('NOT_FOUND', 'Project not found');
  return project;
}

export async function createProject(db: D1Database, input: { name: string; issuer: string }, now: number): Promise<ProjectDto> {
  const id = randomId('prj');
  await run(
    db
      .prepare("INSERT INTO projects (id, name, issuer, status, created_at, updated_at) VALUES (?1, ?2, ?3, 'ACTIVE', ?4, ?4)")
      .bind(id, input.name, input.issuer, now),
  );
  return getProject(db, id);
}

export async function updateProject(
  db: D1Database,
  id: string,
  patch: { name?: string; issuer?: string; status?: 'ACTIVE' | 'DISABLED' },
  now: number,
): Promise<ProjectDto> {
  const result = await run(
    db
      .prepare(
        `UPDATE projects SET name = COALESCE(?2, name), issuer = COALESCE(?3, issuer), status = COALESCE(?4, status), updated_at = ?5
         WHERE id = ?1`,
      )
      .bind(id, patch.name ?? null, patch.issuer ?? null, patch.status ?? null, now),
  );
  if (result.meta.changes !== 1) throw new ApiError('NOT_FOUND', 'Project not found');
  return getProject(db, id);
}

export async function listKeys(db: D1Database, projectId: string): Promise<ApiKeyDto[]> {
  await getProject(db, projectId);
  return all<ApiKeyDto>(db.prepare(`${KEY_SELECT} WHERE project_id = ?1 ORDER BY created_at DESC, id DESC`).bind(projectId));
}

export async function createKey(
  env: Env,
  projectId: string,
  input: { name: string; expiresAt: number | null },
  now: number,
): Promise<{ key: ApiKeyDto; api_key: string }> {
  await getProject(env.DB, projectId);
  if (input.expiresAt !== null && input.expiresAt <= now) throw new ApiError('INVALID_REQUEST', 'expires_at must be in the future');
  const raw = generateApiKey();
  const id = randomId('key');
  await run(
    env.DB.prepare(
      `INSERT INTO project_api_keys (id, project_id, key_hash, key_hint, name, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    ).bind(id, projectId, await hashApiKey(env, raw), apiKeyHint(raw), input.name, now, input.expiresAt),
  );
  const key = await first<ApiKeyDto>(env.DB.prepare(`${KEY_SELECT} WHERE id = ?1`).bind(id));
  return { key: key!, api_key: raw };
}

export async function revokeKey(db: D1Database, projectId: string, keyId: string, now: number): Promise<ApiKeyDto> {
  await run(
    db.prepare('UPDATE project_api_keys SET revoked_at = ?3 WHERE id = ?1 AND project_id = ?2 AND revoked_at IS NULL').bind(keyId, projectId, now),
  );
  const key = await first<ApiKeyDto>(db.prepare(`${KEY_SELECT} WHERE id = ?1 AND project_id = ?2`).bind(keyId, projectId));
  if (!key) throw new ApiError('NOT_FOUND', 'API key not found');
  return key;
}

export async function overview(db: D1Database, now: number) {
  const since = now - 24 * 60 * 60;
  const [projects, users, logs] = await batch(db, [
    db.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(status = 'ACTIVE'), 0) AS active FROM projects"),
    db.prepare("SELECT COUNT(*) AS n FROM totp_credentials WHERE status = 'ACTIVE'"),
    db.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(result = 'SUCCESS'), 0) AS success FROM auth_logs WHERE created_at >= ?1").bind(since),
  ]);
  const p = projects!.results[0] as { total: number; active: number };
  const u = users!.results[0] as { n: number };
  const l = logs!.results[0] as { total: number; success: number };
  return {
    projects: p.total,
    active_projects: p.active,
    active_users: u.n,
    requests_24h: l.total,
    success_24h: l.success,
    success_rate_24h: l.total > 0 ? l.success / l.total : null,
  };
}

export async function stats(db: D1Database, projectId: string, from: number, to: number) {
  await getProject(db, projectId);
  const [byEvent, daily, users] = await batch(db, [
    db
      .prepare(
        `SELECT event, COALESCE(SUM(result = 'SUCCESS'), 0) AS success, COALESCE(SUM(result = 'FAIL'), 0) AS fail
         FROM auth_logs WHERE project_id = ?1 AND created_at >= ?2 AND created_at <= ?3 GROUP BY event ORDER BY event`,
      )
      .bind(projectId, from, to),
    db
      .prepare(
        `SELECT date(created_at, 'unixepoch') AS date, COALESCE(SUM(result = 'SUCCESS'), 0) AS success,
                COALESCE(SUM(result = 'FAIL'), 0) AS fail
         FROM auth_logs WHERE project_id = ?1 AND created_at >= ?2 AND created_at <= ?3 GROUP BY 1 ORDER BY 1`,
      )
      .bind(projectId, from, to),
    db
      .prepare(
        `SELECT COALESCE(SUM(status = 'ACTIVE'), 0) AS active, COALESCE(SUM(status = 'PENDING'), 0) AS pending
         FROM totp_credentials WHERE project_id = ?1`,
      )
      .bind(projectId),
  ]);
  const events = byEvent!.results as { event: string; success: number; fail: number }[];
  const success = events.reduce((s, e) => s + e.success, 0);
  const fail = events.reduce((s, e) => s + e.fail, 0);
  const u = users!.results[0] as { active: number; pending: number };
  return {
    from, to,
    total: success + fail,
    success, fail,
    success_rate: success + fail > 0 ? success / (success + fail) : null,
    active_users: u.active,
    pending_users: u.pending,
    by_event: events,
    daily: daily!.results as { date: string; success: number; fail: number }[],
  };
}

function page<T extends { created_at: number; id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, next_cursor: rows.length > limit && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null };
}

function cursorClause(cursor: Cursor | undefined, params: unknown[]): string {
  if (!cursor) return '';
  params.push(cursor.createdAt, cursor.id);
  const a = params.length - 1;
  const b = params.length;
  return ` AND (created_at < ?${a} OR (created_at = ?${a} AND id < ?${b}))`;
}

export async function listLogs(
  db: D1Database,
  projectId: string,
  q: { limit: number; cursor?: Cursor; userId?: string; event?: string; result?: string; from?: number; to?: number },
) {
  await getProject(db, projectId);
  const params: unknown[] = [projectId];
  let where = 'project_id = ?1';
  const add = (clause: string, value: unknown) => {
    params.push(value);
    where += ` AND ${clause.replace('?', `?${params.length}`)}`;
  };
  if (q.userId) add('user_id = ?', q.userId);
  if (q.event) add('event = ?', q.event);
  if (q.result) add('result = ?', q.result);
  if (q.from !== undefined) add('created_at >= ?', q.from);
  if (q.to !== undefined) add('created_at <= ?', q.to);
  where += cursorClause(q.cursor, params);
  params.push(q.limit + 1);
  const rows = await all<{ id: string; created_at: number }>(
    db
      .prepare(
        `SELECT id, user_id, event, result, error_code, challenge_id, request_id, created_at FROM auth_logs
         WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?${params.length}`,
      )
      .bind(...params),
  );
  return page(rows, q.limit);
}

export async function listUsers(
  db: D1Database,
  projectId: string,
  q: { limit: number; cursor?: Cursor; userIdPrefix?: string; status?: 'ACTIVE' | 'PENDING' },
) {
  await getProject(db, projectId);
  const params: unknown[] = [projectId];
  let where = "project_id = ?1 AND status IN ('ACTIVE','PENDING')";
  if (q.userIdPrefix) {
    params.push(`${q.userIdPrefix.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
    where += ` AND user_id LIKE ?${params.length} ESCAPE '\\'`;
  }
  if (q.status) {
    params.push(q.status);
    where += ` AND status = ?${params.length}`;
  }
  where += cursorClause(q.cursor, params);
  params.push(q.limit + 1);
  const rows = await all<{ id: string; created_at: number } & Record<string, unknown>>(
    db
      .prepare(
        `SELECT id, user_id, status, failed_attempts, locked_until, created_at, activated_at, last_verified_at, pending_expires_at
         FROM totp_credentials WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?${params.length}`,
      )
      .bind(...params),
  );
  const result = page(rows, q.limit);
  return {
    items: result.items.map(({ id, ...rest }) => ({ enrollment_id: id, ...rest })),
    next_cursor: result.next_cursor,
  };
}

/**
 * Key rotation (development-plan 6.6): re-encrypts up to `limit` credentials still on an old
 * key version. Uses optimistic `version` checks so concurrent verifications are never lost.
 */
export async function reencryptBatch(env: Env, limit: number, now: number) {
  const current = Number(env.OTP_CURRENT_KEY_VERSION);
  const rows = await all<{
    id: string; project_id: string; user_id: string; encrypted_secret: string; encryption_iv: string; key_version: number; version: number;
  }>(
    env.DB.prepare(
      `SELECT id, project_id, user_id, encrypted_secret, encryption_iv, key_version, version
       FROM totp_credentials WHERE key_version <> ?1 LIMIT ?2`,
    ).bind(current, limit),
  );
  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!needsReencryption(env, row.key_version)) continue;
    const aad = { projectId: row.project_id, userId: row.user_id, credentialId: row.id };
    const secret = await decryptSecret(env, { ciphertext: row.encrypted_secret, iv: row.encryption_iv, keyVersion: row.key_version }, aad);
    const enc = await encryptSecret(env, secret, aad);
    const res = await run(
      env.DB.prepare(
        `UPDATE totp_credentials SET encrypted_secret = ?3, encryption_iv = ?4, key_version = ?5, version = version + 1, updated_at = ?6
         WHERE id = ?1 AND version = ?2`,
      ).bind(row.id, row.version, enc.ciphertext, enc.iv, enc.keyVersion, now),
    );
    if (res.meta.changes === 1) updated++;
    else skipped++;
  }
  const remaining = await first<{ n: number }>(env.DB.prepare('SELECT COUNT(*) AS n FROM totp_credentials WHERE key_version <> ?1').bind(current));
  return { current_key_version: current, updated, skipped, remaining: remaining?.n ?? 0 };
}

