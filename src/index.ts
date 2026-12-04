import { Hono } from 'hono';
import type { AppEnv } from './app-types';
import { adminAuth } from './middleware/admin-auth';
import { apiKeyAuth } from './middleware/api-key';
import { notFound, onError } from './middleware/error-handler';
import { apiRateLimit } from './middleware/rate-limit';
import { requestContext } from './middleware/request-context';
import { serveConsole } from './routes/console';
import { demoRoutes } from './routes/demo';
import { adminRoutes } from './routes/projects';
import { recoveryRoutes } from './routes/recovery';
import { totpRoutes } from './routes/totp';
import { scheduled } from './scheduled';
import type { Env } from './types';

export const app = new Hono<AppEnv>();

app.use('*', requestContext);
app.onError(onError);
app.notFound(notFound);

app.get('/v1/health', (c) => c.json({ success: true, data: { status: 'ok' } }));

app.use('/v1/totp/*', apiKeyAuth, apiRateLimit);
app.use('/v1/recovery/*', apiKeyAuth, apiRateLimit);
app.route('/v1/totp', totpRoutes);
app.route('/v1/recovery', recoveryRoutes);

app.route('/', demoRoutes);

app.use('/admin/*', adminAuth);
app.use('/admin', adminAuth);
app.route('/admin/api', adminRoutes);
app.all('/admin/api/*', notFound);
app.get('/admin', (c) => c.redirect('/admin/', 302));
app.get('/admin/*', serveConsole);

export default {
  fetch: app.fetch,
  scheduled,
} satisfies ExportedHandler<Env>;
