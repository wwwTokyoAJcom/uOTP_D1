import type { Context } from 'hono';
import type { AppEnv } from '../app-types';
import { ApiError, DatabaseError, type ErrorCode, ERROR_STATUS } from '../utils/errors';
import { errorFields, log } from '../utils/logger';

export function errorResponse(c: Context<AppEnv>, code: ErrorCode, message: string, headers: Record<string, string> = {}) {
  const requestId = c.get('requestId');
  return new Response(JSON.stringify({ success: false, error: { code, message } }), {
    status: ERROR_STATUS[code],
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(requestId ? { 'X-Request-Id': requestId } : {}),
      ...headers,
    },
  });
}

export function onError(err: Error, c: Context<AppEnv>): Response {
  const base = { request_id: c.get('requestId'), method: c.req.method, path: c.req.path };
  if (err instanceof ApiError) {
    if (err.status >= 500) log('error', 'api_error', { ...base, error_code: err.code });
    return errorResponse(c, err.code, err.message, err.headers);
  }
  if (err instanceof DatabaseError) {
    log('error', 'database_error', { ...base, ...errorFields(err) });
    return errorResponse(c, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
  }
  log('error', 'unhandled_error', { ...base, ...errorFields(err) });
  return errorResponse(c, 'INTERNAL_ERROR', 'Internal error');
}

export function notFound(c: Context<AppEnv>): Response {
  return errorResponse(c, 'NOT_FOUND', 'Not found');
}
