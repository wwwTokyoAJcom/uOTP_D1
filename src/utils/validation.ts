import { ApiError } from './errors';

const USER_ID = /^[A-Za-z0-9._:@-]{1,128}$/;
const CHALLENGE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ENROLLMENT_ID = /^enr_[a-z2-7]{26}$/;
const OTP_CODE = /^\d{6}$/;
const RECOVERY_CODE = /^[A-Z2-7]{26}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export type Body = Record<string, unknown>;

export function asObject(value: unknown): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError('INVALID_REQUEST', 'Request body must be a JSON object');
  }
  return value as Body;
}

function str(body: Body, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') throw new ApiError('INVALID_REQUEST', `${field} must be a string`);
  return value;
}

function match(body: Body, field: string, pattern: RegExp): string {
  const value = str(body, field);
  if (!pattern.test(value)) throw new ApiError('INVALID_REQUEST', `${field} has an invalid format`);
  return value;
}

export const v = {
  userId: (b: Body) => match(b, 'user_id', USER_ID),
  challengeId: (b: Body) => match(b, 'challenge_id', CHALLENGE_ID),
  enrollmentId: (b: Body) => match(b, 'enrollment_id', ENROLLMENT_ID),
  code: (b: Body) => match(b, 'code', OTP_CODE),
  /** Normalises case, hyphens and whitespace before validation. */
  recoveryCode: (b: Body) => {
    const normalised = str(b, 'recovery_code').toUpperCase().replace(/[\s-]/g, '');
    if (!RECOVERY_CODE.test(normalised)) throw new ApiError('INVALID_REQUEST', 'recovery_code has an invalid format');
    return normalised;
  },
  label: (b: Body, field: string, max: number) => {
    const value = str(b, field).trim();
    if (value.length < 1 || value.length > max || CONTROL_CHARS.test(value)) {
      throw new ApiError('INVALID_REQUEST', `${field} must be 1-${max} printable characters`);
    }
    return value;
  },
  optionalLabel: (b: Body, field: string, max: number) => (b[field] === undefined ? undefined : v.label(b, field, max)),
  /** Key URI format: neither issuer nor account name may contain a colon. */
  otpLabel: (b: Body, field: string, max: number) => {
    const value = v.label(b, field, max);
    if (value.includes(':')) throw new ApiError('INVALID_REQUEST', `${field} must not contain ':'`);
    return value;
  },
  optionalOtpLabel: (b: Body, field: string, max: number) => (b[field] === undefined ? undefined : v.otpLabel(b, field, max)),
};

/** Exactly one of `code` or `recovery_code`. */
export type SecondFactor = { kind: 'totp'; code: string } | { kind: 'recovery'; recoveryCode: string };

export function secondFactor(body: Body): SecondFactor {
  const hasCode = body.code !== undefined;
  const hasRecovery = body.recovery_code !== undefined;
  if (hasCode === hasRecovery) throw new ApiError('INVALID_REQUEST', 'Provide exactly one of code or recovery_code');
  return hasCode ? { kind: 'totp', code: v.code(body) } : { kind: 'recovery', recoveryCode: v.recoveryCode(body) };
}

export function parseIntParam(value: string | undefined, field: string, opts: { min?: number; max?: number } = {}): number | undefined {
  if (value === undefined || value === '') return undefined;
  if (!/^-?\d{1,15}$/.test(value)) throw new ApiError('INVALID_REQUEST', `${field} must be an integer`);
  const n = Number(value);
  if ((opts.min !== undefined && n < opts.min) || (opts.max !== undefined && n > opts.max)) {
    throw new ApiError('INVALID_REQUEST', `${field} is out of range`);
  }
  return n;
}
