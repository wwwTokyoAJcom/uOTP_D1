import type { TotpAlgorithm } from '../services/totp.service';
import { all, first } from './db';

export type CredentialStatus = 'PENDING' | 'ACTIVE';

export interface CredentialRow {
  id: string;
  project_id: string;
  user_id: string;
  encrypted_secret: string;
  encryption_iv: string;
  key_version: number;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  status: CredentialStatus;
  last_used_step: number;
  failed_attempts: number;
  locked_until: number | null;
  version: number;
  created_at: number;
  updated_at: number;
  pending_expires_at: number | null;
  activated_at: number | null;
  last_verified_at: number | null;
}

const COLUMNS = `id, project_id, user_id, encrypted_secret, encryption_iv, key_version, algorithm, digits, period,
  status, last_used_step, failed_attempts, locked_until, version, created_at, updated_at,
  pending_expires_at, activated_at, last_verified_at`;

export interface UserCredentials {
  active: CredentialRow | null;
  pending: CredentialRow | null;
}

export async function findUserCredentials(db: D1Database, projectId: string, userId: string): Promise<UserCredentials> {
  const rows = await all<CredentialRow>(
    db
      .prepare(`SELECT ${COLUMNS} FROM totp_credentials WHERE project_id = ?1 AND user_id = ?2 AND status IN ('PENDING','ACTIVE')`)
      .bind(projectId, userId),
  );
  return {
    active: rows.find((r) => r.status === 'ACTIVE') ?? null,
    pending: rows.find((r) => r.status === 'PENDING') ?? null,
  };
}

export function findCredentialById(db: D1Database, projectId: string, id: string): Promise<CredentialRow | null> {
  return first<CredentialRow>(
    db.prepare(`SELECT ${COLUMNS} FROM totp_credentials WHERE id = ?1 AND project_id = ?2`).bind(id, projectId),
  );
}

export function isLocked(row: Pick<CredentialRow, 'locked_until'>, now: number): boolean {
  return row.locked_until !== null && row.locked_until > now;
}

/**
 * D4: atomic failure counter. Requests made while locked do not match (no lock extension).
 * The first failure after a lock expired starts a new window.
 */
export function recordFailureStmt(
  db: D1Database,
  p: { credentialId: string; projectId: string; now: number; maxAttempts: number; lockSeconds: number },
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE totp_credentials
       SET failed_attempts = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_attempts + 1 END,
           locked_until = CASE WHEN (CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_attempts + 1 END) >= ?4
                               THEN ?3 + ?5 ELSE NULL END,
           updated_at = ?3
       WHERE id = ?1 AND project_id = ?2
         AND (locked_until IS NULL OR locked_until <= ?3)
       RETURNING failed_attempts, locked_until`,
    )
    .bind(p.credentialId, p.projectId, p.now, p.maxAttempts, p.lockSeconds);
}

/** EXISTS predicate tying follow-up statements to the guard UPDATE of this request (D3). */
export const GUARD_EXISTS = 'EXISTS (SELECT 1 FROM totp_credentials WHERE id = ?1 AND last_request_id = ?2)';
