# Google Authenticator OTP 인증 API 구현계획서

- 버전: 1.0
- 작성일: 2026-12-04
- 구성: Cloudflare Workers + D1
- 개발 방식: 단일 Worker 기반 REST API 및 경량 관리 콘솔

## 1. 목표 및 개발 범위

기존 웹사이트 및 iOS/Android 앱에서 공통으로 사용할 TOTP 기반 2단계 인증(2FA) API를 구축한다. 기존 서비스가 회원, 비밀번호, 로그인 세션을 관리하며 OTP API는 등록, 검증, 해제 및 복구를 담당한다.

Google Authenticator와 서버가 동일한 Secret 및 시간을 이용해 독립적으로 OTP를 계산하므로 Google API 호출, SMS 및 이메일 발송이 필요하지 않다. 호환 인증 앱도 사용할 수 있다.

### 범위

- 프로젝트별 API Key 발급 및 폐기, 프로젝트 단위 데이터 격리
- TOTP 등록 QR 및 수동 등록 키 제공, 최초 인증 및 활성화
- 로그인 OTP 검증, 재사용 방지, 실패 횟수 및 잠금 관리
- 복구 코드 발급·검증·재발급, OTP 해제 및 재등록
- 프로젝트별 인증 통계 및 감사 로그 조회
- Cron 기반 만료 등록 정보 및 오래된 로그 정리

### 범위 제외

PostgreSQL, Hyperdrive, Redis, KV, R2, Queues, Durable Objects, Stripe 구독 및 과금, 별도 상시 실행 서버, 자체 회원 로그인 시스템은 초기 범위에서 제외한다. 외부 고객용 유료 SaaS는 추후 확장한다.

## 2. 기술 스택

| 구분 | 기술 |
|---|---|
| API | Cloudflare Workers + Hono + TypeScript |
| DB | Cloudflare D1 (SQLite) |
| 인증 | RFC 6238 TOTP / HMAC-SHA1 / 6자리 / 30초 |
| 암호화 | Web Crypto API / AES-256-GCM |
| QR | otpauth URI / 로컬 QR 생성 라이브러리 |
| API 접근 | 프로젝트별 Bearer API Key |
| 관리 UI | React + Vite + Tailwind CSS (경량 정적 화면) |
| 관리자 보호 | Cloudflare Access 등 별도 관리자 인증 |
| 정기 작업 | Workers Cron Triggers |
| 테스트 | Vitest, Workers 테스트 환경, k6 |
| 배포 | Wrangler |

관리 UI는 동일 Worker의 정적 자산으로 제공하는 것을 초기 기본안으로 한다. 관리자 경로는 API Key 인증 경로와 분리한다.

## 3. 시스템 구성도

```mermaid
flowchart TD
    WEB[Web Application] --> BACK[기존 로그인 백엔드]
    APP[iOS / Android] --> BACK
    AUTH[Google Authenticator] -. 사용자 OTP 입력 .-> WEB
    AUTH -. 사용자 OTP 입력 .-> APP
    BACK -->|HTTPS / Project API Key| EDGE[Cloudflare WAF / Rate Limiting]
    ADMIN[운영자] --> ACCESS[관리자 인증]
    ACCESS --> EDGE
    subgraph CF[Cloudflare Workers - 단일 배포]
      API[Hono REST API]
      MGMT[관리 Console / Admin API]
      TOTP[TOTP Engine / Replay Protection]
      CRYPTO[Web Crypto / AES-GCM]
      CRON[Cron Trigger]
      API --> TOTP --> CRYPTO
      API --> DB[(Cloudflare D1)]
      TOTP --> DB
      MGMT --> DB
      CRON --> DB
    end
    EDGE --> API
    EDGE --> MGMT
    SECRET[Workers Secrets] --> CRYPTO
```

Google Authenticator와 Worker 사이의 직접 통신은 없다. 기존 로그인 백엔드가 API Key를 보유하며, 브라우저 및 앱에는 노출하지 않는다.

## 4. 인증 프로세스

### 4.1 최초 등록

```mermaid
sequenceDiagram
    participant U as 사용자 웹/앱
    participant B as 고객 백엔드
    participant W as OTP Worker
    participant D as D1
    participant A as Authenticator
    U->>B: 로그인 및 재인증
    B->>W: POST /totp/setup
    W->>D: 암호화 Secret / PENDING 저장
    W-->>B: enrollment_id / otpauth_uri / secret
    B-->>U: QR 또는 설정 키 표시
    U->>A: QR 스캔 또는 키 입력
    A-->>U: 6자리 OTP 표시
    U->>B: OTP 입력
    B->>W: POST /totp/activate
    W->>D: 조건부 활성화 및 복구 코드 저장
    W-->>B: ACTIVE / 복구 코드 원본 1회 반환
    B-->>U: 등록 완료
```

- Secret은 20바이트 암호학적 난수를 Base32로 인코딩한다.
- 등록 유효기간은 10분, 만료 시 새 등록을 시작한다.
- 활성화 시 검증된 time step도 소비하여 즉시 재사용하지 못하게 한다.
- 활성 Credential은 `/setup`으로 덮어쓰지 않는다.
- 단순 5개 테이블 구조를 유지하기 위해 재등록은 기존 OTP 또는 안전한 복구 절차로 승인한 뒤 기존 Credential을 폐기하고 새로 등록한다. 재등록이 완료되기 전에는 고객 백엔드가 MFA 요구를 해제하지 않으며, 복구 가능한 별도 절차를 제공한다.
- 동일 모바일 기기에서는 수동 키 복사를 기본 제공한다. Authenticator 앱 직접 열기는 OS 및 앱 지원 여부에 따라 선택 구현한다.

URI 예시 (실제 값은 한 줄, issuer 및 계정명은 URL 인코딩):

```text
otpauth://totp/MyService:user%40example.com?secret=BASE32_SECRET&issuer=MyService&algorithm=SHA1&digits=6&period=30
```

### 4.2 로그인 검증

```mermaid
sequenceDiagram
    participant U as 웹/앱
    participant B as 기존 로그인 백엔드
    participant W as OTP Worker
    participant D as D1
    U->>B: ID / Password
    B->>W: POST /totp/status
    W-->>B: ACTIVE
    B-->>U: 임시 MFA Challenge (5분)
    U->>B: OTP 6자리
    B->>B: Challenge 소유자 / 만료 / 미사용 확인
    B->>W: POST /totp/verify
    W->>D: Credential 조회 및 조건부 상태 갱신
    W-->>B: verified / user_id / challenge_id
    B->>B: Challenge 원자적 소비
    B-->>U: Access Token / Refresh Token
```

Challenge 저장 및 일회성 소비는 고객 백엔드의 책임이다. OTP API는 Challenge ID를 상관관계 식별자로 반환할 뿐 자체 Challenge를 발급하거나 검증하지 않는다. OTP 성공 전 정식 세션 발급 금지. API 장애, DB 오류 및 상태 확인 실패는 OTP 미등록으로 해석하지 않고 안전하게 실패 처리한다. 고객 서비스는 기존 MFA 등록 상태도 유지해 해제·초기화 시 인증 우회를 방지한다.

## 5. REST API 명세

Base URL 예시: `https://otp.unisys.dev/v1`

### 5.1 프로젝트 인증 API

모든 API는 `Authorization: Bearer sk_project_...` 헤더를 사용한다. 프로젝트 ID는 Key로 결정하며 요청 Body에서 신뢰하지 않는다.

| Method | Endpoint | 요청 필드 | 기능 |
|---|---|---|---|
| POST | /totp/setup | user_id, account_name | 등록 생성 |
| POST | /totp/activate | user_id, enrollment_id, code | 최초 검증 및 활성화 |
| POST | /totp/status | user_id | 등록 상태 조회 |
| POST | /totp/verify | user_id, challenge_id, code | 로그인 검증 |
| POST | /totp/disable | user_id, code 또는 recovery_code | OTP 해제 |
| POST | /totp/reset | user_id, code 또는 recovery_code | 재등록 시작 |
| POST | /recovery/verify | user_id, challenge_id, recovery_code | 복구 인증 |
| POST | /recovery/regenerate | user_id, code | 복구 코드 재발급 |

해제·재등록·복구 코드 재발급에는 고객 백엔드의 비밀번호 재인증 및 기존 OTP 또는 안전한 계정 복구 승인 절차가 선행되어야 한다. 관리 API로 인증을 우회하는 기능은 기본 제공하지 않는다.

### 5.2 관리 API

별도 관리자 인증 및 프로젝트 접근 권한을 적용한다.

| Method | Endpoint | 기능 |
|---|---|---|
| POST | /projects | 프로젝트 생성 |
| GET | /projects | 프로젝트 목록 |
| PATCH | /projects/:id | 설정 및 상태 수정 |
| POST | /projects/:id/keys | API Key 발급 |
| DELETE | /projects/:id/keys/:keyId | Key 폐기 |
| GET | /projects/:id/stats | 기간별 인증 통계 |
| GET | /projects/:id/logs | 페이지 단위 인증 로그 |
| GET | /health | 서비스 상태 (민감 정보 제외) |

### 5.3 요청 및 응답 예시

등록 요청:

```http
POST /v1/totp/setup
Authorization: Bearer sk_project_xxxxx
Content-Type: application/json
```

```json
{"user_id":"100023","account_name":"user@example.com"}
```

```json
{
  "success": true,
  "data": {
    "enrollment_id": "enr_a81b2c",
    "secret": "BASE32_SECRET",
    "otpauth_uri": "otpauth://totp/...",
    "expires_in": 600,
    "status": "PENDING"
  }
}
```

활성화 요청:

```json
{"user_id":"100023","enrollment_id":"enr_a81b2c","code":"284916"}
```

검증 요청 (`POST /v1/totp/verify`):

```json
{"user_id":"100023","challenge_id":"mfa_97a3bc","code":"284916"}
```

검증 응답:

```json
{
  "success": true,
  "data": {
    "verified": true,
    "user_id": "100023",
    "challenge_id": "mfa_97a3bc",
    "method": "TOTP"
  }
}
```

오류 응답:

```json
{"success":false,"error":{"code":"INVALID_OTP","message":"Authentication failed"}}
```

| HTTP | 오류 코드 예시 |
|---|---|
| 400 | INVALID_REQUEST |
| 401 | INVALID_API_KEY |
| 403 | PROJECT_DISABLED, FORBIDDEN |
| 404 | CREDENTIAL_NOT_FOUND |
| 409 | ALREADY_ACTIVE, STATE_CONFLICT |
| 410 | ENROLLMENT_EXPIRED |
| 422 | INVALID_OTP (재사용도 동일 오류로 응답 가능) |
| 429 | RATE_LIMITED, ACCOUNT_LOCKED |
| 503 | SERVICE_UNAVAILABLE |

OTP는 숫자가 아닌 6자리 문자열로 검증한다(선행 0 보존). 모든 인증 응답에 `Cache-Control: no-store` 적용. 오류 메시지에 Secret 및 내부 SQL을 포함하지 않는다.

## 6. D1 데이터베이스 설계

총 5개 테이블을 사용한다. 모든 시간값은 UTC Unix epoch 초 단위 INTEGER를 사용한다.

```mermaid
erDiagram
    projects ||--o{ project_api_keys : issues
    projects ||--o{ totp_credentials : contains
    projects ||--o{ auth_logs : records
    totp_credentials ||--o{ recovery_codes : owns
    projects {
        TEXT id PK
        TEXT name
        TEXT issuer
        TEXT status
    }
    project_api_keys {
        TEXT id PK
        TEXT project_id FK
        TEXT key_hash
        INTEGER revoked_at
    }
    totp_credentials {
        TEXT id PK
        TEXT project_id FK
        TEXT user_id
        TEXT encrypted_secret
        INTEGER last_used_step
        INTEGER version
        TEXT status
    }
    recovery_codes {
        TEXT id PK
        TEXT credential_id FK
        TEXT code_hash
        INTEGER used_at
    }
    auth_logs {
        TEXT id PK
        TEXT project_id FK
        TEXT user_id
        TEXT event
        INTEGER created_at
    }
```

### 6.1 초기 마이그레이션 SQL

```sql
CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    issuer TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE','DISABLED')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE project_api_keys (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    key_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    revoked_at INTEGER
);
CREATE INDEX idx_keys_project ON project_api_keys(project_id);

CREATE TABLE totp_credentials (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    user_id TEXT NOT NULL,
    encrypted_secret TEXT NOT NULL,
    encryption_iv TEXT NOT NULL,
    key_version INTEGER NOT NULL DEFAULT 1,
    algorithm TEXT NOT NULL DEFAULT 'SHA1',
    digits INTEGER NOT NULL DEFAULT 6,
    period INTEGER NOT NULL DEFAULT 30,
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING','ACTIVE','DISABLED')),
    last_used_step INTEGER NOT NULL DEFAULT -1,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    pending_expires_at INTEGER,
    activated_at INTEGER,
    last_verified_at INTEGER,
    UNIQUE(project_id, user_id)
);
CREATE INDEX idx_credentials_pending
    ON totp_credentials(status, pending_expires_at);

CREATE TABLE recovery_codes (
    id TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL
        REFERENCES totp_credentials(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER,
    UNIQUE(credential_id, code_hash)
);

CREATE TABLE auth_logs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    user_id TEXT,
    event TEXT NOT NULL,
    result TEXT NOT NULL,
    challenge_id TEXT,
    request_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX idx_logs_project_time ON auth_logs(project_id, created_at);
CREATE INDEX idx_logs_expiry ON auth_logs(created_at);
```

- `totp_credentials.id`를 enrollment_id로 사용한다. 새 등록에는 새 ID를 발급한다.
- 모든 조회 및 상태 변경에는 프로젝트 조건을 적용한다. 복구 코드에는 Credential과 프로젝트를 JOIN 또는 EXISTS로 확인한다.
- API Key 원본은 발급 시에만 노출하고 해시 또는 별도 키를 사용하는 HMAC으로 저장한다.
- D1 읽기 복제본을 사용하더라도 인증·키 폐기 확인은 최신 상태를 읽도록 primary를 사용한다. MVP에서는 읽기 복제를 도입하지 않는다.
- 모든 SQL은 prepared statement 및 bind를 사용한다.

## 7. TOTP 엔진 및 동시성

```typescript
const config = {
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  window: 1,
  secretLength: 20,
};
```

### 7.1 검증 절차

1. API Key 및 프로젝트 활성 상태 확인.
2. 입력 형식 및 사용자별 잠금 확인.
3. Credential 조회 후 Secret 복호화.
4. 서버 Unix 시간 기준 현재 step 및 앞뒤 1개 step의 TOTP 계산.
5. 일치하는 step을 찾고 비교 및 재사용 여부 확인.
6. 조건부 UPDATE로 step 소비. 변경 행 수가 1일 때만 성공.
7. 감사 로그 기록 및 응답.

현재 구간을 우선 검증하고 이후 인접 구간을 확인한다. 허용 시간 범위는 초기 설정값이며 필요 시 축소한다. 미래 step을 사용하면 그 이전 step은 이후 거부된다.

```sql
UPDATE totp_credentials
SET last_used_step = ?1,
    last_verified_at = ?2,
    updated_at = ?2,
    failed_attempts = 0,
    locked_until = NULL,
    version = version + 1
WHERE id = ?3
  AND project_id = ?4
  AND user_id = ?5
  AND status = 'ACTIVE'
  AND version = ?6
  AND last_used_step < ?1
  AND (locked_until IS NULL OR locked_until <= ?2);
```

```typescript
const result = await env.DB.prepare(consumeSql)
  .bind(step, now, credential.id, projectId, userId, credential.version)
  .run();
const verified = result.meta.changes === 1;
```

동시 변경 충돌은 최신 상태를 재조회해 제한적으로 재검증하거나 안전하게 실패 처리한다. 동일 OTP 성공을 자동 재시도하여 새 로그인 성공으로 만들지 않는다. 응답 유실 시 다음 OTP 또는 안전한 고객 백엔드 복구 흐름을 사용한다.

### 7.2 실패 횟수 및 잠금

- 실패 카운터는 사용자별로 원자적 SQL 증가 처리하며 Challenge 재발급으로 초기화되지 않는다.
- 5회 실패 시 5분 잠금. 잠금 중 요청은 잠금 시간을 무한 연장하지 않는다.
- 잠금 만료 후 최초 실패는 새 실패 구간으로 계산한다.
- 등록 확인, 복구 코드, 해제 등 모든 코드 검증 경로에 제한 적용.
- 상태 또는 버전 변경과 경쟁할 경우 이전 Secret 검증 결과로 새 Credential을 변경하지 않는다.

### 7.3 다중 쓰기 및 복구 코드

D1의 `batch()`를 이용하여 원자적 다중 쓰기를 구현하되, 조건부 UPDATE가 0행을 변경해도 자동 롤백되지 않는다는 점을 고려한다. 후속 INSERT/UPDATE는 해당 요청에 의한 성공 상태를 확인하는 조건으로 연결해야 한다. 예를 들어 요청별 고유 `request_id`를 성공 기록과 연결하는 보조 필드를 추가하거나, 연속 SQL의 `changes()` 의존성을 실제 D1에서 검증한다. 이는 상세 구현 단계의 필수 검증 항목이다.

- 활성화와 복구 코드 발급, 코드 소비와 인증 기록, 해제 및 재발급을 일관성 있게 처리한다.
- 복구 코드는 암호학적으로 안전한 충분한 엔트로피(예: 128bit)를 사용해 10개 생성한다.
- `used_at IS NULL` 조건을 만족하는 단 하나의 코드만 소비한다.
- 재발급 시 기존 복구 코드 전체 폐기. 원본은 발급 순간 한 번만 반환한다.
- 감사 로그 기록 실패 시 인증 성공 응답을 반환하지 않는 정책을 적용한다. 이미 OTP가 소비되었다면 다음 구간에서 재시도하도록 한다. 정확한 원자성 및 응답 유실 정책을 통합 테스트한다.

## 8. 보안 정책

| 항목 | 초기값 및 정책 |
|---|---|
| Secret | 160bit CSPRNG (`crypto.getRandomValues`) |
| 저장 암호화 | AES-256-GCM / 새 96bit IV |
| 암호화 키 | Workers Secrets / key_version 관리 |
| AAD | project_id + user_id + credential_id를 명확한 형식으로 인코딩 |
| API Key | 256bit 난수, 해시 또는 HMAC 저장 |
| 복구 코드 | 별도 HMAC 키 사용, 일회성 |
| 실패 제한 | 사용자별 5회 / 5분 잠금 |
| 등록 만료 | 10분 |
| 로그인 Challenge | 5분, 고객 백엔드에서 일회성 소비 |
| 로그 보관 | 30일 |
| 네트워크 | HTTPS, WAF, Rate Limiting |
| 캐시 | no-store, 인증 상태 캐시 금지 |

- Secret, OTP, 복구 코드, API Key 및 QR URI 원본을 애플리케이션 로그, 오류 추적, 분석 이벤트에 기록하지 않는다.
- QR 이미지는 외부 QR 서비스에 전송하지 않고 자체 UI 또는 Worker에서 생성한다.
- 관리자도 Secret을 조회할 수 없다. 관리 권한은 프로젝트 API Key와 별도로 검증한다.
- 암호화 키 교체 시 기존 키로 복호화하고 신규 키/IV로 재암호화한다. 백업 복구에 필요한 키 버전은 안전하게 보관한다.
- Cloudflare Rate Limiting은 1차 공격 차단 수단이며 D1의 원자적 사용자 카운터를 대체하지 않는다.
- TOTP는 실시간 피싱을 완전히 차단하지 않는다. Passkey는 추후 검토한다.

## 9. 경량 관리 Console

| 화면 | 기능 |
|---|---|
| Dashboard | 프로젝트 수, 활성 사용자 수, 인증 요청, 성공률 |
| Projects | 프로젝트 생성/수정/비활성화 |
| API Keys | 발급, 폐기, 만료일, 키 교체 |
| Users | 프로젝트별 OTP 등록 상태 조회 |
| Logs | 성공/실패, 시간 및 사용자 필터, 페이지네이션 |

초기에는 별도 조직/구독/회원 테이블 없이 운영자용 Console만 제공한다. 통계 조회는 기간을 제한하고 인덱스를 활용한다. 조회 부하가 증가하면 집계 테이블을 추가 검토한다.

## 10. 디렉터리 구조

```text
otp-service/
├── src/
│   ├── index.ts
│   ├── config.ts
│   ├── types.ts
│   ├── routes/
│   │   ├── totp.ts
│   │   ├── recovery.ts
│   │   ├── projects.ts
│   │   └── health.ts
│   ├── services/
│   │   ├── totp.service.ts
│   │   ├── crypto.service.ts
│   │   ├── recovery.service.ts
│   │   ├── project.service.ts
│   │   └── audit.service.ts
│   ├── repositories/
│   ├── middleware/
│   │   ├── api-key.ts
│   │   ├── rate-limit.ts
│   │   ├── admin-auth.ts
│   │   └── error-handler.ts
│   ├── utils/
│   └── scheduled.ts
├── migrations/
│   └── 0001_initial.sql
├── dashboard/
├── tests/
│   ├── totp.test.ts
│   ├── crypto.test.ts
│   ├── concurrency.test.ts
│   └── security.test.ts
├── wrangler.jsonc
├── package.json
└── README.md
```

## 11. 배포 계획

`wrangler.jsonc` 예시 (DB ID 및 정적 자산 경로는 실제 환경에 맞게 수정):

```jsonc
{
  "name": "otp-service",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-04",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "otp-service-db",
      "database_id": "YOUR_DATABASE_ID"
    }
  ],
  "triggers": { "crons": ["0 3 * * *"] },
  "observability": { "enabled": true }
}
```

```bash
npm create cloudflare@latest otp-service
cd otp-service
npm install hono
npx wrangler d1 create otp-service-db
# wrangler.jsonc에 실제 database_id 설정
npx wrangler secret put OTP_MASTER_KEY_V1
npx wrangler secret put API_KEY_HASH_SECRET
npx wrangler secret put RECOVERY_CODE_HASH_SECRET
npx wrangler d1 migrations apply otp-service-db --local
npx wrangler d1 migrations apply otp-service-db --remote
npx wrangler deploy
```

- Master Key는 32바이트 난수를 안전하게 생성해 Base64 등으로 등록한다.
- 개발/스테이징/운영의 D1, 키, 도메인을 분리한다.
- 배포 전 관리자 인증, WAF, 정적 자산 라우팅을 설정한다.
- Cron은 매일 UTC 03:00 (JST 12:00)에 만료 PENDING 정보와 30일 초과 로그를 제한된 배치 단위로 정리한다.
- 활성 Credential은 Cron으로 삭제하지 않는다. D1 복구 기능 및 암호화 키 복구 절차를 검증한다. 과거 백업 복원 시 OTP 재사용 및 복구 코드 사용 상태가 되돌아갈 수 있으므로 인증 중단 후 재등록/복구 정책을 적용한다.

## 12. 운영 비용 및 성능

첨부 원문의 요금 수치는 참고값이며 이번 문서 작성 시 최신 요금표를 별도 검증하지 않았다. 배포 전 공식 가격 및 한도를 확인한다.

| 항목 | Free (원문 기준) | Paid (원문 기준) |
|---|---:|---:|
| Workers 요청 | 100,000건/일 | 10,000,000건/월 포함 |
| D1 읽기 | 5,000,000행/일 | 25,000,000,000행/월 포함 |
| D1 쓰기 | 100,000행/일 | 50,000,000행/월 포함 |
| D1 저장 | 총 5GB | 최초 5GB 포함 |
| 기본 비용 | $0 | $5/월부터 |

하루 OTP 검증 10,000건, 검증당 쓰기 5행 가정 시 일 50,000행, 월 1,500,000행(30일)이다. 인덱스 갱신, 상태 조회, 등록, 관리 화면, Cron, CPU 및 저장 초과 비용은 별도로 계산한다. 실제 D1 과금 행 수는 측정값을 사용한다.

D1은 단일 DB 내 쿼리 처리량이 제한되므로 대규모 인증 집중 시 부하 테스트가 필수이다. 초기 목표는 10/50/100 RPS 단계별 검증으로 설정하며 보장 성능은 아니다. p50/p95/p99, 오류율, D1 지연 및 잠금·중복 성공 여부를 기록한다. 병목 확인 시 프로젝트별 D1 분리 또는 PostgreSQL 이전을 검토한다. 상용 운영은 Paid 플랜을 권장한다.

## 13. 개발 일정 및 체크리스트

1인 개발 및 AI 코딩 도구 활용을 전제로 한 예상 일정이다.

| 일차 | 작업 | 완료 기준 |
|---|---|---|
| 1일 | Worker, D1, 마이그레이션 | 로컬/원격 DB 연결 및 프로젝트 생성 |
| 2일 | TOTP, 암호화, API Key | 표준 테스트 벡터 및 암복호화 통과 |
| 3일 | 등록, 활성화, 상태, 검증 API | Authenticator 실제 등록 및 로그인 성공 |
| 4일 | 재사용 방지, 잠금, 복구, 해제 | 동시성 및 보안 테스트 통과 |
| 5일 | 경량 관리자 Console | 프로젝트/Key/통계/로그 관리 |
| 6일 | 웹/앱 연동, API 문서 | 기존 백엔드와 로그인 흐름 완성 |
| 7일 | 부하 및 장애 테스트, 배포 | 운영 배포 체크리스트 통과 |

### 출시 전 필수 확인

- [ ] RFC 6238 공식 테스트 벡터 및 6자리 변환 검증
- [ ] Google Authenticator 실제 QR 등록 및 수동 키 등록
- [ ] 이전/현재/다음 step과 만료 구간, 선행 0 처리
- [ ] 활성화 OTP 재사용 거부
- [ ] 동일 OTP 동시 요청 중 최대 1건만 성공
- [ ] 동일 복구 코드 동시 요청 중 최대 1건만 성공
- [ ] 등록/활성화/재등록/해제 경합 및 실패 카운터 경쟁 검증
- [ ] D1 batch 조건부 변경 0행일 때 후속 작업 미실행 검증
- [ ] 다른 프로젝트 ID 및 사용자 ID로 접근 불가
- [ ] API Key 폐기 후 신규 요청 차단
- [ ] 관리자 인증 및 프로젝트 권한 검증
- [ ] Challenge 만료/중복 소비/로그인 세션 우회 방지 (고객 백엔드)
- [ ] Secret, API Key, 복구 코드 및 QR URI 로그 노출 없음
- [ ] 암호화 키 교체 및 복구 테스트
- [ ] D1 장애, 과부하, 응답 유실 시 fail-closed
- [ ] Cron 정리 및 백업 복구 테스트
- [ ] 실제 서비스 목표 요청량에서 부하 테스트

기본 API MVP 1~2일, 전체 기능 및 연동 약 7일, 안정화 포함 7~14일을 예상한다. 실제 보안 검토 및 부하 테스트 결과에 따라 조정한다.

## 14. 최종 결정 및 참고 자료

최종 구성은 **Cloudflare Workers + D1 + Google Authenticator**이다. 단일 Worker와 5개 테이블을 기본으로 하여 인프라 및 운영 복잡도를 최소화한다.

첨부 원문에서 D1 설계를 채택하고 후반 PostgreSQL 비교 및 권장 설계는 제외했다. 원문에 없던 전체 초기 SQL, 오류 규약, 관리자 인증 방식, 재등록 실패 정책, 동시성 및 백업 검증 항목은 구현을 위한 보완 제안이다. 별도의 SaaS 과금 기능은 포함하지 않았다. 이 문서는 구현계획서이며 실제 코드 실행 및 부하 검증은 수행하지 않았다.

참고 문서 (구현 전 최신 내용 확인):

- RFC 6238: https://www.rfc-editor.org/rfc/rfc6238
- Google Authenticator Key URI: https://github.com/google/google-authenticator/wiki/Key-Uri-Format
- Workers Web Crypto: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- D1 Worker API: https://developers.cloudflare.com/d1/worker-api/
- D1 가격: https://developers.cloudflare.com/d1/platform/pricing/
- D1 한도: https://developers.cloudflare.com/d1/platform/limits/
- Workers 가격: https://developers.cloudflare.com/workers/platform/pricing/
