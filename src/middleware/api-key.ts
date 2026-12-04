import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../app-types';
import { first } from '../repositories/db';
import { hashApiKey, isWellFormedApiKey } from '../services/apikey.service';
import { nowSeconds } from '../utils/clock';
import { ApiError } from '../utils/errors';

interface KeyLookup {
  key_id: string;
  project_id: string;
  expires_at: number | null;
  revoked_at: number | null;
  project_status: 'ACTIVE' | 'DISABLED';
  issuer: string;
}

/** Resolves the project from the Bearer key. The project id is never taken from the body. */
export const apiKeyAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('Authorization') ?? '';
  const match = /^Bearer (\S+)$/.exec(header);
  const key = match?.[1];
  if (!key || !isWellFormedApiKey(key)) throw new ApiError('INVALID_API_KEY');

  const row = await first<KeyLookup>(
    c.env.DB.prepare(
      `SELECT k.id AS key_id, k.project_id, k.expires_at, k.revoked_at, p.status AS project_status, p.issuer
       FROM project_api_keys k JOIN projects p ON p.id = k.project_id
       WHERE k.key_hash = ?1`,
    ).bind(await hashApiKey(c.env, key)),
  );
  const now = nowSeconds();
  if (!row || row.revoked_at !== null || (row.expires_at !== null && row.expires_at <= now)) {
    throw new ApiError('INVALID_API_KEY');
  }
  if (row.project_status !== 'ACTIVE') throw new ApiError('PROJECT_DISABLED');

  c.set('project', { id: row.project_id, issuer: row.issuer, apiKeyId: row.key_id });
  await next();
};
