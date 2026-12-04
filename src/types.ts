export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  API_RATE_LIMITER?: RateLimit;
  /** Per-IP limiter for the public demo. */
  DEMO_RATE_LIMITER?: RateLimit;
  /** Project used by the public demo at /demo/. Empty or unset disables the demo (404). */
  DEMO_PROJECT_ID?: string;
  OTP_CURRENT_KEY_VERSION: string;
  /** OTP_MASTER_KEY_V1, OTP_MASTER_KEY_V2, ... base64-encoded 32-byte AES keys. */
  [key: `OTP_MASTER_KEY_V${number}`]: string | undefined;
  API_KEY_HASH_SECRET: string;
  RECOVERY_CODE_HASH_SECRET: string;
  ADMIN_AUTH_DISABLED?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Test-only binding. */
  TEST_MIGRATIONS?: { name: string; queries: string[] }[];
}

type OtpEnv = Env;

declare global {
  namespace Cloudflare {
    interface Env extends OtpEnv {}
  }
}
