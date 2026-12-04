import type { Context } from 'hono';
import { SECURITY_CONFIG } from '../config';
import { ApiError } from '../utils/errors';
import { asObject, type Body } from '../utils/validation';

export async function readJsonBody(c: Context): Promise<Body> {
  const contentType = c.req.header('Content-Type') ?? '';
  if (!/^application\/json\b/i.test(contentType)) throw new ApiError('INVALID_REQUEST', 'Content-Type must be application/json');
  const declared = Number(c.req.header('Content-Length') ?? '0');
  if (declared > SECURITY_CONFIG.maxBodyBytes) throw new ApiError('INVALID_REQUEST', 'Request body too large');
  const text = await c.req.text();
  if (text.length > SECURITY_CONFIG.maxBodyBytes) throw new ApiError('INVALID_REQUEST', 'Request body too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError('INVALID_REQUEST', 'Request body must be valid JSON');
  }
  return asObject(parsed);
}
