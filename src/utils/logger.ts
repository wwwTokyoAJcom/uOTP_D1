type Level = 'debug' | 'info' | 'warn' | 'error';

/**
 * Structured JSON logger. Callers must never pass secrets, OTP codes, recovery codes,
 * API keys or otpauth URIs; field names matching those are dropped defensively.
 */
const FORBIDDEN_FIELDS = /secret|code|api_key|apikey|otpauth|authorization|token|password/i;
const ALLOWED_FIELDS = new Set(['error_code', 'status_code']);

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (FORBIDDEN_FIELDS.test(key) && !ALLOWED_FIELDS.has(key)) continue;
    safe[key] = value;
  }
  const line = JSON.stringify({ level, msg, ...safe });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function errorFields(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? error.cause.message : undefined;
    return { error_name: error.name, error_message: error.message, error_cause: cause };
  }
  return { error_message: String(error) };
}
