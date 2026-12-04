import { RETENTION_CONFIG } from './config';
import { run } from './repositories/db';
import type { Env } from './types';
import { errorFields, log } from './utils/logger';

/** Deletes in bounded batches so one cron run never issues an unbounded write. */
async function deleteInBatches(db: D1Database, sql: string, cutoff: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < RETENTION_CONFIG.maxBatchesPerRun; i++) {
    const res = await run(db.prepare(sql).bind(cutoff, RETENTION_CONFIG.deleteBatchSize));
    total += res.meta.changes;
    if (res.meta.changes < RETENTION_CONFIG.deleteBatchSize) break;
  }
  return total;
}

export async function runCleanup(env: Env, now: number) {
  // Only PENDING rows are removed; ACTIVE credentials are never touched by cron.
  const pending = await deleteInBatches(
    env.DB,
    `DELETE FROM totp_credentials WHERE id IN (
       SELECT id FROM totp_credentials WHERE status = 'PENDING' AND pending_expires_at < ?1 LIMIT ?2)`,
    now - RETENTION_CONFIG.pendingGraceSeconds,
  );
  const logs = await deleteInBatches(
    env.DB,
    'DELETE FROM auth_logs WHERE id IN (SELECT id FROM auth_logs WHERE created_at < ?1 LIMIT ?2)',
    now - RETENTION_CONFIG.logRetentionSeconds,
  );
  return { pending_deleted: pending, logs_deleted: logs };
}

export async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  const started = Date.now();
  try {
    const result = await runCleanup(env, Math.floor(controller.scheduledTime / 1000));
    log('info', 'cleanup_completed', { cron: controller.cron, duration_ms: Date.now() - started, ...result });
  } catch (error) {
    log('error', 'cleanup_failed', { cron: controller.cron, ...errorFields(error) });
    throw error;
  }
}
