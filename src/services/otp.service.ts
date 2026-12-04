import { SECURITY_CONFIG } from '../config';
import {
  type CredentialRow,
  GUARD_EXISTS,
  findCredentialById,
  findUserCredentials,
  isLocked,
  recordFailureStmt,
} from '../repositories/credential.repo';
import { batch, first } from '../repositories/db';
import type { Env } from '../types';
import { base32Encode, randomId } from '../utils/encoding';
import { ApiError, type ErrorCode, lockedError } from '../utils/errors';
import type { SecondFactor } from '../utils/validation';
import { type AuthEvent, auditStmt, guardedAuditStmt, writeAudit } from './audit.service';
import { decryptSecret, encryptSecret } from './crypto.service';
import { formatRecoveryCode, generateRecoveryCodes, hashRecoveryCode } from './recovery.service';
import { buildOtpauthUri, generateSecret, matchCode } from './totp.service';

export interface OtpContext {
  env: Env;
  db: D1Database;
  projectId: string;
  issuer: string;
  requestId: string;
  now: number;
}

type Proof = { kind: 'totp'; step: number } | { kind: 'recovery'; codeHash: string };

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function aadOf(row: Pick<CredentialRow, 'project_id' | 'user_id' | 'id'>) {
  return { projectId: row.project_id, userId: row.user_id, credentialId: row.id };
}

function decrypt(ctx: OtpContext, row: CredentialRow): Promise<Uint8Array> {
  return decryptSecret(ctx.env, { ciphertext: row.encrypted_secret, iv: row.encryption_iv, keyVersion: row.key_version }, aadOf(row));
}

async function failure(ctx: OtpContext, userId: string, event: AuthEvent, code: ErrorCode, challengeId?: string): Promise<never> {
  await writeAudit(ctx.db, { projectId: ctx.projectId, userId, event, result: 'FAIL', errorCode: code, challengeId, requestId: ctx.requestId, now: ctx.now });
  throw new ApiError(code);
}

async function assertNotLocked(ctx: OtpContext, row: CredentialRow, event: AuthEvent, challengeId?: string): Promise<void> {
  if (!isLocked(row, ctx.now)) return;
  await writeAudit(ctx.db, {
    projectId: ctx.projectId, userId: row.user_id, event, result: 'FAIL', errorCode: 'ACCOUNT_LOCKED', challengeId, requestId: ctx.requestId, now: ctx.now,
  });
  throw lockedError(row.locked_until!, ctx.now);
}

/** Counts a failed code attempt atomically (D4) and throws the matching error. */
async function failAttempt(ctx: OtpContext, row: CredentialRow, event: AuthEvent, code: ErrorCode, challengeId?: string): Promise<never> {
  const [counter] = await batch(ctx.db, [
    recordFailureStmt(ctx.db, {
      credentialId: row.id, projectId: ctx.projectId, now: ctx.now,
      maxAttempts: SECURITY_CONFIG.maxFailedAttempts, lockSeconds: SECURITY_CONFIG.lockSeconds,
    }),
    auditStmt(ctx.db, { projectId: ctx.projectId, userId: row.user_id, event, result: 'FAIL', errorCode: code, challengeId, requestId: ctx.requestId, now: ctx.now }),
  ]);
  const updated = counter?.results[0] as { failed_attempts: number; locked_until: number | null } | undefined;
  if (!updated) {
    // Locked (or removed) concurrently by another request.
    const fresh = await findCredentialById(ctx.db, ctx.projectId, row.id);
    if (fresh && isLocked(fresh, ctx.now)) throw lockedError(fresh.locked_until!, ctx.now);
    throw new ApiError(code);
  }
  if (updated.locked_until !== null && updated.locked_until > ctx.now) throw lockedError(updated.locked_until, ctx.now);
  throw new ApiError(code);
}

async function checkTotp(ctx: OtpContext, row: CredentialRow, code: string, event: AuthEvent, challengeId?: string): Promise<Proof> {
  const result = await matchCode({
    secret: await decrypt(ctx, row), code, nowSeconds: ctx.now, lastUsedStep: row.last_used_step, digits: row.digits, period: row.period,
  });
  if (result.kind !== 'match') return failAttempt(ctx, row, event, 'INVALID_OTP', challengeId);
  return { kind: 'totp', step: result.step };
}

async function unusedRecoveryCodeExists(ctx: OtpContext, credentialId: string, codeHash: string): Promise<boolean> {
  const hit = await first<{ one: number }>(
    ctx.db
      .prepare(
        `SELECT 1 AS one FROM recovery_codes rc JOIN totp_credentials c ON c.id = rc.credential_id
         WHERE rc.credential_id = ?1 AND c.project_id = ?2 AND rc.code_hash = ?3 AND rc.used_at IS NULL`,
      )
      .bind(credentialId, ctx.projectId, codeHash),
  );
  return hit !== null;
}

async function checkFactor(ctx: OtpContext, row: CredentialRow, factor: SecondFactor, event: AuthEvent, challengeId?: string): Promise<Proof> {
  if (factor.kind === 'totp') return checkTotp(ctx, row, factor.code, event, challengeId);
  const codeHash = await hashRecoveryCode(ctx.env, row.id, factor.recoveryCode);
  if (!(await unusedRecoveryCodeExists(ctx, row.id, codeHash))) {
    return failAttempt(ctx, row, event, 'INVALID_RECOVERY_CODE', challengeId);
  }
  return { kind: 'recovery', codeHash };
}

/**
 * Guard UPDATE (D3): consumes the proof on `row` and stamps `last_request_id`. Its `changes`
 * decides success; every follow-up statement must be conditioned on GUARD_EXISTS.
 */
function guardStmts(ctx: OtpContext, row: CredentialRow, proof: Proof): D1PreparedStatement[] {
  const common = `last_request_id = ?2, version = version + 1, failed_attempts = 0, locked_until = NULL,
                  last_verified_at = ?3, updated_at = ?3`;
  const where = `id = ?1 AND project_id = ?4 AND user_id = ?5 AND status = ?6 AND version = ?7
                 AND (locked_until IS NULL OR locked_until <= ?3)
                 AND (status <> 'PENDING' OR pending_expires_at > ?3)`;
  const base = [row.id, ctx.requestId, ctx.now, ctx.projectId, row.user_id, row.status, row.version] as const;
  if (proof.kind === 'totp') {
    return [
      ctx.db
        .prepare(`UPDATE totp_credentials SET last_used_step = ?8, ${common} WHERE ${where} AND last_used_step < ?8`)
        .bind(...base, proof.step),
    ];
  }
  return [
    ctx.db
      .prepare(
        `UPDATE totp_credentials SET ${common} WHERE ${where}
         AND EXISTS (SELECT 1 FROM recovery_codes WHERE credential_id = ?1 AND code_hash = ?8 AND used_at IS NULL)`,
      )
      .bind(...base, proof.codeHash),
    ctx.db
      .prepare(`UPDATE recovery_codes SET used_at = ?3 WHERE credential_id = ?1 AND code_hash = ?4 AND used_at IS NULL AND ${GUARD_EXISTS}`)
      .bind(row.id, ctx.requestId, ctx.now, proof.codeHash),
  ];
}

/**
 * Runs guard + follow-ups atomically. On a guard miss the row is re-read: replays/used codes
 * count as failures, locks and state changes surface as errors, and a plain version race is
 * retried once with the fresh row. A successful OTP is never replayed into a second success.
 */
async function executeGuarded(
  ctx: OtpContext,
  initial: CredentialRow,
  proof: Proof,
  event: AuthEvent,
  followUps: (row: CredentialRow) => D1PreparedStatement[],
  challengeId?: string,
): Promise<D1Result[]> {
  let row = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    const results = await batch(ctx.db, [...guardStmts(ctx, row, proof), ...followUps(row)]);
    if (results[0]?.meta.changes === 1) return results;

    const fresh = await findCredentialById(ctx.db, ctx.projectId, row.id);
    if (!fresh || fresh.status !== row.status) throw new ApiError('STATE_CONFLICT');
    if (isLocked(fresh, ctx.now)) throw lockedError(fresh.locked_until!, ctx.now);
    if (fresh.status === 'PENDING' && (fresh.pending_expires_at ?? 0) <= ctx.now) throw new ApiError('ENROLLMENT_EXPIRED');
    if (proof.kind === 'totp' && fresh.last_used_step >= proof.step) {
      return failAttempt(ctx, fresh, event, 'INVALID_OTP', challengeId);
    }
    if (proof.kind === 'recovery' && !(await unusedRecoveryCodeExists(ctx, fresh.id, proof.codeHash))) {
      return failAttempt(ctx, fresh, event, 'INVALID_RECOVERY_CODE', challengeId);
    }
    row = fresh;
  }
  throw new ApiError('STATE_CONFLICT');
}

async function requireActive(ctx: OtpContext, userId: string, event: AuthEvent, challengeId?: string): Promise<CredentialRow> {
  const { active } = await findUserCredentials(ctx.db, ctx.projectId, userId);
  if (!active) return failure(ctx, userId, event, 'CREDENTIAL_NOT_FOUND', challengeId);
  await assertNotLocked(ctx, active, event, challengeId);
  return active;
}

interface NewEnrollment {
  id: string;
  secret: Uint8Array;
  encrypted: { ciphertext: string; iv: string; keyVersion: number };
  otpauthUri: string;
  expiresAt: number;
}

async function prepareEnrollment(ctx: OtpContext, userId: string, accountName: string): Promise<NewEnrollment> {
  const id = randomId('enr');
  const secret = generateSecret();
  const encrypted = await encryptSecret(ctx.env, secret, { projectId: ctx.projectId, userId, credentialId: id });
  return {
    id, secret, encrypted,
    otpauthUri: buildOtpauthUri({ issuer: ctx.issuer, accountName, secret }),
    expiresAt: ctx.now + SECURITY_CONFIG.enrollmentTtlSeconds,
  };
}

const INSERT_PENDING_COLUMNS = `(id, project_id, user_id, encrypted_secret, encryption_iv, key_version, status,
  created_at, updated_at, pending_expires_at)`;

function enrollmentResponse(e: NewEnrollment) {
  return {
    enrollment_id: e.id,
    secret: base32Encode(e.secret),
    otpauth_uri: e.otpauthUri,
    expires_in: SECURITY_CONFIG.enrollmentTtlSeconds,
    expires_at: e.expiresAt,
    status: 'PENDING' as const,
  };
}

function recoveryCodeStmts(ctx: OtpContext, guardId: string, credentialId: string, codes: string[]): Promise<D1PreparedStatement[]> {
  return Promise.all(
    codes.map(async (code) =>
      ctx.db
        .prepare(`INSERT INTO recovery_codes (id, credential_id, code_hash, created_at) SELECT ?3, ?4, ?5, ?6 WHERE ${GUARD_EXISTS}`)
        .bind(guardId, ctx.requestId, randomId('rc'), credentialId, await hashRecoveryCode(ctx.env, credentialId, code), ctx.now),
    ),
  );
}

// ---------------------------------------------------------------------------
// flows
// ---------------------------------------------------------------------------

export async function setup(ctx: OtpContext, userId: string, accountName: string) {
  const { active } = await findUserCredentials(ctx.db, ctx.projectId, userId);
  if (active) return failure(ctx, userId, 'SETUP', 'ALREADY_ACTIVE');

  const e = await prepareEnrollment(ctx, userId, accountName);
  const noActive = `NOT EXISTS (SELECT 1 FROM totp_credentials WHERE project_id = ?1 AND user_id = ?2 AND status = 'ACTIVE')`;
  const results = await batch(ctx.db, [
    ctx.db.prepare(`DELETE FROM totp_credentials WHERE project_id = ?1 AND user_id = ?2 AND status = 'PENDING' AND ${noActive}`).bind(ctx.projectId, userId),
    ctx.db
      .prepare(
        `INSERT INTO totp_credentials ${INSERT_PENDING_COLUMNS}
         SELECT ?3, ?1, ?2, ?4, ?5, ?6, 'PENDING', ?7, ?7, ?8 WHERE ${noActive}`,
      )
      .bind(ctx.projectId, userId, e.id, e.encrypted.ciphertext, e.encrypted.iv, e.encrypted.keyVersion, ctx.now, e.expiresAt),
    ctx.db
      .prepare(
        `INSERT INTO auth_logs (id, project_id, user_id, event, result, error_code, challenge_id, request_id, created_at)
         SELECT ?1, ?2, ?3, 'SETUP', 'SUCCESS', NULL, NULL, ?4, ?5 WHERE EXISTS (SELECT 1 FROM totp_credentials WHERE id = ?6)`,
      )
      .bind(randomId('log'), ctx.projectId, userId, ctx.requestId, ctx.now, e.id),
  ]);
  if (results[1]?.meta.changes !== 1) return failure(ctx, userId, 'SETUP', 'ALREADY_ACTIVE');
  return enrollmentResponse(e);
}

export async function activate(ctx: OtpContext, userId: string, enrollmentId: string, code: string) {
  const row = await findCredentialById(ctx.db, ctx.projectId, enrollmentId);
  if (!row || row.user_id !== userId) return failure(ctx, userId, 'ACTIVATE', 'ENROLLMENT_NOT_FOUND');
  if (row.status === 'ACTIVE') return failure(ctx, userId, 'ACTIVATE', 'ALREADY_ACTIVE');
  if ((row.pending_expires_at ?? 0) <= ctx.now) return failure(ctx, userId, 'ACTIVATE', 'ENROLLMENT_EXPIRED');
  await assertNotLocked(ctx, row, 'ACTIVATE');

  const proof = await checkTotp(ctx, row, code, 'ACTIVATE');
  const codes = generateRecoveryCodes();
  const codeStmts = await recoveryCodeStmts(ctx, row.id, row.id, codes);

  await executeGuarded(ctx, row, proof, 'ACTIVATE', (r) => [
    // Reset path: drop the previous ACTIVE credential (its recovery codes cascade).
    ctx.db
      .prepare(`DELETE FROM totp_credentials WHERE project_id = ?3 AND user_id = ?4 AND status = 'ACTIVE' AND ${GUARD_EXISTS}`)
      .bind(r.id, ctx.requestId, ctx.projectId, userId),
    ctx.db
      .prepare(`UPDATE totp_credentials SET status = 'ACTIVE', activated_at = ?3, pending_expires_at = NULL WHERE id = ?1 AND last_request_id = ?2`)
      .bind(r.id, ctx.requestId, ctx.now),
    ...codeStmts,
    guardedAuditStmt(ctx.db, r.id, { projectId: ctx.projectId, userId, event: 'ACTIVATE', result: 'SUCCESS', requestId: ctx.requestId, now: ctx.now }),
  ]);
  return { user_id: userId, status: 'ACTIVE' as const, recovery_codes: codes.map(formatRecoveryCode) };
}

export async function status(ctx: OtpContext, userId: string) {
  const { active, pending } = await findUserCredentials(ctx.db, ctx.projectId, userId);
  const livePending = pending && (pending.pending_expires_at ?? 0) > ctx.now ? pending : null;
  const lockRow = active ?? livePending;
  const locked = lockRow ? isLocked(lockRow, ctx.now) : false;
  return {
    user_id: userId,
    status: active ? ('ACTIVE' as const) : livePending ? ('PENDING' as const) : ('NOT_ENROLLED' as const),
    reset_pending: Boolean(active && livePending),
    locked,
    locked_until: locked ? lockRow!.locked_until : null,
    activated_at: active?.activated_at ?? null,
  };
}

export async function verify(ctx: OtpContext, userId: string, challengeId: string, code: string) {
  const active = await requireActive(ctx, userId, 'VERIFY', challengeId);
  const proof = await checkTotp(ctx, active, code, 'VERIFY', challengeId);
  await executeGuarded(ctx, active, proof, 'VERIFY', (r) => [
    guardedAuditStmt(ctx.db, r.id, { projectId: ctx.projectId, userId, event: 'VERIFY', result: 'SUCCESS', challengeId, requestId: ctx.requestId, now: ctx.now }),
  ], challengeId);
  return { verified: true as const, user_id: userId, challenge_id: challengeId, method: 'TOTP' as const };
}

export async function recoveryVerify(ctx: OtpContext, userId: string, challengeId: string, recoveryCode: string) {
  const event: AuthEvent = 'RECOVERY_VERIFY';
  const active = await requireActive(ctx, userId, event, challengeId);
  const proof = await checkFactor(ctx, active, { kind: 'recovery', recoveryCode }, event, challengeId);
  const results = await executeGuarded(ctx, active, proof, event, (r) => [
    guardedAuditStmt(ctx.db, r.id, { projectId: ctx.projectId, userId, event, result: 'SUCCESS', challengeId, requestId: ctx.requestId, now: ctx.now }),
    ctx.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE credential_id = ?1 AND used_at IS NULL').bind(r.id),
  ], challengeId);
  const remaining = (results.at(-1)?.results[0] as { n: number } | undefined)?.n ?? 0;
  return { verified: true as const, user_id: userId, challenge_id: challengeId, method: 'RECOVERY_CODE' as const, remaining_codes: remaining };
}

export async function regenerateRecoveryCodes(ctx: OtpContext, userId: string, code: string) {
  const event: AuthEvent = 'RECOVERY_REGENERATE';
  const active = await requireActive(ctx, userId, event);
  const proof = await checkTotp(ctx, active, code, event);
  const codes = generateRecoveryCodes();
  const codeStmts = await recoveryCodeStmts(ctx, active.id, active.id, codes);
  await executeGuarded(ctx, active, proof, event, (r) => [
    ctx.db.prepare(`DELETE FROM recovery_codes WHERE credential_id = ?1 AND ${GUARD_EXISTS}`).bind(r.id, ctx.requestId),
    ...codeStmts,
    guardedAuditStmt(ctx.db, r.id, { projectId: ctx.projectId, userId, event, result: 'SUCCESS', requestId: ctx.requestId, now: ctx.now }),
  ]);
  return { user_id: userId, recovery_codes: codes.map(formatRecoveryCode) };
}

export async function disable(ctx: OtpContext, userId: string, factor: SecondFactor) {
  const event: AuthEvent = 'DISABLE';
  const active = await requireActive(ctx, userId, event);
  const proof = await checkFactor(ctx, active, factor, event);
  await executeGuarded(ctx, active, proof, event, (r) => [
    // Order matters: everything conditioned on GUARD_EXISTS runs before the guard row is deleted.
    guardedAuditStmt(ctx.db, r.id, { projectId: ctx.projectId, userId, event, result: 'SUCCESS', requestId: ctx.requestId, now: ctx.now }),
    ctx.db
      .prepare(`DELETE FROM totp_credentials WHERE project_id = ?3 AND user_id = ?4 AND status = 'PENDING' AND ${GUARD_EXISTS}`)
      .bind(r.id, ctx.requestId, ctx.projectId, userId),
    ctx.db.prepare('DELETE FROM totp_credentials WHERE id = ?1 AND last_request_id = ?2').bind(r.id, ctx.requestId),
  ]);
  return { user_id: userId, status: 'NOT_ENROLLED' as const };
}

export async function reset(ctx: OtpContext, userId: string, accountName: string, factor: SecondFactor) {
  const event: AuthEvent = 'RESET';
  const active = await requireActive(ctx, userId, event);
  const proof = await checkFactor(ctx, active, factor, event);
  const e = await prepareEnrollment(ctx, userId, accountName);
  await executeGuarded(ctx, active, proof, event, (r) => [
    ctx.db
      .prepare(`DELETE FROM totp_credentials WHERE project_id = ?3 AND user_id = ?4 AND status = 'PENDING' AND ${GUARD_EXISTS}`)
      .bind(r.id, ctx.requestId, ctx.projectId, userId),
    ctx.db
      .prepare(
        `INSERT INTO totp_credentials ${INSERT_PENDING_COLUMNS}
         SELECT ?5, ?3, ?4, ?6, ?7, ?8, 'PENDING', ?9, ?9, ?10 WHERE ${GUARD_EXISTS}`,
      )
      .bind(r.id, ctx.requestId, ctx.projectId, userId, e.id, e.encrypted.ciphertext, e.encrypted.iv, e.encrypted.keyVersion, ctx.now, e.expiresAt),
    guardedAuditStmt(ctx.db, r.id, { projectId: ctx.projectId, userId, event, result: 'SUCCESS', requestId: ctx.requestId, now: ctx.now }),
  ]);
  return enrollmentResponse(e);
}
