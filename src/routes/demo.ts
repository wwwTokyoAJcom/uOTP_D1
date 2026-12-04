import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import qrcode from 'qrcode-generator';
import type { AppEnv } from '../app-types';
import { readJsonBody } from '../middleware/json-body';
import { first } from '../repositories/db';
import * as otp from '../services/otp.service';
import { nowSeconds } from '../utils/clock';
import { randomId } from '../utils/encoding';
import { ApiError } from '../utils/errors';
import { errorFields, log } from '../utils/logger';
import { secondFactor, v } from '../utils/validation';
import { DEMO_PAGE_HTML, DEMO_PAGE_JS } from './demo-page';

/**
 * Public self-service demo (/demo/). Enabled only when DEMO_PROJECT_ID is set (staging).
 * The browser never sees an API key: the Worker calls the OTP service directly for one
 * dedicated project. The demo user id comes from an HttpOnly cookie with 128-bit entropy,
 * so a visitor can only act on the user they were assigned.
 */

const COOKIE = 'uotp_demo';
const COOKIE_PATH = '/demo';
const DEMO_USER = /^demo_[a-z2-7]{26}$/;

const DEMO_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

interface DemoProject {
  id: string;
  issuer: string;
  status: 'ACTIVE' | 'DISABLED';
}

async function demoContext(c: Context<AppEnv>): Promise<otp.OtpContext> {
  const projectId = c.env.DEMO_PROJECT_ID;
  if (!projectId) throw new ApiError('NOT_FOUND');
  const project = await first<DemoProject>(c.env.DB.prepare('SELECT id, issuer, status FROM projects WHERE id = ?1').bind(projectId));
  if (!project) throw new ApiError('NOT_FOUND');
  if (project.status !== 'ACTIVE') throw new ApiError('PROJECT_DISABLED');
  return { env: c.env, db: c.env.DB, projectId: project.id, issuer: project.issuer, requestId: c.get('requestId'), now: nowSeconds() };
}

function cookieOptions(c: Context<AppEnv>) {
  const secure = new URL(c.req.url).protocol === 'https:';
  return { path: COOKIE_PATH, httpOnly: true, secure, sameSite: 'Strict' as const, maxAge: 24 * 60 * 60 };
}

/** Existing demo user id, or undefined when the visitor has none yet. */
function currentUser(c: Context<AppEnv>): string | undefined {
  const value = getCookie(c, COOKIE);
  return value && DEMO_USER.test(value) ? value : undefined;
}

function requireUser(c: Context<AppEnv>): string {
  const user = currentUser(c);
  if (!user) throw new ApiError('CREDENTIAL_NOT_FOUND', 'No demo session; start enrollment first');
  return user;
}

function qrDataUrl(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createDataURL(5, 4);
}

/** Per-IP throttle for the public demo; a limiter outage does not block (the D1 counter still applies). */
const demoRateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const limiter = c.env.DEMO_RATE_LIMITER;
  if (limiter) {
    let allowed = true;
    try {
      ({ success: allowed } = await limiter.limit({ key: `ip:${c.req.header('CF-Connecting-IP') ?? 'unknown'}` }));
    } catch (error) {
      log('warn', 'demo_rate_limiter_unavailable', { request_id: c.get('requestId'), ...errorFields(error) });
    }
    if (!allowed) throw new ApiError('RATE_LIMITED', undefined, { 'Retry-After': '60' });
  }
  await next();
};

/** Rejects cross-site writes even if a browser ignores SameSite. */
const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) throw new ApiError('FORBIDDEN');
  await next();
};

const demoEnabled: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.env.DEMO_PROJECT_ID) throw new ApiError('NOT_FOUND');
  await next();
};

function page(c: Context<AppEnv>, body: string, contentType: string): Response {
  return c.body(body, 200, {
    'Content-Type': contentType,
    'Content-Security-Policy': DEMO_CSP,
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
}

const api = new Hono<AppEnv>()
  .use('*', sameOrigin, demoRateLimit)
  .post('/status', async (c) => {
    const user = currentUser(c);
    if (!user) return c.json({ success: true, data: { user_id: null, status: 'NOT_ENROLLED', locked: false, locked_until: null } });
    return c.json({ success: true, data: await otp.status(await demoContext(c), user) });
  })
  .post('/setup', async (c) => {
    const ctx = await demoContext(c);
    let user = currentUser(c);
    if (!user) {
      user = randomId('demo');
      setCookie(c, COOKIE, user, cookieOptions(c));
    }
    const data = await otp.setup(ctx, user, `demo-${user.slice(5, 11)}`);
    return c.json({ success: true, data: { ...data, qr_data_url: qrDataUrl(data.otpauth_uri) } });
  })
  .post('/activate', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.activate(await demoContext(c), requireUser(c), v.enrollmentId(body), v.code(body));
    return c.json({ success: true, data });
  })
  .post('/verify', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.verify(await demoContext(c), requireUser(c), randomId('chl'), v.code(body));
    return c.json({ success: true, data });
  })
  .post('/recovery', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.recoveryVerify(await demoContext(c), requireUser(c), randomId('chl'), v.recoveryCode(body));
    return c.json({ success: true, data });
  })
  .post('/disable', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.disable(await demoContext(c), requireUser(c), secondFactor(body));
    return c.json({ success: true, data });
  })
  .post('/restart', (c) => {
    // Forgets the session only; the old demo user's data stays and is unreachable.
    deleteCookie(c, COOKIE, { path: COOKIE_PATH, secure: cookieOptions(c).secure });
    return c.json({ success: true, data: { user_id: null, status: 'NOT_ENROLLED' } });
  });

/** Mounted at the app root: Hono joins '/demo' + '/' to '/demo', so full paths are spelled out. */
export const demoRoutes = new Hono<AppEnv>()
  .use('/demo', demoEnabled)
  .use('/demo/*', demoEnabled)
  .get('/demo', (c) => c.redirect('/demo/', 302))
  .get('/demo/', (c) => page(c, DEMO_PAGE_HTML, 'text/html; charset=utf-8'))
  .get('/demo/app.js', (c) => page(c, DEMO_PAGE_JS, 'text/javascript; charset=utf-8'))
  .route('/demo/api', api);
