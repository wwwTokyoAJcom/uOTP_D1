# uOTP D1 개발 계획

- 기준 문서: `docs/otp-d1-implementation-plan.md` (v1.0, 2026-12-04)
- 작성일: 2026-12-04
- 저장소 상태: 코드 없음 (README, docs만 존재) → 신규 구축

이 문서는 구현계획서를 실제 작업 단위로 쪼갠 실행 계획이다. 구현계획서의 범위·스택·보안 정책은 그대로 따르고, 구현 착수 전에 확정해야 할 설계 공백(§1)을 먼저 정리한다.

---

## 0. 요약

| 항목 | 내용 |
|---|---|
| 총 기간 | 약 10영업일 (구현계획서 7일 + 설계 보완·실환경 검증 버퍼 3일) |
| 마일스톤 | M0 결정 → M1 기반 → M2 TOTP 코어 → M3 API MVP → M4 복구·해제 → M5 Console → M6 연동·검증·배포 |
| MVP 컷 | M3 종료 시점 (setup/activate/status/verify 동작, 실제 Authenticator 로그인 성공) |
| 최대 리스크 | D1 batch 조건부 쓰기 원자성, 재등록 중 계정 잠김, 실환경 동시성 검증 |

---

## 1. 착수 전 확정할 설계 결정 (M0)

구현계획서를 그대로 구현하면 문제가 생기는 지점들이다. 각 항목에 권장안을 두었고, 이견이 없으면 권장안으로 진행한다.

### D1. 재등록(reset) 중 Credential 공존 — **스키마 수정 필요**

**문제**: `UNIQUE(project_id, user_id)` 때문에 기존 ACTIVE와 새 PENDING이 동시에 존재할 수 없다. 따라서 `/totp/reset`이 기존 Credential을 먼저 폐기해야 하고, 사용자가 새 QR 등록을 중간에 포기하면 OTP도 복구 코드(CASCADE 삭제)도 없는 상태가 된다. 고객 백엔드는 MFA 요구를 유지하므로 사실상 계정 잠김이다.

**권장안**: 전체 UNIQUE 대신 상태별 partial unique index를 둔다. 테이블 수(5개)는 그대로다.

```sql
-- UNIQUE(project_id, user_id) 제거 후
CREATE UNIQUE INDEX uq_cred_active
    ON totp_credentials(project_id, user_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX uq_cred_pending
    ON totp_credentials(project_id, user_id) WHERE status = 'PENDING';
```

- `/totp/reset`: 기존 OTP/복구 코드 검증 후 새 PENDING만 생성한다. 기존 ACTIVE는 유지된다.
- `/totp/activate`: 하나의 batch에서 기존 ACTIVE 삭제 → 새 PENDING을 ACTIVE로 전환 → 복구 코드 발급.
- 새 등록을 포기하면 PENDING만 만료되고 기존 OTP는 계속 동작한다.

### D2. DISABLED 상태 처리

**권장안**: `/totp/disable`은 Credential 행을 DELETE한다(복구 코드는 CASCADE로 삭제, 감사 로그는 유지). 이렇게 하면 status는 사실상 PENDING/ACTIVE만 남고, 재등록 시 DISABLED 행을 정리하는 분기가 사라진다. CHECK 제약의 `'DISABLED'`는 하위 호환을 위해 남겨두되 사용하지 않는다.

- 대안: soft delete(DISABLED 유지). 감사 목적으로 행을 남겨야 하면 이 방식을 쓰고, partial index에 DISABLED를 넣지 않으면 공존 문제는 생기지 않는다.

### D3. D1 batch 조건부 쓰기 원자성 — **보조 컬럼 추가**

**문제**: D1 `batch()`는 트랜잭션으로 실행되어 문장 하나가 *에러*를 내면 전체가 롤백된다. 하지만 조건부 UPDATE가 0행을 바꾼 것은 에러가 아니므로, 뒤따르는 INSERT(복구 코드, 감사 로그)는 그대로 실행된다. (구현계획서 §7.3에서 지적한 내용)

**권장안**: `changes()` 동작에 기대지 않고, 요청 ID로 가드한다.

`totp_credentials`에 `last_request_id TEXT` 컬럼을 추가한다(배포 전이므로 0001에 처음부터 포함).

```sql
-- 1) 가드 UPDATE: 성공 시 이 요청의 request_id를 남긴다
UPDATE totp_credentials
SET last_used_step = ?step, last_request_id = ?req, version = version + 1, ...
WHERE id = ?id AND project_id = ?pid AND status = 'ACTIVE'
  AND version = ?ver AND last_used_step < ?step
  AND (locked_until IS NULL OR locked_until <= ?now);

-- 2) 후속 문장은 1)이 실제로 성공했을 때만 행을 만든다
INSERT INTO auth_logs (id, project_id, user_id, event, result, challenge_id, request_id, created_at)
SELECT ?logId, ?pid, ?uid, 'VERIFY', 'SUCCESS', ?cid, ?req, ?now
WHERE EXISTS (SELECT 1 FROM totp_credentials WHERE id = ?id AND last_request_id = ?req);
```

판정은 batch 결과에서 1)의 `meta.changes === 1`로 한다. 감사 로그 INSERT가 같은 batch 안에 있으므로, 로그 쓰기가 실패하면 step 소비도 함께 롤백된다. 그래서 "로그 기록 실패 시 성공 응답 금지" 정책이 별도 처리 없이 지켜진다.

### D4. 실패 카운터 / 잠금 SQL

SQLite는 SET 절의 모든 식을 변경 전 값으로 계산하므로, 잠금 판정을 CASE 하나로 처리할 수 있다. 잠금 중인 요청은 WHERE에서 걸러지므로 잠금 시간이 연장되지 않는다.

```sql
UPDATE totp_credentials
SET failed_attempts = CASE WHEN locked_until IS NOT NULL THEN 1      -- 잠금 만료 후 첫 실패 = 새 구간
                           ELSE failed_attempts + 1 END,
    locked_until    = CASE WHEN (CASE WHEN locked_until IS NOT NULL THEN 1
                                      ELSE failed_attempts + 1 END) >= ?maxAttempts
                           THEN ?now + ?lockSeconds ELSE NULL END,
    updated_at = ?now
WHERE id = ?id AND project_id = ?pid
  AND (locked_until IS NULL OR locked_until <= ?now)
RETURNING failed_attempts, locked_until;
```

`RETURNING`이 D1에서 지원되는지는 M1에서 확인한다. 지원되지 않으면 재조회로 대체한다.

### D5. 관리자 인증 / 권한 범위

- Cloudflare Access를 `/admin/*`에 적용한다. Worker는 `Cf-Access-Jwt-Assertion` JWT를 팀 JWKS로 직접 검증한다. 헤더가 있다는 사실만 믿지 않는다(Access를 우회해 `*.workers.dev`로 들어오는 경로 차단 목적). 추가로 `workers_dev: false`로 설정한다.
- 관리자 테이블이 없으므로 MVP에서는 **관리자 = 전체 프로젝트 권한** 단일 역할로 한다. 구현계획서 §5.2의 "프로젝트 접근 권한"은 후속 범위로 미룬다. 필요해지면 Access 그룹 → 프로젝트 매핑을 환경변수로 넣는 방식부터 검토한다.

### D6. 라우팅 레이아웃

| 경로 | 인증 | 내용 |
|---|---|---|
| `/v1/totp/*`, `/v1/recovery/*` | Project API Key | 인증 API |
| `/v1/health` | 없음 | `{status:"ok"}`만 반환 |
| `/admin/api/*` | Access JWT | 관리 API (§5.2) |
| `/admin/*` | Access | Console 정적 자산 (SPA) |

정적 자산은 Workers Static Assets로 제공하고, API 경로는 Worker가 먼저 처리하도록 설정한다(`assets.run_worker_first` 지원 형식은 M1에서 공식 문서로 확인).

### D7. Rate Limiting 수단

KV/DO가 범위 밖이므로 1차 방어는 **WAF Rate Limiting 규칙** 또는 **Workers Rate Limiting 바인딩**(API Key/IP 단위)으로 한다. 2차 방어는 D1 사용자별 카운터(D4)다. 바인딩의 설정 형식과 한도는 M1에서 확인한다.

### D8. 기타 세부 규칙

- **ID**: `prj_`, `key_`, `enr_`(= credential id), `rc_`, `log_` 접두사 + 128bit 랜덤(base32/hex).
- **API Key 형식**: `sk_project_<base32 256bit>`. 저장은 `HMAC-SHA256(API_KEY_HASH_SECRET, key)`이며 `key_hash` UNIQUE 인덱스로 조회한다. Console 표시용으로 `key_hint`(마지막 4자) 컬럼을 추가한다.
- **입력 검증**: `user_id` 1~128자, `[A-Za-z0-9._:@-]`. `account_name` 1~128자. `code`는 `^\d{6}$`. `recovery_code`는 정규화(대문자, 하이픈·공백 제거) 후 길이 검사. `challenge_id`는 1~128자의 불투명 문자열.
- **비교**: OTP·복구 코드 해시는 상수 시간 비교를 한다(`crypto.subtle.timingSafeEqual` 또는 HMAC 재계산 후 비교).
- **복구 코드**: 128bit를 base32로 인코딩하면 26자다. `XXXXX-XXXXX-...` 그룹 형식으로 반환하고 10개를 발급한다.
- **AAD**: `v1|<project_id>|<user_id>|<credential_id>`. 각 필드에 `|` 문자가 들어올 수 없도록 입력 검증과 함께 보장한다.
- **auth_logs 보강**: `error_code TEXT` 컬럼과 `(project_id, user_id, created_at)` 인덱스를 추가한다(Console 사용자 필터용). IP 등 PII는 저장하지 않는다.
- **Cron 배치 삭제**: D1에서 `DELETE ... LIMIT`을 쓸 수 있다고 가정하지 않는다. `DELETE FROM auth_logs WHERE id IN (SELECT id FROM auth_logs WHERE created_at < ? LIMIT 1000)` 형태로 반복하고, 1회 실행 상한(예: 20 배치)을 둔다.

> M0 산출물: 위 결정을 반영한 `migrations/0001_initial.sql` 확정본, 구현계획서 변경 이력 1줄.

---

## 2. 마일스톤별 작업 분해

각 작업 앞의 번호는 추적용 ID다. 완료 기준을 만족해야 다음 마일스톤으로 넘어간다.

### M1. 프로젝트 기반 (1일)

| ID | 작업 | 산출물 |
|---|---|---|
| 1.1 | `npm create cloudflare` (TS, Hono). 의존성 버전 고정 | `package.json`, `tsconfig.json`(strict) |
| 1.2 | `wrangler.jsonc`: D1 바인딩, cron, observability, `workers_dev:false`, env(dev/staging/prod) 분리 | `wrangler.jsonc` |
| 1.3 | `migrations/0001_initial.sql` (M0 확정본) local/remote(dev) 적용 | 마이그레이션 |
| 1.4 | 공통 골격: `types.ts`(Env), `config.ts`, error-handler(§5.3 오류 포맷 + `Cache-Control: no-store`), request-id 미들웨어, 민감값 마스킹 로거 | `src/middleware/*`, `src/utils/*` |
| 1.5 | Vitest + `@cloudflare/vitest-pool-workers` 설정, D1 마이그레이션 자동 적용 테스트 헬퍼 | `vitest.config.ts`, `tests/helpers.ts` |
| 1.6 | D1 동작 확인 스파이크: batch 롤백, `RETURNING`, partial index, FK CASCADE(`PRAGMA foreign_keys`) | `tests/d1-behavior.test.ts` + 결과 메모 |
| 1.7 | CI(GitHub Actions): typecheck, lint, test | `.github/workflows/ci.yml` |

**완료 기준**: `wrangler dev`에서 `/v1/health` 응답, 1.6 스파이크 결과로 D3·D4 SQL이 그대로 쓸 수 있는지 확정.

### M2. TOTP·암호화·API Key 코어 (1.5일)

| ID | 작업 | 테스트 |
|---|---|---|
| 2.1 | `utils/base32.ts` (RFC 4648, 패딩 없음) | 인코딩/디코딩 왕복, 소문자·공백 입력 |
| 2.2 | `services/totp.service.ts`: HOTP/TOTP(HMAC-SHA1, Web Crypto), step 계산, window ±1 탐색(현재 → 이전 → 다음 순) | **RFC 6238 Appendix B 벡터**(SHA1, 8자리 → 6자리 truncation 검증), 선행 0, 경계 시각(t=29/30/31) |
| 2.3 | `services/crypto.service.ts`: AES-256-GCM, 96bit IV, AAD, `key_version`별 키 선택(`OTP_MASTER_KEY_V{n}`, `OTP_CURRENT_KEY_VERSION`) | 왕복, AAD 불일치 시 실패, 키 버전 교체, 변조 탐지 |
| 2.4 | API Key 발급/해시/검증 유틸, `middleware/api-key.ts` (만료·폐기·프로젝트 DISABLED 확인 → `projectId`를 context에 주입) | 폐기/만료/비활성 프로젝트 401·403 |
| 2.5 | `utils/otpauth.ts`: otpauth URI 생성(issuer·label URL 인코딩, issuer 파라미터 중복 표기) | 특수문자 포함 account_name |
| 2.6 | 관리 API 최소분: `POST /admin/api/projects`, `POST /admin/api/projects/:id/keys` (M5 전 테스트용, Access 검증은 dev에서 bypass 플래그) | 발급 키 원본 1회 반환 |

**완료 기준**: RFC 벡터 전부 통과, 암복호화 테스트 통과, 발급한 API Key로 인증된 요청이 통과한다.

### M3. 등록·활성화·상태·검증 API — **MVP** (2일)

| ID | 작업 | 핵심 로직 |
|---|---|---|
| 3.1 | `repositories/credential.repo.ts`: 모든 쿼리에 `project_id` 조건, prepared+bind 강제 | — |
| 3.2 | `POST /v1/totp/setup` | ACTIVE 있으면 409 `ALREADY_ACTIVE`. 기존 PENDING은 batch로 삭제 후 새로 INSERT(새 enr_id). Secret·URI 원본은 응답에만 담고 로그에는 남기지 않는다 |
| 3.3 | `POST /v1/totp/activate` | 만료 시 410. 잠금 확인 → OTP 검증 → batch로 {가드 UPDATE(step 소비, ACTIVE 전환, request_id) / 기존 ACTIVE 삭제(reset 경로) / 복구 코드 10개 INSERT…WHERE EXISTS / 감사 로그}. 실패 시 D4 카운터 |
| 3.4 | `POST /v1/totp/status` | `NOT_ENROLLED` / `PENDING` / `ACTIVE` (+ `locked_until`). DB 오류는 503 (미등록으로 해석하지 않음) |
| 3.5 | `POST /v1/totp/verify` | 구현계획서 §7.1 절차 + D3 batch. 재사용은 422 `INVALID_OTP`로 응답하고 실패 카운터에 포함. version 충돌 시 1회 재조회 후 재검증, 그래도 충돌이면 422 |
| 3.6 | `services/audit.service.ts`: 이벤트 enum(SETUP, ACTIVATE, VERIFY, RECOVERY, DISABLE, RESET, REGENERATE) × result(SUCCESS/FAIL/LOCKED) | 실패 로그는 단독 INSERT. 로그 쓰기 실패 시 응답 코드는 원래 실패 그대로 유지 |
| 3.7 | 통합 테스트: 등록 → 활성화 → 검증 전체 흐름, 활성화 코드 재사용 거부, 프로젝트 간 격리 | `tests/totp.test.ts`, `tests/security.test.ts` |
| 3.8 | **수동 E2E**: dev 원격 환경에서 Google Authenticator로 QR 등록·수동 키 등록 → verify 성공 | 체크리스트 기록 |

**완료 기준**: 3.7 통과, 3.8에서 실제 앱으로 로그인 성공. → **MVP 데모 가능**

### M4. 잠금·복구·해제·재등록 (2일)

| ID | 작업 | 비고 |
|---|---|---|
| 4.1 | D4 잠금 로직을 activate/verify/recovery/disable/reset/regenerate 모든 코드 검증 경로에 공통 적용 (`services/attempt.service.ts`) | 5회 실패 시 5분 잠금, 잠금 중에는 429 `ACCOUNT_LOCKED` + `Retry-After` |
| 4.2 | `POST /v1/recovery/verify` | `code_hash` 조회 시 credential·project JOIN, `used_at IS NULL` 조건부 UPDATE + 로그를 batch로 처리 |
| 4.3 | `POST /v1/recovery/regenerate` | OTP 검증(step 소비) 후 batch {가드 UPDATE / 기존 코드 DELETE / 신규 10개 INSERT WHERE EXISTS / 로그} |
| 4.4 | `POST /v1/totp/disable` | code 또는 recovery_code 검증 후 batch {소비 / Credential DELETE / 로그} (D2) |
| 4.5 | `POST /v1/totp/reset` | 검증 후 새 PENDING 생성(D1). 기존 PENDING이 있으면 교체. 응답은 setup과 동일한 형식 |
| 4.6 | 동시성 테스트(로컬): 동일 OTP·동일 복구 코드 N개 병렬 요청 → 성공 ≤ 1 | `tests/concurrency.test.ts` |
| 4.7 | 경합 테스트: activate vs reset, verify vs disable, 실패 카운터 경쟁(N 병렬 오답 → 카운트 정확) | 〃 |
| 4.8 | batch 가드 테스트: 가드 UPDATE 0행일 때 복구 코드·로그가 생성되지 않음 | 출시 체크리스트 항목 직접 대응 |

**완료 기준**: 4.6~4.8 통과. 로컬 D1(miniflare)은 실제 동시성을 재현하지 못하므로, **M6.3에서 원격 staging D1로 재검증**하는 것을 전제로 한다.

### M5. 관리 API + 경량 Console (1.5일)

| ID | 작업 |
|---|---|
| 5.1 | `middleware/admin-auth.ts`: Access JWT 검증(iss/aud/exp, JWKS 캐시). dev 환경에서만 bypass |
| 5.2 | 관리 API 나머지: `GET/PATCH /projects`, `DELETE /projects/:id/keys/:keyId`, `GET /projects/:id/stats?from&to`(최대 90일), `GET /projects/:id/logs`(cursor 페이지네이션: `created_at,id`), 사용자별 등록 상태 조회 |
| 5.3 | `dashboard/`: React + Vite + Tailwind. 화면 5개(Dashboard, Projects, API Keys, Users, Logs). 로딩·빈 상태·오류 상태 처리, 키 원본은 발급 모달에서 1회만 표시 |
| 5.4 | 빌드 산출물을 Workers Static Assets로 서빙, `/admin/*` SPA fallback |
| 5.5 | 테스트: 관리 API 인증 누락·위조 JWT 거부, Secret이 어떤 관리 응답에도 포함되지 않음 |

**완료 기준**: Console에서 프로젝트 생성 → 키 발급 → 로그·통계 조회까지 동작한다.

### M6. 연동·문서·검증·배포 (2일)

| ID | 작업 |
|---|---|
| 6.1 | `scheduled.ts`: 만료 PENDING 정리 + 30일 초과 로그 배치 삭제(D8). 실행 결과는 카운트만 로깅 |
| 6.2 | API 문서: OpenAPI 3.1 (`docs/openapi.yaml`) + **고객 백엔드 연동 가이드**(Challenge 저장·일회성 소비, fail-closed, MFA 상태 자체 보관 의무) |
| 6.3 | **staging 원격 D1 동시성 재검증**: 스크립트로 동일 OTP·복구 코드를 병렬 요청 → 성공 ≤ 1 |
| 6.4 | k6 부하 테스트: 10/50/100 RPS 단계. p50/p95/p99, 오류율, 중복 성공 0건 확인. 결과는 `docs/load-test-results.md`에 기록 |
| 6.5 | 장애 테스트: D1 오류 주입(바인딩 mock) 시 503 fail-closed, 응답 유실 시나리오 문서화 |
| 6.6 | 키 교체 리허설: V2 키 추가 → 재암호화 스크립트(관리 API 또는 일회성 스크립트) → V1 제거 |
| 6.7 | 백업 복구 리허설: D1 Time Travel 복원 절차와, 복원 후 재등록·복구 정책 문서화 |
| 6.8 | 프로덕션 배포: 시크릿 등록, WAF/Rate Limit 규칙, Access 정책, 커스텀 도메인. **배포는 별도 승인 후 진행** |
| 6.9 | 기존 웹/앱 백엔드 연동 (실제 고객 서비스 측 작업. 기간은 해당 팀 일정에 따름) |

**완료 기준**: 구현계획서 §13 "출시 전 필수 확인" 체크리스트 전체 통과.

---

## 3. 일정

| 일차 | 마일스톤 | 비고 |
|---|---|---|
| D0 (반일) | M0 설계 결정 | §1 확정, 0001 SQL 확정 |
| D1 | M1 | D1 동작 스파이크 포함 |
| D2–D3 오전 | M2 | |
| D3 오후–D5 | M3 | **MVP 데모** |
| D6–D7 | M4 | |
| D8–D9 오전 | M5 | |
| D9 오후–D10 | M6 | 프로덕션 배포는 승인 후 |

구현계획서의 7일 대비 약 3일이 늘었다. 늘어난 부분은 M0 설계 보완, M1 D1 스파이크, M6 원격 동시성 재검증·키 교체·백업 리허설이다. 연동 대상 백엔드 측 작업(6.9)은 이 일정에 포함하지 않았다.

---

## 4. 테스트 전략

| 레벨 | 도구 | 대상 |
|---|---|---|
| 단위 | Vitest | base32, TOTP(RFC 벡터), crypto, 입력 검증, otpauth URI |
| 통합 | vitest-pool-workers + 로컬 D1 | 라우트별 정상·경계·실패 경로, 프로젝트 격리, batch 가드 |
| 동시성 | 로컬 Promise.all + **원격 staging 스크립트** | 중복 성공 0건, 카운터 정확성 |
| E2E | 수동 (Google Authenticator, iOS/Android 각 1대) | QR, 수동 키, 시간 경계 |
| 부하 | k6 → staging | 10/50/100 RPS |
| 보안 | 테스트 + 로그 grep | Secret·키·복구 코드·URI가 로그에 남지 않음, 오류 응답에 SQL 미포함 |

시간 의존 로직은 `now()`를 주입할 수 있게 만들어 테스트에서 고정한다(`vi.useFakeTimers` 대신 명시적 clock 파라미터 사용).

---

## 5. 리스크 및 대응

| 리스크 | 영향 | 대응 |
|---|---|---|
| D1 batch/`RETURNING`/partial index 동작이 가정과 다름 | 원자성 설계 재작업 | M1.6 스파이크에서 가장 먼저 확인. 결과에 따라 D3·D4 SQL을 수정한다 |
| 로컬 테스트가 실제 동시성을 재현하지 못함 | 중복 성공 누락 | M6.3 원격 재검증을 출시 게이트로 둔다 |
| D1 단일 DB 처리량 한계 | 피크 시 지연·오류 | M6.4 측정 결과로 판단. 병목 시 프로젝트별 DB 분리 검토(구현계획서 §12) |
| 시스템 시계/사용자 기기 시간 오차 | 정상 사용자 실패 증가 | window ±1 유지, Console 성공률 지표로 실패율 급증 모니터링 |
| 고객 백엔드의 Challenge 처리 미흡 | MFA 우회 | 연동 가이드에 필수 요구사항으로 명시, 연동 리뷰 체크리스트 제공 |
| Master Key 유실 | 전체 사용자 재등록 | 키 백업 절차 문서화(6.6), 키 버전을 보관하는 위치를 운영 문서에 명시 |

---

## 6. 착수 시 확인할 미검증 사항

아래는 이 계획 작성 시 공식 문서로 검증하지 않은 항목이다. 해당 마일스톤 시작 시 확인한다.

- Hono, `@cloudflare/vitest-pool-workers`, Wrangler 최신 안정 버전과 호환성 (M1)
- D1: batch 트랜잭션 시맨틱, `RETURNING`, partial index, FK 기본 활성 여부 (M1.6)
- Workers Static Assets `run_worker_first` 설정 형식 (M1/M5)
- Workers Rate Limiting 바인딩 설정·한도 (M1)
- `crypto.subtle.timingSafeEqual` 지원 여부 (M2)
- Cloudflare Access JWT 검증 방식(JWKS 엔드포인트, aud) (M5)
- Workers·D1 최신 요금·한도 (M6, 구현계획서 §12 수치 재확인)

---

## 7. 진행 상태 (2026-12-04)

| 마일스톤 | 상태 | 비고 |
|---|---|---|
| M0 | 완료 | §1 권장안 전부 채택. D2는 DELETE 방식 |
| M1 | 완료 | D1 동작 스파이크 8건 통과(`tests/d1-behavior.test.ts`): batch 롤백, 0행 UPDATE 미중단, request-id 가드, RETURNING, partial unique index, FK CASCADE, SET 평가 순서, LIMIT 서브쿼리 삭제 |
| M2 | 완료 | RFC 6238 SHA1/256/512 벡터, AES-GCM·AAD·키 버전, API Key HMAC |
| M3 | 완료 | setup/activate/status/verify. 로컬 `wrangler dev`에서 E2E 스모크 통과 |
| M4 | 완료 | 잠금·복구·해제·재등록·재발급, 로컬 동시성 테스트 |
| M5 | 완료 | 관리 API + Console. Access JWT 검증(WebCrypto, 의존성 없음), 로컬 서버 대상 브라우저 확인 |
| M6 | 부분 완료 | Cron, OpenAPI, 연동 가이드, k6 스크립트, 원격 동시성 스크립트, 키 교체 API, CI 완료. 로컬 workerd 대상 동시성 스크립트 PASS |

### 남은 작업 (Cloudflare 계정·실기기 필요)

- [x] 6.3 staging 원격 D1에서 `scripts/concurrency-check.mjs` 실행
- [x] 6.4 staging k6 부하 테스트(10/50/100 RPS) 및 결과 기록
- [ ] 3.8 실제 Google Authenticator(iOS/Android) QR·수동 키 등록 확인 — Console/고객 앱의 QR 렌더링 필요
- [ ] 6.6 staging에서 키 교체 리허설, 6.7 Time Travel 복원 리허설
- [x] 6.8 프로덕션 배포, 도메인, WAF 속도 제한
- [x] 6.8b Cloudflare Access: 앱 `uOTP Admin Console`, 정책 `uotp-admins`(계정 이메일 1개), team `calm-wind-aaad`
- [ ] 6.9 고객 백엔드 연동

### 구현 중 추가로 확정한 사항

- issuer/account_name에 `:` 금지(Key URI 규격).
- 잠금을 발생시킨 5번째 실패도 429로 응답.
- 실패 카운터는 Credential 행 단위(ACTIVE / 재등록 PENDING 분리).
- 기본(top-level) wrangler 환경도 `ADMIN_AUTH_DISABLED=false`. 로컬 우회는 `.dev.vars`에서만.
- `@cloudflare/vitest-pool-workers`가 `@cloudflare/vitest-plugin`으로 이름이 바뀌어 후자를 사용.

### 배포 기록

| 일시 (UTC) | 환경 | 내용 |
|---|---|---|
| 2026-12-04 07:3x | production | `otp-service-production` (https://otp-service-production.ebslove.workers.dev), D1 `otp-service-db-prod` (APAC), Version `4f949c13-3ba3-4472-aad8-cd5274d60492`. 초기 프로젝트 `prj_i4iczfvvz5wifrzcqowpsmhzzq`(issuer `uOTP`) + API Key 1개 D1 직접 생성. 운영 스모크 12건 PASS (실제 D1 병렬 동일 OTP 5건 중 성공 1건). Access 미설정 → `/admin/*` 401 고정 |
| 2026-12-04 07:4x | staging | `otp-service-staging` → https://otp-staging.unisys.dev, D1 `otp-service-db-staging` (APAC). 원격 동시성 검증 6/6 PASS, k6 10→50→100 RPS 오류 0% (`docs/load-test-results.md`). staging limiter 12000/분 |
| 2026-12-04 07:4x | production | 커스텀 도메인 https://otp.unisys.dev 연결, workers.dev 비활성화. Version `2069d6dd-7abd-46d0-96b5-3f1799577dea` |
| 2026-12-04 07:5x | zone unisys.dev | WAF 속도 제한 규칙 `uotp-api-per-ip`: 두 호스트의 `/v1/*`, IP당 10초 1000건 초과 시 10초 차단 (Free 플랜 1/1 사용) |
| 2026-12-04 08:xx | Access | Zero Trust 팀 `calm-wind-aaad`, Access 앱 `uOTP Admin Console`이 `otp.unisys.dev/admin`, `otp-staging.unisys.dev/admin` 보호. Worker에 team domain·AUD 반영 후 재배포 (production `b0e72166-876e-441d-ab3a-842921e21315`, staging `73e66051-7fcf-427e-a3b5-b91cf5b754a9`) |
| 2026-12-04 | Demo | staging에 공개 체험 페이지 `/demo/` 추가. 전용 프로젝트 `uOTP Demo`, IP당 분당 60건 제한, 쿠키 기반 사용자 격리. production은 비활성(404). staging `e4fadbac-864c-4bef-8857-4786fd2de2aa` |
| 2026-12-04 | Console | 관리 Console 헤더에 로그아웃(`/cdn-cgi/access/logout`) 추가. staging `76df2592-9be9-46d5-ba71-57ea44864ed7`, production `d6bcc962-9830-4134-915b-0f7224330724` (이전 `b0e72166-876e-441d-ab3a-842921e21315`). production `/demo/`는 404 |
