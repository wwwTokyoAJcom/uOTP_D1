import type { Context } from 'hono';
import type { AppEnv } from '../app-types';

const CONSOLE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/**
 * Serves the SPA built into ./public under /admin/. Runs after adminAuth.
 * `/admin/<path>` maps to asset `/<path>`; unknown paths fall back to the SPA index.
 */
export async function serveConsole(c: Context<AppEnv>): Promise<Response> {
  const url = new URL(c.req.url);
  const assetPath = url.pathname.replace(/^\/admin/, '') || '/';
  let res = await c.env.ASSETS.fetch(new Request(new URL(assetPath, url.origin), { method: 'GET' }));
  if (res.status === 404 && !/\.[a-z0-9]+$/i.test(assetPath)) {
    res = await c.env.ASSETS.fetch(new Request(new URL('/', url.origin), { method: 'GET' }));
  }
  const out = new Response(res.body, res);
  out.headers.set('Content-Security-Policy', CONSOLE_CSP);
  out.headers.set('X-Frame-Options', 'DENY');
  out.headers.set('Referrer-Policy', 'no-referrer');
  out.headers.set('X-Content-Type-Options', 'nosniff');
  if (!assetPath.startsWith('/assets/')) out.headers.set('Cache-Control', 'no-store');
  return out;
}
