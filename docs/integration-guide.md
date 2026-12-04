# uOTP 고객 백엔드 연동 가이드

대상: uOTP(TOTP 2FA API)를 자사 로그인에 붙이는 **고객 백엔드 팀**.
기준 문서: [`api-contract.md`](./api-contract.md) (엔드포인트·필드·오류 코드의 원본), [`openapi.yaml`](./openapi.yaml).
이 가이드는 계약을 바꾸지 않는다. 둘이 다르면 계약이 맞다.

## 0. 먼저 알아야 할 책임 경계

| uOTP가 하는 일 | 고객 백엔드가 해야 하는 일 |
|---|---|
| TOTP Secret 생성·암호화 저장, 코드 검증, 재사용 방지 | 비밀번호 인증, 세션·토큰 발급 |
| 실패 5회 → 300초 잠금 (`429 ACCOUNT_LOCKED`) | **MFA Challenge 발급·저장·만료·일회성 소비** |
| 복구 코드 10개 발급·일회성 소비 | **사용자별 MFA 활성화 여부(자체 플래그) 보관** |
| 감사 로그 | 해제·재등록·복구 코드 재발급 전 비밀번호 재인증 |
| | QR 렌더링, 복구 코드 1회 표시 |

uOTP는 `challenge_id`를 상관관계 식별자로 되돌려줄 뿐 Challenge를 발급하거나 검증하지 않는다. Challenge 처리가 빠지면 MFA 우회가 가능해진다.

## 1. API Key 보관

- `sk_project_...` Key는 **서버에만** 둔다. 브라우저 번들, 모바일 앱, 클라이언트로 내려가는 설정 파일에 넣지 않는다. 사용자 기기는 고객 백엔드만 호출하고, uOTP는 고객 백엔드가 호출한다.
- 환경변수나 시크릿 매니저로 주입한다. 저장소·이미지·로그에 남기지 않는다.
- 교체 절차: Console에서 새 Key 발급 → 배포에 반영 → 트래픽이 새 Key로 넘어간 것을 확인 → 기존 Key 폐기(`DELETE .../keys/:keyId`). 폐기된 Key는 즉시 `401 INVALID_API_KEY`가 된다.
- 프로젝트가 비활성화되면 모든 호출이 `403 PROJECT_DISABLED`다. 이것도 "MFA 없음"이 아니라 장애로 처리한다(§6).

## 2. 고객 측 데이터 (권장 스키마)

uOTP 상태와 별개로, 고객 DB에 최소한 아래 두 가지를 둔다. 아래 SQL은 PostgreSQL 기준 예시다.

```sql
-- 사용자별 MFA 플래그: 로그인 시 MFA를 요구할지의 1차 근거
ALTER TABLE users ADD COLUMN mfa_enabled boolean NOT NULL DEFAULT false;

-- 로그인 MFA Challenge: 5분 유효, 소유자 고정, 성공 시 1회 소비
CREATE TABLE mfa_challenges (
  id            text PRIMARY KEY,            -- 128bit 이상 난수 (예: 'mfa_' + base64url)
  user_id       text NOT NULL,
  session_bind  text NOT NULL,               -- 비밀번호 단계에서 발급한 pre-auth 쿠키의 해시
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,        -- created_at + 5분
  consumed_at   timestamptz
);
CREATE INDEX mfa_challenges_expiry ON mfa_challenges (expires_at);
```

- `session_bind`는 Challenge를 비밀번호 인증을 통과한 바로 그 브라우저/기기에 묶기 위한 값이다. Challenge ID만 알아도 다른 곳에서 OTP 단계를 진행할 수 없게 한다.
- 만료·소비된 행은 배치로 정리한다.

## 3. 등록(Enrollment) 흐름

1. 로그인된 사용자가 2FA 설정을 시작한다. 민감 작업이므로 **비밀번호 재인증** 후 진행한다.
2. `POST /v1/totp/setup` → `enrollment_id`, `secret`, `otpauth_uri`, `expires_at`(10분).
   - 이미 ACTIVE면 `409 ALREADY_ACTIVE`다. 이 경우는 재등록(§5.2) 흐름으로 안내한다.
   - 다시 호출하면 기존 PENDING이 새 것으로 바뀐다. 이전 QR은 무효가 된다.
3. `otpauth_uri`로 **QR을 직접 렌더링**한다. 외부 QR 생성 서비스(URL에 URI를 실어 보내는 방식)는 Secret 유출이므로 금지다. 서버에서 PNG/SVG로 만들거나, 응답을 받은 화면에서 로컬 라이브러리로 그린다. 같은 기기에서 쓰는 사용자를 위해 `secret`(수동 입력 키)도 함께 보여준다.
   - 예: [`qrcode`](https://www.npmjs.com/package/qrcode) (MIT). 새 의존성이므로 각 팀 정책에 따라 검토한다.
4. `enrollment_id`는 서버 세션에 둔다. `secret`/`otpauth_uri`는 **저장하지 않는다**(응답 직후 화면으로만 전달).
5. 사용자가 앱에 표시된 6자리를 입력하면 `POST /v1/totp/activate`.
   - `404 ENROLLMENT_NOT_FOUND`/`410 ENROLLMENT_EXPIRED`: 등록을 처음부터 다시 시작한다.
   - `422 INVALID_OTP`: 다시 입력받는다(실패 횟수가 누적된다).
6. 성공 시 `recovery_codes` 10개를 **한 번만** 보여주고 저장을 안내한다. 고객 DB에 평문으로 저장하지 않는다.
7. 같은 요청 처리 안에서 고객 DB의 `users.mfa_enabled = true`로 바꾼다.
   - 이 쓰기가 실패하면 uOTP는 ACTIVE인데 고객 플래그는 false인 상태가 된다. 오류를 반환하고 재시도·알람을 건다. 로그인 쪽에서는 §4의 status 확인이 이 불일치를 잡는다(업그레이드 방향으로만 보정).

## 4. 로그인 흐름

```
[ID/PW 확인] → MFA 필요 판단 → Challenge 발급(5분) → [OTP 입력] → Challenge 확인 → uOTP verify → Challenge 원자적 소비 → 세션 발급
```

MFA 필요 판단 규칙:

| 고객 `mfa_enabled` | uOTP `status` 호출 결과 | 판단 |
|---|---|---|
| true | 호출 안 해도 됨 (해도 결과와 무관) | **MFA 필수** |
| false | `ACTIVE` | **MFA 필수** + 고객 플래그를 true로 보정 |
| false | `NOT_ENROLLED` / `PENDING` | MFA 없이 진행 |
| false | 5xx·네트워크 오류·타임아웃·401·403·429 | **로그인 실패 처리(fail-closed)**. 미등록으로 해석하지 않는다 |

- 고객 플래그가 true인데 verify가 `404 CREDENTIAL_NOT_FOUND`를 반환하면 **MFA 없이 통과시키지 않는다**. 데이터 불일치(예: 해제 후 플래그 갱신 실패)이므로 로그인을 막고 계정 복구·지원 절차로 보낸다.
- 정식 세션·토큰은 OTP 성공 **및** Challenge 소비 성공 이후에만 발급한다. 비밀번호 단계에서는 Challenge와 `session_bind`용 pre-auth 쿠키만 준다.
- Challenge 재발급으로 잠금을 우회할 수 없다. 실패 카운터는 uOTP가 사용자 단위로 관리한다.
- OTP가 틀린 경우 Challenge는 소비하지 않는다(만료 전까지 재입력 가능). 성공했을 때만 소비한다.

## 5. 복구·해제·재등록

### 5.1 복구 코드 로그인

기기를 잃은 사용자는 로그인 2단계에서 복구 코드를 입력한다. TOTP 대신 `POST /v1/recovery/verify`(`user_id`, `challenge_id`, `recovery_code`)를 호출하고, Challenge 처리는 TOTP와 동일하다(§9 코드의 `verifyRecoveryAndLogin`).

- 입력은 대소문자·하이픈·공백을 무시하므로 사용자가 입력한 그대로 보내도 된다.
- 각 코드는 1회용이다. `remaining_codes`가 적으면(예: 3개 이하) 재발급을 안내한다.
- 복구 코드로 로그인한 사용자에게는 재등록(§5.2)을 권한다.

### 5.2 해제·재등록·복구 코드 재발급 전제조건

세 작업 모두 **비밀번호 재인증 + (현재 OTP 또는 복구 코드)** 를 요구한다. uOTP는 OTP/복구 코드만 검증하므로 비밀번호 재인증은 고객 백엔드가 반드시 먼저 수행한다. 관리 API로 사용자의 MFA를 우회·해제하는 기능은 없다.

| 작업 | 엔드포인트 | uOTP 쪽 결과 | 고객 플래그 |
|---|---|---|---|
| 해제 | `POST /v1/totp/disable` (`code` 또는 `recovery_code`) | Credential·복구 코드 삭제 → `NOT_ENROLLED` | uOTP 성공 **후** false로 변경 |
| 재등록 | `POST /v1/totp/reset` (`account_name` + `code` 또는 `recovery_code`) | 새 PENDING 생성. **기존 ACTIVE는 새 등록이 activate될 때까지 유지** | 계속 true |
| 복구 코드 재발급 | `POST /v1/recovery/regenerate` (`code`) | 기존 코드 전부 폐기, 새 10개 1회 반환 | 변화 없음 |

- 해제 순서: uOTP 해제 → 고객 플래그 false. 반대로 하면 그 사이에 MFA 없이 로그인되는 창이 생긴다. 플래그 갱신이 실패하면 사용자는 로그인할 수 없게 되므로(§4의 404 규칙) 재시도·알람을 건다.
- 재등록은 §3과 같은 화면을 쓰고, 마지막에 `POST /v1/totp/activate`에 새 `enrollment_id`를 보낸다. 사용자가 중간에 포기해도 기존 Authenticator는 계속 동작한다. `status`의 `reset_pending: true`로 진행 중인 재등록을 표시할 수 있다.
- `code`와 `recovery_code`는 둘 중 하나만 보낸다.

## 6. 장애 처리 (fail-closed)

- **503·500·네트워크 오류·타임아웃은 "OTP 미등록"이 아니다.** 어떤 경우에도 MFA 생략 사유가 되지 않는다. 사용자에게는 "일시적 오류, 잠시 후 재시도"를 보여주고 로그인은 실패시킨다.
- 401(`INVALID_API_KEY`)·403(`PROJECT_DISABLED`)은 고객 설정 문제다. 마찬가지로 로그인 실패 + 운영 알람.
- 고객 자체 `mfa_enabled` 플래그를 반드시 유지한다. uOTP 상태만 믿으면 장애·데이터 불일치 시 우회 경로가 생긴다.
- verify 응답이 유실(타임아웃)되면 서버에서 해당 코드는 이미 소비됐을 수 있다. **자동 재시도하지 않는다.** 사용자에게 다음 코드(30초 후)로 다시 입력받는다.

### 6.1 `429` 처리

| code | 의미 | 처리 |
|---|---|---|
| `ACCOUNT_LOCKED` | 사용자 단위 5회 실패 → 300초 잠금. 잠금 중에는 코드를 검증하지 않는다 | `Retry-After`(초)를 읽어 "N초 후 다시 시도" 안내. Challenge 재발급으로 우회 불가 |
| `RATE_LIMITED` | 프로젝트/IP 단위 요청 제한 | 고객 측 요청 폭주 점검. 로그인은 실패 처리 |

### 6.2 타임아웃과 재시도

| 호출 | 권장 타임아웃 | 자동 재시도 |
|---|---|---|
| `status`, `health` | 3초 | 읽기 전용이므로 지터를 두고 1회까지 허용 |
| `verify`, `recovery/verify`, `activate` | 5초 | **금지** (코드 소비·실패 카운트가 걸린 호출) |
| `setup`, `reset`, `disable`, `regenerate` | 5초 | **금지** (setup/reset 재호출 시 새 Secret이 발급되어 이미 보여준 QR이 무효가 된다) |

## 7. 로그·관측성

- 절대 로그에 남기지 않는 값: API Key, `secret`, `otpauth_uri`, QR 이미지, 사용자가 입력한 OTP, 복구 코드(입력값·발급값 모두), 요청/응답 본문 전체. HTTP 클라이언트의 디버그 로깅·APM 본문 수집·에러 트래커의 request body 캡처를 이 호출에 대해 꺼둔다.
- 남겨도 되는 값: `user_id`, `challenge_id`, 엔드포인트, HTTP 상태, `error.code`, 응답의 `X-Request-Id`, 소요 시간.
- 고객 요청 ID를 `X-Request-Id`(1~64자 `[A-Za-z0-9._-]`)로 넘기면 uOTP 감사 로그와 교차 추적할 수 있다.

## 8. TypeScript 레퍼런스 클라이언트 (Node 20+, fetch)

의존성 없음. 재시도를 하지 않으며, 응답이 계약과 다르면 `UotpUnavailableError`로 실패시킨다(fail-closed).

```ts
// uotp-client.ts
export type EnrollmentStatus = 'NOT_ENROLLED' | 'PENDING' | 'ACTIVE';

export interface EnrollmentData {
  enrollment_id: string;
  secret: string; // never log / persist
  otpauth_uri: string; // never log / persist; render QR locally
  expires_in: number;
  expires_at: number;
  status: 'PENDING';
}
export interface ActivateData {
  user_id: string;
  status: 'ACTIVE';
  recovery_codes: string[]; // show once, never log
}
export interface StatusData {
  user_id: string;
  status: EnrollmentStatus;
  reset_pending: boolean;
  locked: boolean;
  locked_until: number | null;
  activated_at: number | null;
}
export interface VerifyTotpData {
  verified: true;
  user_id: string;
  challenge_id: string;
  method: 'TOTP';
}
export interface VerifyRecoveryData {
  verified: true;
  user_id: string;
  challenge_id: string;
  method: 'RECOVERY_CODE';
  remaining_codes: number;
}
export interface DisableData {
  user_id: string;
  status: 'NOT_ENROLLED';
}
export interface RegenerateData {
  user_id: string;
  recovery_codes: string[];
}

export type UotpErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_API_KEY'
  | 'PROJECT_DISABLED'
  | 'FORBIDDEN'
  | 'CREDENTIAL_NOT_FOUND'
  | 'ENROLLMENT_NOT_FOUND'
  | 'ALREADY_ACTIVE'
  | 'STATE_CONFLICT'
  | 'ENROLLMENT_EXPIRED'
  | 'INVALID_OTP'
  | 'INVALID_RECOVERY_CODE'
  | 'ACCOUNT_LOCKED'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'SERVICE_UNAVAILABLE';

/** A definite answer from uOTP (4xx). Safe to branch on `code`. */
export class UotpApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: UotpErrorCode,
    readonly requestId: string | null,
    /** Seconds, present for ACCOUNT_LOCKED. */
    readonly retryAfter: number | null,
  ) {
    super(`uOTP ${status} ${code}`);
    this.name = 'UotpApiError';
  }
}

/**
 * No trustworthy answer: network error, timeout, 5xx, auth/config failure or malformed response.
 * Always fail closed — never treat this as "not enrolled".
 */
export class UotpUnavailableError extends Error {
  constructor(
    readonly reason: 'NETWORK' | 'TIMEOUT' | 'SERVER' | 'CONFIG' | 'MALFORMED',
    readonly status: number | null,
    readonly requestId: string | null,
  ) {
    super(`uOTP unavailable (${reason}${status ? ` ${status}` : ''})`);
    this.name = 'UotpUnavailableError';
  }
}

export interface UotpClientOptions {
  baseUrl: string; // e.g. https://otp.example.com
  apiKey: string; // from env / secret manager
  readTimeoutMs?: number; // status/health, default 3000
  writeTimeoutMs?: number; // everything else, default 5000
}

type CodeOrRecovery = { code: string; recovery_code?: never } | { recovery_code: string; code?: never };

export class UotpClient {
  private readonly baseUrl: string;
  private readonly readTimeoutMs: number;
  private readonly writeTimeoutMs: number;

  constructor(private readonly opts: UotpClientOptions) {
    if (!opts.apiKey.startsWith('sk_project_')) throw new Error('uOTP apiKey must be a project key');
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.readTimeoutMs = opts.readTimeoutMs ?? 3000;
    this.writeTimeoutMs = opts.writeTimeoutMs ?? 5000;
  }

  setup(userId: string, accountName: string, requestId?: string): Promise<EnrollmentData> {
    return this.post('/v1/totp/setup', { user_id: userId, account_name: accountName }, this.writeTimeoutMs, requestId);
  }
  activate(userId: string, enrollmentId: string, code: string, requestId?: string): Promise<ActivateData> {
    return this.post('/v1/totp/activate', { user_id: userId, enrollment_id: enrollmentId, code }, this.writeTimeoutMs, requestId);
  }
  status(userId: string, requestId?: string): Promise<StatusData> {
    return this.post('/v1/totp/status', { user_id: userId }, this.readTimeoutMs, requestId);
  }
  verifyTotp(userId: string, challengeId: string, code: string, requestId?: string): Promise<VerifyTotpData> {
    return this.post('/v1/totp/verify', { user_id: userId, challenge_id: challengeId, code }, this.writeTimeoutMs, requestId);
  }
  verifyRecovery(userId: string, challengeId: string, recoveryCode: string, requestId?: string): Promise<VerifyRecoveryData> {
    return this.post(
      '/v1/recovery/verify',
      { user_id: userId, challenge_id: challengeId, recovery_code: recoveryCode },
      this.writeTimeoutMs,
      requestId,
    );
  }
  disable(userId: string, proof: CodeOrRecovery, requestId?: string): Promise<DisableData> {
    return this.post('/v1/totp/disable', { user_id: userId, ...proof }, this.writeTimeoutMs, requestId);
  }
  reset(userId: string, accountName: string, proof: CodeOrRecovery, requestId?: string): Promise<EnrollmentData> {
    return this.post('/v1/totp/reset', { user_id: userId, account_name: accountName, ...proof }, this.writeTimeoutMs, requestId);
  }
  regenerateRecoveryCodes(userId: string, code: string, requestId?: string): Promise<RegenerateData> {
    return this.post('/v1/recovery/regenerate', { user_id: userId, code }, this.writeTimeoutMs, requestId);
  }

  private async post<T>(path: string, body: Record<string, unknown>, timeoutMs: number, requestId?: string): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.opts.apiKey}`,
      'Content-Type': 'application/json',
    };
    if (requestId && /^[A-Za-z0-9._-]{1,64}$/.test(requestId)) headers['X-Request-Id'] = requestId;

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new UotpUnavailableError(timedOut ? 'TIMEOUT' : 'NETWORK', null, null);
    }

    const rid = res.headers.get('x-request-id');
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new UotpUnavailableError(res.status >= 500 ? 'SERVER' : 'MALFORMED', res.status, rid);
    }
    if (!isRecord(json) || typeof json.success !== 'boolean') {
      throw new UotpUnavailableError('MALFORMED', res.status, rid);
    }

    if (res.ok && json.success === true && isRecord(json.data)) return json.data as T;

    if (res.status >= 500) throw new UotpUnavailableError('SERVER', res.status, rid);
    // Key/project problems are configuration failures for the caller: fail closed, alert ops.
    if (res.status === 401 || res.status === 403) throw new UotpUnavailableError('CONFIG', res.status, rid);

    const error = isRecord(json.error) ? json.error : null;
    const code = error && typeof error.code === 'string' ? (error.code as UotpErrorCode) : null;
    if (!code || res.ok) throw new UotpUnavailableError('MALFORMED', res.status, rid);

    const ra = res.headers.get('retry-after');
    const retryAfter = ra !== null && /^\d+$/.test(ra) ? Number(ra) : null;
    throw new UotpApiError(res.status, code, rid, retryAfter);
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
```

`UotpApiError`와 `UotpUnavailableError` 둘 다 메시지에 요청 본문을 넣지 않는다. 그대로 로깅해도 Secret이 새지 않는다.

## 9. 로그인 구현 예시 (Challenge 소비 포함)

아래는 프레임워크에 독립적인 서비스 함수다. `Db`는 `pg`의 `Pool`과 호환되는 최소 인터페이스이며, 핵심은 마지막 `UPDATE ... WHERE consumed_at IS NULL` 한 문장으로 Challenge를 **원자적으로 한 번만** 소비하는 부분이다. 동시에 두 요청이 같은 Challenge로 OTP 검증에 성공하더라도(코드가 다른 step이면 이론상 가능) 세션은 하나만 발급된다.

```ts
// login-mfa.ts
import { createHash, randomBytes } from 'node:crypto';
import { UotpApiError, UotpClient, UotpUnavailableError } from './uotp-client.js';

export interface Db {
  query<R = Record<string, unknown>>(sql: string, params: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

const CHALLENGE_TTL_SECONDS = 300;

export type LoginStep =
  | { kind: 'mfa_required'; challengeId: string; preAuthToken: string } // set preAuthToken as HttpOnly cookie
  | { kind: 'logged_in'; userId: string };

export type MfaResult =
  | { kind: 'logged_in'; userId: string; remainingRecoveryCodes?: number }
  | { kind: 'invalid_code' }
  | { kind: 'locked'; retryAfterSeconds: number | null }
  | { kind: 'challenge_invalid' } // expired / consumed / not yours -> restart login
  | { kind: 'account_needs_support' } // local flag says MFA, uOTP has no credential
  | { kind: 'unavailable' }; // fail closed: show "try again later"

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Called after the password has been verified. Never issues a session when MFA is required. */
export async function afterPasswordOk(db: Db, uotp: UotpClient, userId: string, requestId: string): Promise<LoginStep> {
  const { rows } = await db.query<{ mfa_enabled: boolean }>('SELECT mfa_enabled FROM users WHERE id = $1', [userId]);
  if (rows.length !== 1) throw new Error('user not found after password check');
  let mfaRequired = rows[0].mfa_enabled;

  if (!mfaRequired) {
    // Upgrade-only reconciliation. Any error propagates (fail closed): it must not mean "not enrolled".
    const st = await uotp.status(userId, requestId);
    if (st.status === 'ACTIVE') {
      mfaRequired = true;
      await db.query('UPDATE users SET mfa_enabled = true WHERE id = $1', [userId]);
    }
  }
  if (!mfaRequired) return { kind: 'logged_in', userId };

  const challengeId = `mfa_${randomBytes(16).toString('base64url')}`;
  const preAuthToken = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO mfa_challenges (id, user_id, session_bind, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
    [challengeId, userId, sha256(preAuthToken), CHALLENGE_TTL_SECONDS],
  );
  return { kind: 'mfa_required', challengeId, preAuthToken };
}

export function verifyTotpAndLogin(db: Db, uotp: UotpClient, challengeId: string, preAuthToken: string, code: string, requestId: string) {
  if (!/^\d{6}$/.test(code)) return Promise.resolve<MfaResult>({ kind: 'invalid_code' });
  return completeMfa(db, challengeId, preAuthToken, (userId) => uotp.verifyTotp(userId, challengeId, code, requestId));
}

export function verifyRecoveryAndLogin(db: Db, uotp: UotpClient, challengeId: string, preAuthToken: string, recoveryCode: string, requestId: string) {
  return completeMfa(db, challengeId, preAuthToken, (userId) => uotp.verifyRecovery(userId, challengeId, recoveryCode, requestId));
}

async function completeMfa(
  db: Db,
  challengeId: string,
  preAuthToken: string,
  verify: (userId: string) => Promise<{ verified: true; user_id: string; challenge_id: string; remaining_codes?: number }>,
): Promise<MfaResult> {
  const bind = sha256(preAuthToken);

  // 1) Owner / expiry / unused check before spending an OTP attempt.
  const { rows } = await db.query<{ user_id: string }>(
    `SELECT user_id FROM mfa_challenges
      WHERE id = $1 AND session_bind = $2 AND consumed_at IS NULL AND expires_at > now()`,
    [challengeId, bind],
  );
  if (rows.length !== 1) return { kind: 'challenge_invalid' };
  const userId = rows[0].user_id;

  // 2) uOTP verification. No automatic retry on any failure.
  let result: Awaited<ReturnType<typeof verify>>;
  try {
    result = await verify(userId);
  } catch (err) {
    if (err instanceof UotpApiError) {
      switch (err.code) {
        case 'INVALID_OTP':
        case 'INVALID_RECOVERY_CODE':
          return { kind: 'invalid_code' };
        case 'ACCOUNT_LOCKED':
          return { kind: 'locked', retryAfterSeconds: err.retryAfter };
        case 'CREDENTIAL_NOT_FOUND':
          return { kind: 'account_needs_support' }; // never skip MFA
        default:
          return { kind: 'unavailable' };
      }
    }
    if (err instanceof UotpUnavailableError) return { kind: 'unavailable' };
    throw err;
  }
  if (result.verified !== true || result.user_id !== userId || result.challenge_id !== challengeId) {
    return { kind: 'unavailable' }; // response does not match the request: fail closed
  }

  // 3) Atomic one-time consumption. Exactly one concurrent request can win.
  const consumed = await db.query(
    `UPDATE mfa_challenges
        SET consumed_at = now()
      WHERE id = $1 AND user_id = $2 AND session_bind = $3
        AND consumed_at IS NULL AND expires_at > now()`,
    [challengeId, userId, bind],
  );
  if (consumed.rowCount !== 1) return { kind: 'challenge_invalid' };

  // 4) Only now issue the real session / tokens (caller's responsibility).
  return { kind: 'logged_in', userId, remainingRecoveryCodes: result.remaining_codes };
}
```

- `afterPasswordOk`에서 `uotp.status()`가 던지는 예외는 잡지 않는다. 호출자(HTTP 핸들러)는 이를 503으로 바꿔 로그인 실패를 응답한다.
- `challenge_invalid`이면 사용자를 비밀번호 단계로 돌려보낸다. `locked`면 `Retry-After` 기반 안내를 보여준다.
- 등록 직후 플래그 설정, 해제 후 플래그 해제도 같은 클라이언트를 쓴다. 예:

```ts
// enrollment.ts (excerpt) — call only after password re-authentication
import type { Db } from './login-mfa.js';
import type { UotpClient } from './uotp-client.js';

export async function finishEnrollment(db: Db, uotp: UotpClient, userId: string, enrollmentId: string, code: string, requestId: string) {
  const { recovery_codes } = await uotp.activate(userId, enrollmentId, code, requestId);
  await db.query('UPDATE users SET mfa_enabled = true WHERE id = $1', [userId]);
  return recovery_codes; // render once; do not log or store
}

export async function disableMfa(db: Db, uotp: UotpClient, userId: string, code: string, requestId: string) {
  await uotp.disable(userId, { code }, requestId); // uOTP first ...
  await db.query('UPDATE users SET mfa_enabled = false WHERE id = $1', [userId]); // ... then the local flag
}
```

## 10. 연동 리뷰 체크리스트

- [ ] API Key가 서버 시크릿에만 있고 클라이언트 번들·앱·로그에 없다
- [ ] 비밀번호 단계에서 정식 세션을 발급하지 않는다
- [ ] Challenge: 5분 만료, 사용자·pre-auth 세션에 귀속, `UPDATE ... WHERE consumed_at IS NULL`로 1회 소비
- [ ] 고객 DB에 `mfa_enabled` 플래그가 있고, 로그인 판단의 1차 근거다
- [ ] 5xx·타임아웃·네트워크 오류·401·403에서 MFA를 생략하지 않는다
- [ ] `CREDENTIAL_NOT_FOUND`라도 고객 플래그가 true면 통과시키지 않는다
- [ ] verify·activate·recovery·disable·reset·regenerate를 자동 재시도하지 않는다
- [ ] `ACCOUNT_LOCKED`에서 `Retry-After`를 안내한다
- [ ] 해제·재등록·재발급 전에 비밀번호 재인증을 한다. 해제는 uOTP → 고객 플래그 순서다
- [ ] QR을 자체 렌더링한다(외부 QR 서비스 미사용)
- [ ] Secret, otpauth URI, OTP, 복구 코드가 로그·APM·에러 트래커에 남지 않는다
