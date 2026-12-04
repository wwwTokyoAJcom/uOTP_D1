import { api } from '../api';
import { ErrorState, LoadingState, PageHeader, Button } from '../components/ui';
import { formatNumber, formatPercent } from '../format';
import { useQuery } from '../hooks';

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-4">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</dd>
      {sub ? <dd className="mt-1 text-xs text-slate-500">{sub}</dd> : null}
    </div>
  );
}

export function DashboardPage() {
  const overview = useQuery((signal) => api.overview(signal), 'overview');
  const o = overview.data;

  return (
    <section aria-labelledby="dashboard-title">
      <PageHeader
        title="Dashboard"
        actions={
          <Button onClick={overview.reload} disabled={overview.loading}>
            새로고침
          </Button>
        }
      />
      <h2 id="dashboard-title" className="sr-only">
        서비스 개요
      </h2>
      {overview.error ? (
        <ErrorState error={overview.error} onRetry={overview.reload} />
      ) : !o ? (
        <LoadingState />
      ) : (
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Tile label="프로젝트" value={formatNumber(o.projects)} />
          <Tile label="활성 프로젝트" value={formatNumber(o.active_projects)} />
          <Tile label="활성 사용자" value={formatNumber(o.active_users)} />
          <Tile label="요청 (24시간)" value={formatNumber(o.requests_24h)} />
          <Tile
            label="성공률 (24시간)"
            value={formatPercent(o.success_rate_24h)}
            sub={o.success_rate_24h === null ? '요청 없음' : `성공 ${formatNumber(o.success_24h)}건`}
          />
        </dl>
      )}
    </section>
  );
}
