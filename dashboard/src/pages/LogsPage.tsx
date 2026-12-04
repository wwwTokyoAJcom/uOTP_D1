import { useId, useState, type FormEvent } from 'react';
import {
  api,
  AUTH_EVENTS,
  AUTH_RESULTS,
  ApiError,
  type AuthEvent,
  type AuthResult,
  type Stats,
} from '../api';
import { LoadMore } from '../components/LoadMore';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Table,
  Time,
  inputClass,
  tdClass,
  thClass,
} from '../components/ui';
import {
  dateInputToEndEpoch,
  dateInputToStartEpoch,
  formatNumber,
  formatPercent,
  nowEpoch,
} from '../format';
import { usePaged, useQuery } from '../hooks';

const PAGE_SIZE = 50;
const STATS_MAX_DAYS = 90;
const DAY = 86_400;
const USER_ID_PATTERN = '[A-Za-z0-9._:@\\-]{1,128}';

type Filters = {
  userId: string;
  event: AuthEvent | '';
  result: AuthResult | '';
  from: string; // yyyy-mm-dd (local)
  to: string;
};

const EMPTY: Filters = { userId: '', event: '', result: '', from: '', to: '' };

export function LogsPage({ projectId }: { projectId: string }) {
  const id = useId();
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);

  const fromEpoch = filters.from ? dateInputToStartEpoch(filters.from) ?? undefined : undefined;
  const toEpoch = filters.to ? dateInputToEndEpoch(filters.to) ?? undefined : undefined;
  const filterKey = `${projectId}:${filters.userId}:${filters.event}:${filters.result}:${fromEpoch ?? ''}:${toEpoch ?? ''}`;

  const logs = usePaged(
    (cursor, signal) =>
      api.logs(
        projectId,
        {
          limit: PAGE_SIZE,
          cursor,
          user_id: filters.userId || undefined,
          event: filters.event || undefined,
          result: filters.result || undefined,
          from: fromEpoch,
          to: toEpoch,
        },
        signal,
      ),
    `logs:${filterKey}`,
  );

  const statsKey = `stats:${projectId}:${fromEpoch ?? ''}:${toEpoch ?? ''}`;
  const stats = useQuery((signal) => {
    // The server caps the stats window at 90 days; check locally to give a clearer message.
    const effectiveTo = toEpoch ?? nowEpoch();
    if (fromEpoch !== undefined && effectiveTo - fromEpoch > STATS_MAX_DAYS * DAY) {
      return Promise.reject(
        new ApiError(
          'CLIENT_RANGE_TOO_LONG',
          `통계는 최대 ${STATS_MAX_DAYS}일 구간만 조회할 수 있습니다. 기간을 줄이세요.`,
          0,
          null,
        ),
      );
    }
    return api.stats(projectId, { from: fromEpoch, to: toEpoch }, signal);
  }, statsKey);

  const apply = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (draft.from && draft.to && draft.from > draft.to) {
      setFormError('시작일이 종료일보다 늦습니다.');
      return;
    }
    setFormError(null);
    setFilters({ ...draft, userId: draft.userId.trim() });
  };
  const reset = () => {
    setFormError(null);
    setDraft(EMPTY);
    setFilters(EMPTY);
  };

  const filtered =
    filters.userId !== '' || filters.event !== '' || filters.result !== '' || filters.from !== '' || filters.to !== '';

  return (
    <section className="space-y-6">
      <div>
        <PageHeader
          title="Logs"
          actions={
            <Button
              onClick={() => {
                logs.reload();
                stats.reload();
              }}
              disabled={logs.loading}
            >
              새로고침
            </Button>
          }
        />

        <form
          onSubmit={apply}
          role="search"
          aria-label="로그 필터"
          className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3"
        >
          <div className="w-56">
            <Field label="user_id" htmlFor={`${id}-uid`}>
              <input
                id={`${id}-uid`}
                className={`${inputClass} font-mono`}
                value={draft.userId}
                onChange={(e) => setDraft({ ...draft, userId: e.target.value })}
                pattern={USER_ID_PATTERN}
                title="영문, 숫자, . _ : @ - 만 사용 (최대 128자)"
                maxLength={128}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </div>
          <div className="w-48">
            <Field label="이벤트" htmlFor={`${id}-event`}>
              <select
                id={`${id}-event`}
                className={inputClass}
                value={draft.event}
                onChange={(e) => setDraft({ ...draft, event: e.target.value as Filters['event'] })}
              >
                <option value="">전체</option>
                {AUTH_EVENTS.map((ev) => (
                  <option key={ev} value={ev}>{ev}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-32">
            <Field label="결과" htmlFor={`${id}-result`}>
              <select
                id={`${id}-result`}
                className={inputClass}
                value={draft.result}
                onChange={(e) => setDraft({ ...draft, result: e.target.value as Filters['result'] })}
              >
                <option value="">전체</option>
                {AUTH_RESULTS.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="w-40">
            <Field label="시작일" htmlFor={`${id}-from`}>
              <input
                id={`${id}-from`}
                type="date"
                className={inputClass}
                value={draft.from}
                max={draft.to || undefined}
                onChange={(e) => setDraft({ ...draft, from: e.target.value })}
              />
            </Field>
          </div>
          <div className="w-40">
            <Field label="종료일" htmlFor={`${id}-to`}>
              <input
                id={`${id}-to`}
                type="date"
                className={inputClass}
                value={draft.to}
                min={draft.from || undefined}
                onChange={(e) => setDraft({ ...draft, to: e.target.value })}
              />
            </Field>
          </div>
          <Button type="submit" variant="primary">조회</Button>
          <Button onClick={reset}>초기화</Button>
          <p className="basis-full text-xs text-slate-500">
            날짜는 브라우저 로컬 시간 기준(시작일 00:00:00 ~ 종료일 23:59:59)입니다. 기간을 비우면 로그는
            전체, 통계는 최근 7일을 조회합니다.
          </p>
          {formError ? (
            <p role="alert" className="basis-full text-sm text-red-700">{formError}</p>
          ) : null}
        </form>
      </div>

      <StatsPanel stats={stats.data} error={stats.error} onRetry={stats.reload} />

      <div>
        <h2 className="mb-3 text-base font-semibold text-slate-900">인증 로그</h2>
        {logs.loading ? (
          <LoadingState />
        ) : logs.error && !logs.loaded ? (
          <ErrorState error={logs.error} onRetry={logs.reload} />
        ) : logs.items.length === 0 ? (
          <EmptyState title={filtered ? '조건에 맞는 로그가 없습니다.' : '아직 기록된 로그가 없습니다.'} />
        ) : (
          <>
            <Table caption="인증 로그">
              <thead className="bg-slate-50">
                <tr>
                  <th scope="col" className={thClass}>시간</th>
                  <th scope="col" className={thClass}>user_id</th>
                  <th scope="col" className={thClass}>이벤트</th>
                  <th scope="col" className={thClass}>결과</th>
                  <th scope="col" className={thClass}>오류 코드</th>
                  <th scope="col" className={thClass}>challenge_id</th>
                  <th scope="col" className={thClass}>request_id</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.items.map((l) => (
                  <tr key={l.id}>
                    <td className={tdClass}><Time value={l.created_at} /></td>
                    <td className={`${tdClass} font-mono break-all`}>
                      {l.user_id ?? <span className="text-slate-400">—</span>}
                    </td>
                    <td className={`${tdClass} font-mono text-xs`}>{l.event}</td>
                    <td className={tdClass}>
                      {l.result === 'SUCCESS' ? (
                        <Badge tone="green">SUCCESS</Badge>
                      ) : (
                        <Badge tone="red">FAIL</Badge>
                      )}
                    </td>
                    <td className={`${tdClass} font-mono text-xs`}>
                      {l.error_code ?? <span className="text-slate-400">—</span>}
                    </td>
                    <td className={`${tdClass} font-mono text-xs break-all`}>
                      {l.challenge_id ?? <span className="text-slate-400">—</span>}
                    </td>
                    <td className={`${tdClass} font-mono text-xs break-all`}>{l.request_id}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <LoadMore state={logs} count={logs.items.length} />
          </>
        )}
      </div>
    </section>
  );
}

function StatsPanel({
  stats,
  error,
  onRetry,
}: {
  stats: Stats | null;
  error: ApiError | null;
  onRetry: () => void;
}) {
  return (
    <section aria-labelledby="stats-title" className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="stats-title" className="text-base font-semibold text-slate-900">기간 통계</h2>
        {stats ? (
          <p className="text-xs text-slate-500">
            <Time value={stats.from} /> ~ <Time value={stats.to} />
          </p>
        ) : null}
      </div>
      {error ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : !stats ? (
        <LoadingState label="통계를 불러오는 중…" />
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Metric label="전체 요청" value={formatNumber(stats.total)} />
            <Metric label="성공" value={formatNumber(stats.success)} />
            <Metric label="실패" value={formatNumber(stats.fail)} />
            <Metric label="성공률" value={formatPercent(stats.success_rate)} />
            <Metric label="활성 사용자" value={formatNumber(stats.active_users)} />
            <Metric label="등록 대기" value={formatNumber(stats.pending_users)} />
          </dl>
          {stats.total === 0 ? (
            <EmptyState title="이 기간에 인증 요청이 없습니다." />
          ) : (
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <ByEventTable rows={stats.by_event} />
              <DailyChart stats={stats} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-slate-50 px-3 py-2">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
    </div>
  );
}

function ByEventTable({ rows }: { rows: Stats['by_event'] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium text-slate-700">이벤트별</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-500">데이터 없음</p>
      ) : (
        <Table caption="이벤트별 성공/실패">
          <thead className="bg-slate-50">
            <tr>
              <th scope="col" className={thClass}>이벤트</th>
              <th scope="col" className={`${thClass} text-right`}>성공</th>
              <th scope="col" className={`${thClass} text-right`}>실패</th>
              <th scope="col" className={`${thClass} text-right`}>성공률</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => {
              const total = r.success + r.fail;
              return (
                <tr key={r.event}>
                  <th scope="row" className={`${tdClass} text-left font-mono text-xs font-normal`}>{r.event}</th>
                  <td className={`${tdClass} text-right tabular-nums`}>{formatNumber(r.success)}</td>
                  <td className={`${tdClass} text-right tabular-nums`}>{formatNumber(r.fail)}</td>
                  <td className={`${tdClass} text-right tabular-nums`}>
                    {formatPercent(total > 0 ? r.success / total : null)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}

/** Fills missing UTC days between from..to with zeros so the x-axis is continuous. */
function fillDays(stats: Stats): Stats['daily'] {
  const byDate = new Map(stats.daily.map((d) => [d.date, d]));
  const startDay = Math.floor(stats.from / DAY);
  const endDay = Math.floor(stats.to / DAY);
  if (!(endDay >= startDay) || endDay - startDay > 400) return stats.daily; // defensive
  const out: Stats['daily'] = [];
  for (let day = startDay; day <= endDay; day++) {
    const date = new Date(day * DAY * 1000).toISOString().slice(0, 10);
    out.push(byDate.get(date) ?? { date, success: 0, fail: 0 });
  }
  // Keep any server dates outside the computed window rather than silently dropping them.
  for (const d of stats.daily) if (!out.some((o) => o.date === d.date)) out.push(d);
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function DailyChart({ stats }: { stats: Stats }) {
  const days = fillDays(stats);
  const max = Math.max(1, ...days.map((d) => d.success + d.fail));

  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-center gap-3 text-sm font-medium text-slate-700">
        일별 요청 (UTC 날짜)
        <span className="flex items-center gap-1 text-xs font-normal text-slate-500">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500" />
          성공
        </span>
        <span className="flex items-center gap-1 text-xs font-normal text-slate-500">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm bg-rose-500" />
          실패
        </span>
      </figcaption>
      {days.length === 0 ? (
        <p className="text-sm text-slate-500">데이터 없음</p>
      ) : (
        <>
          <ol className="flex h-40 items-end gap-px border-b border-slate-200" aria-label="일별 성공/실패 건수">
            {days.map((d) => {
              const total = d.success + d.fail;
              const label = `${d.date}: 성공 ${d.success.toLocaleString()}건, 실패 ${d.fail.toLocaleString()}건`;
              return (
                <li
                  key={d.date}
                  className="flex h-full min-w-0 flex-1 flex-col justify-end"
                  title={label}
                >
                  <span className="sr-only">{label}</span>
                  <div
                    aria-hidden="true"
                    className="flex w-full flex-col justify-end overflow-hidden rounded-t-sm"
                    style={{ height: `${(total / max) * 100}%` }}
                  >
                    <div className="w-full bg-rose-500" style={{ height: total ? `${(d.fail / total) * 100}%` : 0 }} />
                    <div className="w-full flex-1 bg-emerald-500" />
                  </div>
                </li>
              );
            })}
          </ol>
          <div aria-hidden="true" className="mt-1 flex justify-between text-xs text-slate-500 tabular-nums">
            <span>{days[0]?.date}</span>
            <span>최대 {max.toLocaleString()}건/일</span>
            <span>{days[days.length - 1]?.date}</span>
          </div>
        </>
      )}
    </figure>
  );
}
