# uOTP API 계약 (구현 기준)

구현계획서 §5와 개발 계획 §1의 결정을 반영한 실제 구현 계약이다. 서버, Console, 문서는 이 파일을 기준으로 맞춘다.

## 공통

- 응답 봉투: 성공 `{"success":true,"data":{...}}`, 실패 `{"success":false,"error":{"code":"...","message":"..."}}`
- 모든 응답 헤더: `Cache-Control: no-store`, `X-Request-Id: <id>` (요청에 `X-Request-Id`(1~64자 `[A-Za-z0-9._-]`)가 있으면 그대로 echo, 없으면 생성)
- 시간값: UTC Unix epoch **초** (정수)
- Content-Type: `application/json` (POST/PATCH 본문)
- 오류 코드

| HTTP | code |
|---|---|
| 400 | `INVALID_REQUEST` |
| 401 | `INVALID_API_KEY`, `UNAUTHORIZED`(관리자) |
| 403 | `PROJECT_DISABLED`, `FORBIDDEN` |
| 404 | `CREDENTIAL_NOT_FOUND`, `ENROLLMENT_NOT_FOUND`, `NOT_FOUND` |
| 409 | `ALREADY_ACTIVE`, `STATE_CONFLICT` |
| 410 | `ENROLLMENT_EXPIRED` |
| 422 | `INVALID_OTP`(재사용 포함), `INVALID_RECOVERY_CODE` |
| 429 | `ACCOUNT_LOCKED`(`Retry-After` 헤더, 초), `RATE_LIMITED` |
| 500 | `INTERNAL_ERROR` |
| 503 | `SERVICE_UNAVAILABLE` (DB 오류 등. 클라이언트는 fail-closed) |

## 1. 프로젝트 인증 API — `/v1`

헤더 `Authorization: Bearer sk_project_<52자 base32>`. 프로젝트는 Key로 결정한다.

입력 규칙: `user_id` 1~128자 `[A-Za-z0-9._:@-]`, `account_name` 1~128자(제어문자 불가), `code` `^\d{6}$` 문자열, `challenge_id` 1~128자 `[A-Za-z0-9._:-]`, `recovery_code` 대소문자·하이픈·공백 무시 후 26자 base32.

| Method | Path | Body | 200 data |
|---|---|---|---|
| POST | `/v1/totp/setup` | `user_id`, `account_name` | `{enrollment_id, secret, otpauth_uri, expires_in:600, expires_at, status:"PENDING"}` |
| POST | `/v1/totp/activate` | `user_id`, `enrollment_id`, `code` | `{user_id, status:"ACTIVE", recovery_codes: string[10]}` |
| POST | `/v1/totp/status` | `user_id` | `{user_id, status:"NOT_ENROLLED"\|"PENDING"\|"ACTIVE", reset_pending:boolean, locked:boolean, locked_until:number\|null, activated_at:number\|null}` |
| POST | `/v1/totp/verify` | `user_id`, `challenge_id`, `code` | `{verified:true, user_id, challenge_id, method:"TOTP"}` |
| POST | `/v1/totp/disable` | `user_id`, `code` 또는 `recovery_code` | `{user_id, status:"NOT_ENROLLED"}` |
| POST | `/v1/totp/reset` | `user_id`, `account_name`, `code` 또는 `recovery_code` | setup과 동일 |
| POST | `/v1/recovery/verify` | `user_id`, `challenge_id`, `recovery_code` | `{verified:true, user_id, challenge_id, method:"RECOVERY_CODE", remaining_codes:number}` |
| POST | `/v1/recovery/regenerate` | `user_id`, `code` | `{user_id, recovery_codes: string[10]}` |
| GET | `/v1/health` | — | `{status:"ok"}` (인증 없음) |

동작 규칙
- setup: ACTIVE가 있으면 409 `ALREADY_ACTIVE`. 기존 PENDING은 새 enrollment로 교체.
- status: ACTIVE + 재등록 PENDING 공존 시 `status:"ACTIVE", reset_pending:true`. 잠금은 ACTIVE(없으면 PENDING) 기준.
- activate: 존재하지 않거나 다른 사용자의 enrollment → 404 `ENROLLMENT_NOT_FOUND`. 만료 → 410. 성공 시 같은 사용자의 기존 ACTIVE(재등록 대상)는 삭제된다.
- verify / disable / reset / regenerate / recovery verify: ACTIVE 없으면 404 `CREDENTIAL_NOT_FOUND`.
- 실패 5회 → 300초 잠금. 잠금 중에는 코드 검증 없이 429 `ACCOUNT_LOCKED`.
- recovery_code 형식: `XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX` (base32 대문자 26자, 5-5-5-5-6 그룹).
- `issuer`, `account_name`에는 `:`를 쓸 수 없다(Key URI 규격). 위반 시 400.
- disable/reset에 `code`와 `recovery_code`를 둘 다 보내거나 둘 다 빼면 400.
- `STATE_CONFLICT`(409)는 코드를 소비하는 모든 흐름(activate, verify, recovery verify, disable, reset, regenerate)에서 동시 상태 변경 시 발생할 수 있다. 자동 재시도하지 말고 status를 다시 읽고 흐름을 재시작한다.
- 실패 카운터는 Credential 행 단위다. 로그인·해제·재등록·재발급·복구 인증은 ACTIVE 행에, activate는 해당 PENDING 행에 누적된다. 따라서 ACTIVE가 잠겨 있어도 재등록 PENDING의 activate는 별도로 판정된다(재등록 시작 자체가 유효한 OTP/복구 코드를 요구하므로 우회가 아니다).
- OTP 또는 복구 코드 인증 성공 시 해당 행의 `failed_attempts`와 잠금이 초기화된다.
- 잠금을 발생시킨 5번째 실패 요청 자체도 429 `ACCOUNT_LOCKED`로 응답한다.
- `RATE_LIMITED`(429)는 `Retry-After: 60`을 포함한다. WAF 차단 응답은 JSON 봉투가 아닐 수 있으므로 클라이언트는 비정상 응답을 실패(차단)로 처리한다.

## 2. 관리 API — `/admin/api`

Cloudflare Access 뒤에 둔다. Worker가 `Cf-Access-Jwt-Assertion`을 검증한다(개발 환경은 `ADMIN_AUTH_DISABLED=true`로 우회). 목록 페이지네이션은 `limit`(1~100, 기본 50)과 `cursor`(불투명 문자열)를 쓰고, 응답 `next_cursor`가 `null`이면 마지막 페이지다.

| Method | Path | 입력 | data |
|---|---|---|---|
| GET | `/admin/api/me` | — | `{email:string\|null}` |
| GET | `/admin/api/overview` | — | `{projects, active_projects, active_users, requests_24h, success_24h, success_rate_24h:number\|null}` |
| GET | `/admin/api/projects` | — | `{items: Project[]}` |
| POST | `/admin/api/projects` | `{name, issuer}` (1~64자) | `Project` |
| GET | `/admin/api/projects/:id` | — | `Project` |
| PATCH | `/admin/api/projects/:id` | `{name?, issuer?, status?:"ACTIVE"\|"DISABLED"}` | `Project` |
| GET | `/admin/api/projects/:id/keys` | — | `{items: ApiKey[]}` |
| POST | `/admin/api/projects/:id/keys` | `{name, expires_at?:number\|null}` | `{key: ApiKey, api_key: "sk_project_..."}` (원본 1회) |
| DELETE | `/admin/api/projects/:id/keys/:keyId` | — | `{key: ApiKey}` (revoked_at 설정) |
| GET | `/admin/api/projects/:id/stats` | `from`, `to` (epoch 초, 최대 90일, 기본 최근 7일) | `Stats` |
| GET | `/admin/api/projects/:id/logs` | `limit, cursor, user_id?, event?, result?, from?, to?` | `{items: AuthLog[], next_cursor}` |
| GET | `/admin/api/projects/:id/users` | `limit, cursor, user_id?(접두 일치), status?` | `{items: UserCredential[], next_cursor}` |
| POST | `/admin/api/maintenance/reencrypt` | `limit?`(1~100, 기본 100) | `{current_key_version, updated, skipped, remaining}` |

- stats/logs의 `from`, `to`는 모두 **포함** 경계다.
- `success_rate`, `success_rate_24h`는 0~1 비율이다(데이터 없으면 `null`).
- PATCH 본문이 비어 있으면 변경 없이 현재 Project를 반환한다.

```ts
type Project = { id: string; name: string; issuer: string; status: 'ACTIVE'|'DISABLED';
  created_at: number; updated_at: number; active_users: number };
type ApiKey = { id: string; project_id: string; name: string; key_hint: string; // 마지막 4자
  created_at: number; expires_at: number|null; revoked_at: number|null };
type Stats = { from: number; to: number; total: number; success: number; fail: number;
  success_rate: number|null; active_users: number; pending_users: number;
  by_event: { event: string; success: number; fail: number }[];
  daily: { date: string /* YYYY-MM-DD UTC */; success: number; fail: number }[] };
type AuthLog = { id: string; user_id: string|null; event: AuthEvent; result: 'SUCCESS'|'FAIL';
  error_code: string|null; challenge_id: string|null; request_id: string; created_at: number };
type AuthEvent = 'SETUP'|'ACTIVATE'|'VERIFY'|'RECOVERY_VERIFY'|'DISABLE'|'RESET'|'RECOVERY_REGENERATE';
type UserCredential = { enrollment_id: string; user_id: string; status: 'PENDING'|'ACTIVE';
  failed_attempts: number; locked_until: number|null; created_at: number;
  activated_at: number|null; last_verified_at: number|null; pending_expires_at: number|null };
```

## 3. 정적 Console

- `/admin/` 이하 전체가 Worker를 먼저 거친다(관리자 인증 후 서빙). 빌드 산출물은 `public/`에 두고 Vite `base: '/admin/'`로 빌드한다.
- Worker는 `/admin/<path>`를 자산 `/<path>`로 매핑하고, 파일이 없으면 `/index.html`을 반환한다(SPA).
