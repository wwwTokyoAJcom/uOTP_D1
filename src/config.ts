export const TOTP_CONFIG = {
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  /** Accepted steps on each side of the current step. */
  window: 1,
  secretLength: 20,
} as const;

export const SECURITY_CONFIG = {
  enrollmentTtlSeconds: 600,
  maxFailedAttempts: 5,
  lockSeconds: 300,
  recoveryCodeCount: 10,
  /** 16 bytes = 128 bits → 26 base32 characters. */
  recoveryCodeBytes: 16,
  /** 32 bytes = 256 bits → 52 base32 characters. */
  apiKeyBytes: 32,
  apiKeyPrefix: 'sk_project_',
  maxBodyBytes: 16 * 1024,
} as const;

export const RETENTION_CONFIG = {
  logRetentionSeconds: 30 * 24 * 60 * 60,
  /** Expired PENDING rows are kept briefly so a late activate gets 410 rather than 404. */
  pendingGraceSeconds: 24 * 60 * 60,
  deleteBatchSize: 1000,
  maxBatchesPerRun: 20,
} as const;

export const ADMIN_CONFIG = {
  maxStatsRangeSeconds: 90 * 24 * 60 * 60,
  defaultStatsRangeSeconds: 7 * 24 * 60 * 60,
  defaultPageSize: 50,
  maxPageSize: 100,
  reencryptBatchSize: 100,
} as const;
