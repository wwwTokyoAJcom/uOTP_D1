# uOTP_D1 — TOTP 2FA API (Cloudflare Workers + D1)

Google Authenticator 호환 TOTP(RFC 6238) 2단계 인증 API와 경량 관리 Console. 단일 Worker, D1 5개 테이블.

| 문서 | 내용 |
|---|---|
| `docs/otp-d1-implementation-plan.md` | 구현계획서 (원본) |
| `docs/development-plan.md` | 개발 계획, 설계 결정(§1), 진행 상태 |
| `docs/api-contract.md` | **구현 기준 API 계약** |
| `docs/openapi.yaml` | OpenAPI 3.1 |
| `docs/integration-guide.md` | 고객 백엔드 연동 가이드 (레퍼런스 클라이언트 포함) |
| `loadtest/README.md` | k6 부하 테스트 (staging 전용) |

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
