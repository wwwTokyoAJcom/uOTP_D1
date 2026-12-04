# 부하 테스트 결과

## 2026-12-04 staging

| 항목 | 값 |
|---|---|
| 대상 | https://otp-staging.unisys.dev, Worker version `64db00f3-2a0e-4d05-9b52-28bc326bb504`, D1 `otp-service-db-staging` (APAC) |
| 실행 | k6 (Docker `grafana/k6`), 서울/도쿄권 로컬 PC에서 실행 |
| 설정 | `USERS=200`, `STAGE_DURATION=1m`(10→50→100 RPS), `VERIFY=1`, `VERIFY_RPS=10` |
| staging rate limit | API Key당 12000/분으로 상향 (limiter가 아닌 D1을 측정하기 위함) |

| endpoint | 요청 수 | 실패율 | avg | p95 | p99 | max |
|---|---:|---:|---:|---:|---:|---:|
| status | 8,698 | 0% | 91ms | 169ms | 397ms | 538ms |
| verify (오답) | 601 | 0% | 111ms | 194ms | 355ms | 476ms |
| health | 907 | 0% | 43ms | 107ms | 340ms | 430ms |
| 전체 | 10,206 (51 req/s 평균) | 0% | 88ms | 169ms | 394ms | 538ms |

- 모든 k6 임계값 통과, 의도치 않은 verify 성공 0건, 예상 밖 상태 코드 0건.
- 원격 동시성 검증(`scripts/concurrency-check.mjs --n 20 --regenerate`): 6/6 PASS. 동일 OTP·동일 복구 코드 20건 병렬 중 성공 각 1건.
- 측정은 단일 클라이언트 위치에서 수행했다. 100 RPS를 넘는 구간과 다른 리전 클라이언트는 측정하지 않았다.
