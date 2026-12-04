import { run } from '../repositories/db';
import { randomId } from '../utils/encoding';
import { GUARD_EXISTS } from '../repositories/credential.repo';

export type AuthEvent = 'SETUP' | 'ACTIVATE' | 'VERIFY' | 'RECOVERY_VERIFY' | 'DISABLE' | 'RESET' | 'RECOVERY_REGENERATE';
export type AuthResult = 'SUCCESS' | 'FAIL';

export interface AuditEntry {
  projectId: string;
  userId: string | null;
  event: AuthEvent;
  result: AuthResult;
  errorCode?: string | null;
  challengeId?: string | null;
  requestId: string;
  now: number;
}

const INSERT_COLUMNS = '(id, project_id, user_id, event, result, error_code, challenge_id, request_id, created_at)';

export function auditStmt(db: D1Database, e: AuditEntry): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO auth_logs ${INSERT_COLUMNS} VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`)
    .bind(randomId('log'), e.projectId, e.userId, e.event, e.result, e.errorCode ?? null, e.challengeId ?? null, e.requestId, e.now);
}

/** Success log that is only written if this request's guard UPDATE on `credentialId` succeeded. */
export function guardedAuditStmt(db: D1Database, credentialId: string, e: AuditEntry): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO auth_logs ${INSERT_COLUMNS}
       SELECT ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?2, ?10 WHERE ${GUARD_EXISTS}`,
    )
    .bind(credentialId, e.requestId, randomId('log'), e.projectId, e.userId, e.event, e.result, e.errorCode ?? null, e.challengeId ?? null, e.now);
}

export async function writeAudit(db: D1Database, e: AuditEntry): Promise<void> {
  await run(auditStmt(db, e));
}

