import { Hono } from 'hono';
import type { AppEnv } from '../app-types';
import { readJsonBody } from '../middleware/json-body';
import * as otp from '../services/otp.service';
import { v } from '../utils/validation';
import { otpContext } from './totp';

export const recoveryRoutes = new Hono<AppEnv>()
  .post('/verify', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.recoveryVerify(otpContext(c), v.userId(body), v.challengeId(body), v.recoveryCode(body));
    return c.json({ success: true, data });
  })
  .post('/regenerate', async (c) => {
    const body = await readJsonBody(c);
    const data = await otp.regenerateRecoveryCodes(otpContext(c), v.userId(body), v.code(body));
    return c.json({ success: true, data });
  });
