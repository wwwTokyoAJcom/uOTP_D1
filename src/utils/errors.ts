export const ERROR_STATUS = {
  INVALID_REQUEST: 400,
  INVALID_API_KEY: 401,
  UNAUTHORIZED: 401,
  PROJECT_DISABLED: 403,
  FORBIDDEN: 403,
  CREDENTIAL_NOT_FOUND: 404,
  ENROLLMENT_NOT_FOUND: 404,
  NOT_FOUND: 404,
  ALREADY_ACTIVE: 409,
  STATE_CONFLICT: 409,
  ENROLLMENT_EXPIRED: 410,
  INVALID_OTP: 422,
  INVALID_RECOVERY_CODE: 422,
  ACCOUNT_LOCKED: 429,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  INVALID_REQUEST: 'Invalid request',
  INVALID_API_KEY: 'Invalid API key',
  UNAUTHORIZED: 'Authentication required',
  PROJECT_DISABLED: 'Project is disabled',
  FORBIDDEN: 'Forbidden',
  CREDENTIAL_NOT_FOUND: 'Credential not found',
  ENROLLMENT_NOT_FOUND: 'Enrollment not found',
  NOT_FOUND: 'Not found',
  ALREADY_ACTIVE: 'Credential is already active',
  STATE_CONFLICT: 'State changed concurrently, retry the operation',
  ENROLLMENT_EXPIRED: 'Enrollment expired',
  INVALID_OTP: 'Authentication failed',
  INVALID_RECOVERY_CODE: 'Authentication failed',
  ACCOUNT_LOCKED: 'Too many failed attempts',
  RATE_LIMITED: 'Too many requests',
  INTERNAL_ERROR: 'Internal error',
  SERVICE_UNAVAILABLE: 'Service temporarily unavailable',
};

export class ApiError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = 'ApiError';
    this.status = ERROR_STATUS[code];
  }
}

/** Raised by the DB access layer; mapped to 503 so callers fail closed. */
export class DatabaseError extends Error {
  constructor(cause: unknown) {
    super('Database operation failed', { cause });
    this.name = 'DatabaseError';
  }
}

export function lockedError(lockedUntil: number, now: number): ApiError {
  return new ApiError('ACCOUNT_LOCKED', undefined, { 'Retry-After': String(Math.max(1, lockedUntil - now)) });
}
