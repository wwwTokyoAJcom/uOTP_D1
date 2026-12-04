import { Hono } from 'hono';
import type { AppEnv } from '../app-types';
import { readJsonBody } from '../middleware/json-body';
import * as otp from '../services/otp.service';
import { nowSeconds } from '../utils/clock';
import { secondFactor, v } from '../utils/validation';
import type { Context } from 'hono';

export function otpContext(c: Context<AppEnv>): otp.OtpContext {
  const project = c.get('project');
  return { env: c.env, db: c.env.DB, projectId: project.id, issuer: project.issuer, requestId: c.get('requestId'), now: nowSeconds() };
}

export const totpRoutes = new Hono<AppEnv>()
  .post('/setup', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.setup(otpContext(c), v.userId(body), v.otpLabel(body, 'account_name', 128));
    return c.json({ success: true, data });
  })
  .post('/activate', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.activate(otpContext(c), v.userId(body), v.enrollmentId(body), v.code(body));
    return c.json({ success: true, data });
  })
  .post('/status', async (c) => {
    const body = await readJsonBody(c);
    return c.json({ success: true, data: await otp.status(otpContext(c), v.userId(body)) });
  })
  .post('/verify', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.verify(otpContext(c), v.userId(body), v.challengeId(body), v.code(body));
    return c.json({ success: true, data });
  })
  .post('/disable', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.disable(otpContext(c), v.userId(body), secondFactor(body));
    return c.json({ success: true, data });
  })
  .post('/reset', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.reset(otpContext(c), v.userId(body), v.otpLabel(body, 'account_name', 128), secondFactor(body));
    return c.json({ success: true, data });
  });
