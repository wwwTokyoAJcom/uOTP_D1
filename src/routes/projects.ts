import { Hono } from 'hono';
import type { AppEnv } from '../app-types';
import { ADMIN_CONFIG } from '../config';
import { readJsonBody } from '../middleware/json-body';
import * as admin from '../services/admin.service';
import { nowSeconds } from '../utils/clock';
import { decodeCursor } from '../utils/cursor';
import { ApiError } from '../utils/errors';
import { parseIntParam, v } from '../utils/validation';

const ID = /^[a-z]{3}_[a-z2-7]{26}$/;
const EVENTS = new Set(['SETUP', 'ACTIVATE', 'VERIFY', 'RECOVERY_VERIFY', 'DISABLE', 'RESET', 'RECOVERY_REGENERATE']);

function idParam(value: string): string {
  if (!ID.test(value)) throw new ApiError('NOT_FOUND', 'Not found');
  return value;
}

function limitParam(value: string | undefined): number {
  return parseIntParam(value, 'limit', { min: 1, max: ADMIN_CONFIG.maxPageSize }) ?? ADMIN_CONFIG.defaultPageSize;
}

export const adminRoutes = new Hono<AppEnv>()
  .get('/me', (c) => c.json({ success: true, data: { email: c.get('adminEmail') } }))
  .get('/overview', async (c) => c.json({ success: true, data: await admin.overview(c.env.DB, nowSeconds()) }))
  .get('/projects', async (c) => c.json({ success: true, data: { items: await admin.listProjects(c.env.DB) } }))
  .post('/projects', async (c) => {
    const body = await readJsonBody(c);
    const data = await admin.createProject(c.env.DB, { name: v.label(body, 'name', 64), issuer: v.otpLabel(body, 'issuer', 64) }, nowSeconds());
    return c.json({ success: true, data }, 201);
  })
  .get('/projects/:id', async (c) => c.json({ success: true, data: await admin.getProject(c.env.DB, idParam(c.req.param('id'))) }))
  .patch('/projects/:id', async (c) => {
    const body = await readJsonBody(c);
    const rawStatus = body.status;
    if (rawStatus !== undefined && rawStatus !== 'ACTIVE' && rawStatus !== 'DISABLED') {
      throw new ApiError('INVALID_REQUEST', 'status must be ACTIVE or DISABLED');
    }
    const status: 'ACTIVE' | 'DISABLED' | undefined = rawStatus;
    const patch = { name: v.optionalLabel(body, 'name', 64), issuer: v.optionalOtpLabel(body, 'issuer', 64), status };
    const data = await admin.updateProject(c.env.DB, idParam(c.req.param('id')), patch, nowSeconds());
    return c.json({ success: true, data });
  })
  .get('/projects/:id/keys', async (c) => c.json({ success: true, data: { items: await admin.listKeys(c.env.DB, idParam(c.req.param('id'))) } }))
  .post('/projects/:id/keys', async (c) => {
    const body = await readJsonBody(c);
    const expiresAt = body.expires_at;
    if (expiresAt !== undefined && expiresAt !== null && !(typeof expiresAt === 'number' && Number.isInteger(expiresAt))) {
      throw new ApiError('INVALID_REQUEST', 'expires_at must be an integer epoch second or null');
    }
    const data = await admin.createKey(
      c.env,
      idParam(c.req.param('id')),
      { name: v.label(body, 'name', 64), expiresAt: (expiresAt as number | null | undefined) ?? null },
      nowSeconds(),
    );
    return c.json({ success: true, data }, 201);
  })
  .delete('/projects/:id/keys/:keyId', async (c) => {
    const key = await admin.revokeKey(c.env.DB, idParam(c.req.param('id')), idParam(c.req.param('keyId')), nowSeconds());
    return c.json({ success: true, data: { key } });
  })
  .get('/projects/:id/stats', async (c) => {
    const now = nowSeconds();
    const to = parseIntParam(c.req.query('to'), 'to', { min: 0 }) ?? now;
    const from = parseIntParam(c.req.query('from'), 'from', { min: 0 }) ?? to - ADMIN_CONFIG.defaultStatsRangeSeconds;
    if (from > to) throw new ApiError('INVALID_REQUEST', 'from must not be after to');
    if (to - from > ADMIN_CONFIG.maxStatsRangeSeconds) throw new ApiError('INVALID_REQUEST', 'Range must not exceed 90 days');
    return c.json({ success: true, data: await admin.stats(c.env.DB, idParam(c.req.param('id')), from, to) });
  })
  .get('/projects/:id/logs', async (c) => {
    const event = c.req.query('event') || undefined;
    const result = c.req.query('result') || undefined;
    if (event && !EVENTS.has(event)) throw new ApiError('INVALID_REQUEST', 'event is invalid');
    if (result && result !== 'SUCCESS' && result !== 'FAIL') throw new ApiError('INVALID_REQUEST', 'result is invalid');
    const userId = c.req.query('user_id') || undefined;
    if (userId && userId.length > 128) throw new ApiError('INVALID_REQUEST', 'user_id is too long');
    const data = await admin.listLogs(c.env.DB, idParam(c.req.param('id')), {
      limit: limitParam(c.req.query('limit')),
      cursor: decodeCursor(c.req.query('cursor') || undefined),
      userId, event, result,
      from: parseIntParam(c.req.query('from'), 'from', { min: 0 }),
      to: parseIntParam(c.req.query('to'), 'to', { min: 0 }),
    });
    return c.json({ success: true, data });
  })
  .get('/projects/:id/users', async (c) => {
    const status = c.req.query('status') || undefined;
    if (status && status !== 'ACTIVE' && status !== 'PENDING') throw new ApiError('INVALID_REQUEST', 'status is invalid');
    const prefix = c.req.query('user_id') || undefined;
    if (prefix && prefix.length > 128) throw new ApiError('INVALID_REQUEST', 'user_id is too long');
    const data = await admin.listUsers(c.env.DB, idParam(c.req.param('id')), {
      limit: limitParam(c.req.query('limit')),
      cursor: decodeCursor(c.req.query('cursor') || undefined),
      userIdPrefix: prefix,
      status: status as 'ACTIVE' | 'PENDING' | undefined,
    });
    return c.json({ success: true, data });
  })
  .post('/maintenance/reencrypt', async (c) => {
    const limit = parseIntParam(c.req.query('limit'), 'limit', { min: 1, max: ADMIN_CONFIG.reencryptBatchSize }) ?? ADMIN_CONFIG.reencryptBatchSize;
    return c.json({ success: true, data: await admin.reencryptBatch(c.env, limit, nowSeconds()) });
  });
