import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../app-types';
import { randomId } from '../utils/encoding';

const CLIENT_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** Assigns the request id and the headers every response must carry. */
export const requestContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  const incoming = c.req.header('X-Request-Id');
  const requestId = incoming && CLIENT_REQUEST_ID.test(incoming) ? incoming : randomId('req');
  c.set('requestId', requestId);
  await next();
  c.header('X-Request-Id', requestId);
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
};
