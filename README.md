# uOTP_D1 — TOTP 2FA API (Cloudflare Workers + D1)

Google Authenticator 호환 TOTP(RFC 6238) 2단계 인증 API와 경량 관리 Console. 단일 Worker, D1 5개 테이블.

| 문서 | 내용 |
|---|---|
| `README.md` | 시스템 구성, 개발·테스트·배포·운영 절차 |
| `loadtest/README.md` | k6 부하 테스트 (staging 전용) |

설계 문서(구현계획서, 개발 계획, API 계약, OpenAPI, 연동 가이드)는 저장소 밖에서 관리한다.

## 시스템 구성

```mermaid
flowchart LR
    subgraph Clients["클라이언트"]
        BE["고객 서비스 백엔드<br/>(로그인 서버)"]
        ADM["관리자 브라우저"]
        DEMO["체험 사용자 브라우저<br/>(staging 전용)"]
        APP["사용자 인증 앱<br/>(Google Authenticator 등)"]
    end

    subgraph Edge["Cloudflare Edge (unisys.dev 존)"]
        WAF["WAF Rate Limiting<br/>uotp-api-per-ip"]
        ACCESS["Cloudflare Access<br/>앱: uOTP Admin Console<br/>정책: uotp-admins"]
    end

    subgraph Worker["Worker: otp-service"]
        direction TB
        V1["/v1/*<br/>API Key 인증 → Key별 Rate Limit"]
        ADMIN["/admin/api/*, /admin/<br/>Access JWT 재검증"]
        DEMOR["/demo/*<br/>쿠키 기반 사용자 · IP별 Rate Limit"]
        SVC["services<br/>otp · totp · crypto(AES-GCM/HMAC)<br/>recovery · apikey · admin · audit"]
        CRON["Cron 03:00 UTC<br/>만료 PENDING · 30일 초과 로그 정리"]
        V1 --> SVC
        ADMIN --> SVC
        DEMOR --> SVC
    end

    subgraph Bindings["바인딩"]
        D1[("D1<br/>projects · project_api_keys<br/>totp_credentials · recovery_codes<br/>auth_logs")]
        ASSETS["Static Assets<br/>관리 Console SPA (public/)"]
        RL["Rate Limiting<br/>API_RATE_LIMITER<br/>DEMO_RATE_LIMITER"]
        SEC["Secrets<br/>OTP_MASTER_KEY_V{n}<br/>API_KEY_HASH_SECRET<br/>RECOVERY_CODE_HASH_SECRET"]
    end

    BE -- "HTTPS + Bearer sk_project_…" --> WAF --> V1
    ADM -- "HTTPS" --> ACCESS -- "Cf-Access-Jwt-Assertion" --> ADMIN
    DEMO -- "HTTPS" --> DEMOR
    APP -. "QR 스캔(otpauth URI) 후<br/>6자리 코드를 사용자가 입력" .-> BE

    SVC --> D1
    SVC --> SEC
    V1 --> RL
    DEMOR --> RL
    ADMIN --> ASSETS
    CRON --> D1
```

| 환경 | 호스트 | D1 | 비고 |
|---|---|---|---|
| production | `otp.unisys.dev` | `otp-service-db-prod` | `/demo/` 비활성(404) |
| staging | `otp-staging.unisys.dev` | `otp-service-db-staging` | `/demo/` 공개, 부하·동시성 테스트용 |

두 환경은 Worker 설정, D1, 시크릿을 분리하고 Access 앱 하나를 공유한다. `workers.dev`는 꺼져 있어 모든 트래픽이 커스텀 도메인의 WAF와 Access를 거친다.

### 로그인 2단계 인증 흐름

```mermaid
sequenceDiagram
    autonumber
    actor U as 사용자
    participant S as 고객 서비스 백엔드
    participant O as otp-service (Worker)
    participant D as D1

    U->>S: ID/비밀번호 로그인
    S->>O: POST /v1/totp/status {user_id}
    O->>D: Credential 조회
    O-->>S: status: ACTIVE
    S-->>U: OTP 입력 화면
    U->>S: 인증 앱의 6자리 코드
    S->>O: POST /v1/totp/verify {user_id, challenge_id, code}
    O->>D: 복호화·검증 후 last_used_step 갱신 + 감사 로그 (batch)
    alt 성공
        O-->>S: 200 verified: true
        S-->>U: 로그인 완료
    else 코드 불일치·재사용
        O-->>S: 422 INVALID_OTP (실패 카운트 +1)
    else 5회 실패
        O-->>S: 429 ACCOUNT_LOCKED (Retry-After 300)
    else DB 오류
        O-->>S: 503 → 고객 서비스는 로그인 거부 (fail-closed)
    end
```

## 구조

```text
src/
  routes/demo.ts        공개 체험 페이지 /demo/ (API Key 없이 서버에서 전용 프로젝트로 호출, 사용자 = HttpOnly 쿠키)
  index.ts              라우팅 (/v1 프로젝트 API, /admin/api 관리 API, /admin Console)
  scheduled.ts          Cron 정리 (만료 PENDING, 30일 초과 로그)
  middleware/           request-id·no-store, API Key 인증, rate limit, Access JWT 검증, 에러 처리
  services/             otp(흐름·동시성), totp, crypto(AES-GCM/HMAC), recovery, apikey, admin, audit
  repositories/         D1 접근 (DB 오류 → 503 fail-closed)
migrations/0001_initial.sql
dashboard/              React + Vite + Tailwind Console (빌드 → public/)
tests/                  Vitest (Workers 런타임 + 로컬 D1)
scripts/concurrency-check.mjs   원격 동시성 검증 (staging)
```

## 로컬 개발

```bash
npm ci && npm ci --prefix dashboard
cp .dev.vars.example .dev.vars     # 값은 각각 32바이트 랜덤 base64로 교체
npm run build:dashboard
npm run db:migrate:local
npm run dev                        # http://127.0.0.1:8787  (Console: /admin/)
```

`.dev.vars`의 `ADMIN_AUTH_DISABLED=true`는 로컬 전용이다. `wrangler.jsonc`의 모든 환경은 `false`가 기본이다.

## 테스트

```bash
npm run build:dashboard   # Console 테스트가 public/ 산출물을 사용
npm run typecheck
npm test                  # 89 tests: RFC 6238 벡터, 암호화, 흐름, 잠금, 동시성, 격리, 관리 API, Access JWT, Cron
node scripts/concurrency-check.mjs --self-test
```

로컬 D1 동시성 테스트는 요청 interleaving만 재현한다. 출시 전 staging 원격 D1에서 반드시 다시 실행한다.

```bash
BASE_URL=https://<staging-host> API_KEY=sk_project_... node scripts/concurrency-check.mjs --regenerate
```

## 배포 현황

| 환경 | URL | D1 |
|---|---|---|
| production | https://otp.unisys.dev | `otp-service-db-prod` |
| staging | https://otp-staging.unisys.dev | `otp-service-db-staging` |

공개 체험 페이지: https://otp-staging.unisys.dev/demo/ (staging 전용, 프로젝트 `uOTP Demo`. `DEMO_PROJECT_ID`가 비어 있는 환경에서는 404).

시크릿 원본은 `~/.uotp-secrets/otp-service-<env>.env` (권한 600, 저장소 밖). 관리 Console: https://otp.unisys.dev/admin/ (Cloudflare Access `calm-wind-aaad`, 허용 이메일은 Zero Trust → Access 제어 → 정책 `uotp-admins`에서 관리).

## 배포 (staging / production)

아래 작업은 실제 Cloudflare 계정 리소스를 만들거나 변경한다. 환경별로 D1·시크릿·도메인을 분리한다.

```bash
npx wrangler d1 create otp-service-db-staging          # 출력된 database_id를 wrangler.jsonc env.staging에 기입
npx wrangler secret put OTP_MASTER_KEY_V1 --env staging
npx wrangler secret put API_KEY_HASH_SECRET --env staging
npx wrangler secret put RECOVERY_CODE_HASH_SECRET --env staging
npm run db:migrate:staging
npm run deploy:staging
```

배포 전 확인:
- `wrangler.jsonc`의 `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `database_id`, `ratelimits.namespace_id` 자리표시자 교체
- Cloudflare Access 애플리케이션을 `/admin*` 경로에 적용 (Worker가 JWT를 다시 검증한다)
- WAF / Rate Limiting 규칙, 커스텀 도메인 라우트 설정 (`workers_dev`는 꺼져 있음)
- `API_KEY_HASH_SECRET`, `RECOVERY_CODE_HASH_SECRET`을 바꾸면 기존 API Key·복구 코드가 모두 무효가 된다. 교체 대상이 아니다.

### 암호화 키 교체

1. `wrangler secret put OTP_MASTER_KEY_V2` → `OTP_CURRENT_KEY_VERSION`을 `"2"`로 변경 후 배포
2. `POST /admin/api/maintenance/reencrypt`를 `remaining: 0`이 될 때까지 반복
3. V1 키를 안전한 곳에 백업한 뒤 `wrangler secret delete OTP_MASTER_KEY_V1` (백업 복원 시 V1이 필요할 수 있음)

## 운영 메모

- Cron: 매일 UTC 03:00. ACTIVE Credential은 삭제하지 않는다.
- D1 Time Travel로 과거 시점을 복원하면 OTP 재사용 기록과 복구 코드 사용 상태가 되돌아간다. 복원 후에는 영향 기간의 사용자에게 재등록 또는 복구 절차를 적용한다.
- 로그·오류 응답에는 Secret, OTP, 복구 코드, API Key, otpauth URI가 남지 않는다(테스트로 검증).
