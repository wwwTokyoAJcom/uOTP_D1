// uOTP load test (k6) — STAGING ONLY.
//
//   k6 run -e BASE_URL=https://otp-staging.example.com -e API_KEY=sk_project_... loadtest/k6-verify.js
//
// Env vars
//   BASE_URL     required. Refused if the host contains "prod" (override: ALLOW_PROD=i-know, do not).
//   API_KEY      required. Project API key of a dedicated load-test project.
//   USERS        number of synthetic user ids loadtest-0..loadtest-(USERS-1). Default 1000.
//   STAGE_DURATION  duration of each RPS stage. Default 2m.
//   STATUS_RATIO share of throughput requests going to /v1/totp/status (rest -> /v1/health). Default 0.9.
//   VERIFY       "1" to enable the opt-in verify scenario (wrong codes, loadtest-* users only).
//   VERIFY_RPS   arrival rate of the verify scenario. Default 10.
//
// Scenarios
//   throughput_10 / _50 / _100 : constant-arrival-rate stages run back to back (10 -> 50 -> 100 RPS)
//                                mixing /v1/totp/status and /v1/health. Read-only.
//   verify_wrong (opt-in)      : /v1/totp/verify with a fixed wrong code against loadtest-<n> users.
//                                Enrolled loadtest users WILL be locked after 5 attempts — expected.
//                                Non-enrolled users answer 404 CREDENTIAL_NOT_FOUND. Neither is an error here.
//
// setup() only reads (health + one status call); it never creates, modifies or deletes data.

import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/+$/, '');
const API_KEY = __ENV.API_KEY || '';
const USERS = parseInt(__ENV.USERS || '1000', 10);
const STAGE_DURATION = __ENV.STAGE_DURATION || '2m';
const STATUS_RATIO = parseFloat(__ENV.STATUS_RATIO || '0.9');
const VERIFY_ENABLED = __ENV.VERIFY === '1';
const VERIFY_RPS = parseInt(__ENV.VERIFY_RPS || '10', 10);

// --- init-time guards (throwing here aborts the run before any request) ---
if (!BASE_URL || !API_KEY) throw new Error('BASE_URL and API_KEY are required');
const hostMatch = BASE_URL.match(/^https?:\/\/([^/]+)/i);
if (!hostMatch) throw new Error('BASE_URL must be an http(s) URL');
if (hostMatch[1].toLowerCase().includes('prod') && __ENV.ALLOW_PROD !== 'i-know') {
  throw new Error(`refusing to load-test "${hostMatch[1]}" (host contains "prod"); staging only`);
}
if (!Number.isInteger(USERS) || USERS < 1 || USERS > 1000000) throw new Error('USERS must be an integer in [1, 1000000]');
if (!(STATUS_RATIO >= 0 && STATUS_RATIO <= 1)) throw new Error('STATUS_RATIO must be in [0, 1]');

// A wrong code that is a syntactically valid 6-digit string. The chance that it is the
// real current code of an enrolled loadtest user is ~3e-6 per request (window ±1) and
// only loadtest-* ids are ever used, so real users can never be locked by this script.
const WRONG_CODE = '000000';
const LOADTEST_USER_RE = /^loadtest-\d+$/;

const unexpectedStatus = new Rate('unexpected_status');
const verifySuccess = new Counter('verify_success'); // must stay 0: wrong codes must never verify
const rateLimited = new Counter('rate_limited');
const serviceUnavailable = new Counter('service_unavailable');

function stage(rate, index) {
  // Stages run sequentially: each starts after the previous one plus a short drain gap.
  const startSeconds = (parseDurationSeconds(STAGE_DURATION) + 10) * index;
  return {
    executor: 'constant-arrival-rate',
    exec: 'throughput',
    rate,
    timeUnit: '1s',
    duration: STAGE_DURATION,
    startTime: `${startSeconds}s`,
    preAllocatedVUs: Math.max(10, rate),
    maxVUs: rate * 4,
    tags: { stage: `${rate}rps` },
  };
}

function parseDurationSeconds(d) {
  const m = String(d).match(/^(\d+)(s|m|h)$/);
  if (!m) throw new Error('STAGE_DURATION must look like 90s, 2m or 1h');
  const n = parseInt(m[1], 10);
  return m[2] === 'h' ? n * 3600 : m[2] === 'm' ? n * 60 : n;
}

const scenarios = {
  throughput_10: stage(10, 0),
  throughput_50: stage(50, 1),
  throughput_100: stage(100, 2),
};

if (VERIFY_ENABLED) {
  scenarios.verify_wrong = {
    executor: 'constant-arrival-rate',
    exec: 'verifyWrong',
    rate: VERIFY_RPS,
    timeUnit: '1s',
    duration: STAGE_DURATION,
    preAllocatedVUs: Math.max(5, VERIFY_RPS),
    maxVUs: VERIFY_RPS * 4,
  };
}

export const options = {
  scenarios,
  thresholds: {
    // Latency targets are initial guesses for staging; adjust after the first baseline run.
    'http_req_duration{endpoint:status}': ['p(95)<300', 'p(99)<800'],
    'http_req_duration{endpoint:health}': ['p(95)<150', 'p(99)<400'],
    'http_req_failed{endpoint:status}': ['rate<0.01'],
    'http_req_failed{endpoint:health}': ['rate<0.01'],
    unexpected_status: ['rate<0.01'],
    verify_success: ['count==0'],
    ...(VERIFY_ENABLED
      ? {
          'http_req_duration{endpoint:verify}': ['p(95)<500', 'p(99)<1200'],
          'http_req_failed{endpoint:verify}': ['rate<0.01'],
        }
      : {}),
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const authHeaders = {
  Authorization: `Bearer ${API_KEY}`,
  'Content-Type': 'application/json',
};

function userId() {
  const id = `loadtest-${Math.floor(Math.random() * USERS)}`;
  if (!LOADTEST_USER_RE.test(id)) fail('internal: non-loadtest user id generated');
  return id;
}

function errorCode(res) {
  try {
    const body = res.json();
    return body && body.error ? body.error.code : null;
  } catch (_) {
    return null;
  }
}

// RATE_LIMITED (WAF / rate-limit binding) is never "expected": it means the test measured the limiter, not the service.
function record(res, expected, endpoint) {
  const limited = res.status === 429 && errorCode(res) === 'RATE_LIMITED';
  const ok = expected.indexOf(res.status) !== -1 && !limited;
  unexpectedStatus.add(!ok, { endpoint });
  if (limited) rateLimited.add(1, { endpoint });
  if (res.status === 503) serviceUnavailable.add(1, { endpoint });
  return ok;
}

export function setup() {
  const h = http.get(`${BASE_URL}/v1/health`, { tags: { endpoint: 'health', phase: 'setup' } });
  if (h.status !== 200) fail(`health check failed: ${h.status}`);
  const s = http.post(`${BASE_URL}/v1/totp/status`, JSON.stringify({ user_id: 'loadtest-0' }), {
    headers: authHeaders,
    tags: { endpoint: 'status', phase: 'setup' },
  });
  if (s.status === 401) fail('API key rejected (401)');
  if (s.status === 403) fail('project disabled (403)');
  if (s.status !== 200) fail(`status probe failed: ${s.status}`);
  return {};
}

export function throughput() {
  if (Math.random() < STATUS_RATIO) {
    const res = http.post(`${BASE_URL}/v1/totp/status`, JSON.stringify({ user_id: userId() }), {
      headers: authHeaders,
      tags: { endpoint: 'status' },
      responseCallback: http.expectedStatuses(200),
    });
    record(res, [200], 'status');
    check(res, {
      'status 200': (r) => r.status === 200,
      'status no-store': (r) => (r.headers['Cache-Control'] || '').indexOf('no-store') !== -1,
    }, { endpoint: 'status' });
  } else {
    const res = http.get(`${BASE_URL}/v1/health`, {
      tags: { endpoint: 'health' },
      responseCallback: http.expectedStatuses(200),
    });
    record(res, [200], 'health');
    check(res, { 'health 200': (r) => r.status === 200 }, { endpoint: 'health' });
  }
}

export function verifyWrong() {
  const uid = userId();
  const res = http.post(
    `${BASE_URL}/v1/totp/verify`,
    JSON.stringify({ user_id: uid, challenge_id: `lt-${__VU}-${__ITER}`, code: WRONG_CODE }),
    {
      headers: authHeaders,
      tags: { endpoint: 'verify' },
      // 404 = loadtest user not enrolled, 422 = wrong code, 429 = ACCOUNT_LOCKED (expected for loadtest users).
      responseCallback: http.expectedStatuses(404, 422, 429),
    },
  );
  if (res.status === 200) verifySuccess.add(1);
  const ok = record(res, [404, 422, 429], 'verify');
  check(res, { 'verify rejected as expected': () => ok }, { endpoint: 'verify' });
}
