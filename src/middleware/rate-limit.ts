import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../app-types';
import { ApiError } from '../utils/errors';
import { errorFields, log } from '../utils/logger';

/**
 * First-line, per-API-key throttle using the Workers Rate Limiting binding. It is coarse and
 * eventually consistent; the per-user D1 failure counter is the authoritative brute-force limit.
 * Must run after apiKeyAuth. A limiter outage does not block traffic (the D1 counter still applies).
 */
export const apiRateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const limiter = c.env.API_RATE_LIMITER;
  if (limiter) {
    let allowed = true;
    try {
      ({ success: allowed } = await limiter.limit({ key: `key:${c.get('project').apiKeyId}` }));
    } catch (error) {
      log('warn', 'rate_limiter_unavailable', { request_id: c.get('requestId'), ...errorFields(error) });
    }
    if (!allowed) throw new ApiError('RATE_LIMITED', undefined, { 'Retry-After': '60' });
  }
  await next();
};
