import type { PagedState } from '../hooks';
import { Button, ErrorState } from './ui';

export function LoadMore<T>({ state, count }: { state: PagedState<T>; count: number }) {
  return (
    <div className="mt-3 space-y-3">
      {state.error && state.loaded ? <ErrorState error={state.error} onRetry={state.loadMore} /> : null}
      <div className="flex items-center justify-between text-sm text-slate-500">
        <span aria-live="polite">{count.toLocaleString()}건 표시</span>
        {state.nextCursor ? (
          <Button onClick={state.loadMore} disabled={state.loadingMore}>
            {state.loadingMore ? '불러오는 중…' : '더 보기'}
          </Button>
        ) : (
          <span>마지막 페이지</span>
        )}
      </div>
    </div>
  );
}
