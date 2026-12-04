import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, isAbortError, type Page } from './api';

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new ApiError('CLIENT_ERROR', message, 0, null);
}

export type QueryState<T> = {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
};

/**
 * Runs `fn` whenever `key` changes (or reload() is called). Earlier in-flight requests are aborted,
 * so a slow response can never overwrite a newer one.
 */
export function useQuery<T>(fn: (signal: AbortSignal) => Promise<T>, key: string): QueryState<T> {
  // Data is tagged with the key it was fetched for, so a screen never shows another key's rows.
  const [result, setResult] = useState<{ key: string; value: T } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fnRef.current(ctrl.signal).then(
      (value) => {
        if (ctrl.signal.aborted) return;
        setResult({ key, value });
        setLoading(false);
      },
      (err: unknown) => {
        if (ctrl.signal.aborted || isAbortError(err)) return;
        setError(toApiError(err));
        setLoading(false);
      },
    );
    return () => ctrl.abort();
  }, [key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const data = result && result.key === key ? result.value : null;
  return { data, error, loading, reload };
}

export type PagedState<T> = {
  items: T[];
  nextCursor: string | null;
  /** First page loading. */
  loading: boolean;
  loadingMore: boolean;
  error: ApiError | null;
  /** True once the first page has been received for the current key. */
  loaded: boolean;
  loadMore: () => void;
  reload: () => void;
};

/** Cursor pagination; changing `key` (e.g. filters or project) restarts from the first page. */
export function usePaged<T>(
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>,
  key: string,
): PagedState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [nonce, setNonce] = useState(0);
  // The key the current state belongs to; until the reset effect runs for a new key we report
  // an empty loading state instead of the previous key's rows.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  // Bumped on every reset; responses from an older generation are discarded.
  const genRef = useRef(0);
  const moreCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const gen = ++genRef.current;
    moreCtrlRef.current?.abort();
    const ctrl = new AbortController();
    setActiveKey(key);
    setItems([]);
    setNextCursor(null);
    setLoading(true);
    setLoadingMore(false);
    setLoaded(false);
    setError(null);
    fetchRef.current(null, ctrl.signal).then(
      (page) => {
        if (gen !== genRef.current) return;
        setItems(page.items);
        setNextCursor(page.next_cursor);
        setLoaded(true);
        setLoading(false);
      },
      (err: unknown) => {
        if (gen !== genRef.current || isAbortError(err)) return;
        setError(toApiError(err));
        setLoading(false);
      },
    );
    return () => ctrl.abort();
  }, [key, nonce]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    const gen = genRef.current;
    const ctrl = new AbortController();
    moreCtrlRef.current = ctrl;
    setLoadingMore(true);
    setError(null);
    fetchRef.current(nextCursor, ctrl.signal).then(
      (page) => {
        if (gen !== genRef.current) return;
        setItems((prev) => [...prev, ...page.items]);
        setNextCursor(page.next_cursor);
        setLoadingMore(false);
      },
      (err: unknown) => {
        if (gen !== genRef.current || isAbortError(err)) return;
        // Keep already-loaded rows and the cursor so the operator can retry "load more".
        setError(toApiError(err));
        setLoadingMore(false);
      },
    );
  }, [nextCursor, loadingMore]);

  useEffect(() => () => moreCtrlRef.current?.abort(), []);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  if (activeKey !== key) {
    return { items: [], nextCursor: null, loading: true, loadingMore: false, error: null, loaded: false, loadMore, reload };
  }
  return { items, nextCursor, loading, loadingMore, error, loaded, loadMore, reload };
}

export type PageName = 'dashboard' | 'projects' | 'keys' | 'users' | 'logs';
const PAGES: readonly PageName[] = ['dashboard', 'projects', 'keys', 'users', 'logs'];

export type Route = { page: PageName; projectId: string | null };

function parseHash(hash: string): Route {
  // Format: #/<page>[?project=<id>]
  const raw = hash.replace(/^#\/?/, '');
  const [pathPart = '', queryPart = ''] = raw.split('?', 2);
  const page = (PAGES as readonly string[]).includes(pathPart)
    ? (pathPart as PageName)
    : 'dashboard';
  const projectId = new URLSearchParams(queryPart).get('project');
  return { page, projectId: projectId || null };
}

export function routeToHash(route: Route): string {
  const qs = route.projectId ? `?project=${encodeURIComponent(route.projectId)}` : '';
  return `#/${route.page}${qs}`;
}

export function useHashRoute(): [Route, (next: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const navigate = useCallback((next: Route) => {
    const hash = routeToHash(next);
    if (window.location.hash !== hash) window.location.hash = hash;
  }, []);

  return [route, navigate];
}
