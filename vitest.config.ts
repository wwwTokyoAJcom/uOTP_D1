import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Deterministic test-only secrets (never used outside tests).
const TEST_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='; // 32 bytes
const TEST_KEY_V2 = 'ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA='; // 32 bytes

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            OTP_MASTER_KEY_V1: TEST_KEY,
            OTP_MASTER_KEY_V2: TEST_KEY_V2,
            API_KEY_HASH_SECRET: 'dGVzdC1hcGkta2V5LWhhc2gtc2VjcmV0LTMyLWJ5dGVz',
            RECOVERY_CODE_HASH_SECRET: 'dGVzdC1yZWNvdmVyeS1oYXNoLXNlY3JldC0zMmJ5dGVz',
            ADMIN_AUTH_DISABLED: 'true',
            DEMO_PROJECT_ID: 'prj_demotest',
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./tests/setup.ts'],
    },
  };
});
