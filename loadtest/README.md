# uOTP 부하 테스트 (k6)

`k6-verify.js`는 개발 계획 M6.4(10/50/100 RPS 단계 검증)용 스크립트다. **staging 전용이며 production에는 절대 실행하지 않는다.**
스크립트는 `BASE_URL` 호스트에 `prod`가 들어 있으면 시작 단계에서 중단한다(`ALLOW_PROD=i-know`로 우회 가능하지만 쓰지 않는다).

## 사전 준비

1. staging에 **부하 테스트 전용 프로젝트**를 만들고 그 프로젝트의 API Key를 발급한다. 실제 고객 프로젝트의 Key를 쓰지 않는다.
2. staging 앞단의 WAF / Rate Limiting 규칙이 부하 테스트 IP를 막는지 확인한다. 막힌다면 결과는 서비스가 아니라 Rate Limiter를 측정한 것이 된다(`rate_limited` 카운터로 확인 가능).
3. k6 설치: <https://grafana.com/docs/k6/latest/set-up/install-k6/>

## 실행

```bash
# 기본: status + health 처리량 (읽기 전용) 10 -> 50 -> 100 RPS, 단계별 2분
k6 run \
  -e BASE_URL=https://otp-staging.example.com \
  -e API_KEY="$UOTP_STAGING_LOADTEST_KEY" \
  -e USERS=1000 \
  loadtest/k6-verify.js

# 선택: 오답 verify 시나리오 추가 (쓰기 경로 + 잠금 경로 측정)
k6 run -e BASE_URL=... -e API_KEY=... -e VERIFY=1 -e VERIFY_RPS=10 loadtest/k6-verify.js

# 결과를 JSON으로 남기기
k6 run --summary-export=loadtest/result-$(date +%Y%m%d-%H%M).json -e BASE_URL=... -e API_KEY=... loadtest/k6-verify.js
```

API Key는 셸 히스토리에 남지 않도록 환경변수나 시크릿 매니저에서 주입한다. 결과 JSON에는 Key가 포함되지 않지만, 커밋 전 한 번 확인한다.

| 환경변수 | 기본값 | 설명 |
|---|---|---|
| `BASE_URL` | (필수) | staging Worker URL |
| `API_KEY` | (필수) | 부하 테스트 전용 프로젝트 Key |
| `USERS` | `1000` | 합성 사용자 수. `loadtest-0` ~ `loadtest-(USERS-1)` |
| `STAGE_DURATION` | `2m` | 각 RPS 단계 길이 (`90s`, `2m`, `1h` 형식) |
| `STATUS_RATIO` | `0.9` | throughput 요청 중 status 비율 (나머지는 health) |
| `VERIFY` | 미설정 | `1`이면 오답 verify 시나리오 활성화 |
| `VERIFY_RPS` | `10` | verify 시나리오 도착률 |

## 시나리오

- `throughput_10` → `throughput_50` → `throughput_100`: `constant-arrival-rate` 단계를 순서대로 실행한다(단계 사이 10초 간격). `/v1/totp/status`(D1 읽기)와 `/v1/health`(D1 없음)를 섞는다. 데이터를 바꾸지 않는다.
- `verify_wrong`(opt-in): `/v1/totp/verify`에 고정 오답 `000000`을 보낸다. 사용자 ID는 항상 `loadtest-<n>` 형식이며 다른 ID는 만들 수 없다.
  - `loadtest-*` 사용자가 등록되어 있지 않으면 `404 CREDENTIAL_NOT_FOUND`(조회 경로만 측정).
  - 등록되어 있으면 5회 오답 후 300초 동안 잠기고 이후 `429 ACCOUNT_LOCKED`를 받는다. **이 잠금은 예상된 결과다.** 잠금 이후 요청은 코드 검증 없이 거절되므로 쓰기 경로 부하는 처음 몇 건에만 걸린다.
  - 404/422/429(`ACCOUNT_LOCKED`)는 정상 응답으로 집계한다. `200`이 한 건이라도 나오면 `verify_success` 임계값이 실패한다.
- `setup()`은 health 1회와 `loadtest-0` status 1회만 호출한다. 아무것도 생성·수정·삭제하지 않는다.

모든 요청은 `endpoint` 태그(`status` / `health` / `verify`)를, throughput 요청은 `stage` 태그(`10rps` / `50rps` / `100rps`)를 가진다.

## 임계값 (초기값)

| 메트릭 | 기준 |
|---|---|
| `http_req_duration{endpoint:status}` | p95 < 300ms, p99 < 800ms |
| `http_req_duration{endpoint:health}` | p95 < 150ms, p99 < 400ms |
| `http_req_duration{endpoint:verify}` | p95 < 500ms, p99 < 1200ms (VERIFY=1) |
| `http_req_failed{endpoint:*}` | < 1% |
| `unexpected_status` | < 1% (`RATE_LIMITED` 429, 5xx 포함) |
| `verify_success` | == 0 |

임계값은 측정 전 가정치다. 첫 기준선 측정 후 실제 목표치로 조정하고 조정 이유를 기록한다.

## 기록할 항목

결과는 단계(10/50/100 RPS)별로 남기고, k6 요약 JSON은 `loadtest/result-<env>-<YYYYMMDD>.json`으로 저장한다.

- 실행 일시, 대상 환경·Worker 버전(배포 ID), k6 버전, 실행 위치(리전), `USERS`, `STAGE_DURATION`
- 엔드포인트·단계별 **p50 / p95 / p99**, 처리량(실제 달성 RPS), `dropped_iterations`
- **오류율**: `http_req_failed`, `unexpected_status`, 상태 코드별 건수(특히 503, 429 `RATE_LIMITED`)
- **D1 지연**: Cloudflare 대시보드의 D1 Metrics(쿼리 지연, 읽기/쓰기 행 수)와 Workers Observability의 요청 시간. k6는 Worker 내부의 D1 시간을 볼 수 없으므로 대시보드 값을 같은 시간 구간으로 옮겨 적는다.
- **중복 성공 = 0**: `verify_success == 0`. 같은 OTP·복구 코드의 동시 성공 여부는 k6가 아니라 `scripts/concurrency-check.mjs`로 확인하고 그 결과(PASS/FAIL 표)를 함께 첨부한다.
- 잠금 관련: `VERIFY=1` 실행 시 429 `ACCOUNT_LOCKED` 비율
- 병목 판단과 후속 조치(예: 프로젝트별 D1 분리 검토 여부)

## 동시성 검증 (k6와 별개)

```bash
BASE_URL=https://otp-staging.example.com API_KEY="$UOTP_STAGING_LOADTEST_KEY" node scripts/concurrency-check.mjs --n 20
node scripts/concurrency-check.mjs --self-test   # 네트워크 없이 TOTP 구현 자체 검증
```

실행마다 `cc-<runId>-*` 사용자 3명을 새로 만들고, 잠기거나 코드가 소비된 상태로 남긴다. staging 데이터에만 쓴다.
