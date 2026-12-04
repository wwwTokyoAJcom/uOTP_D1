// Typed client for the admin API (docs/api-contract.md §2). All times are UTC epoch seconds.

export type ProjectStatus = 'ACTIVE' | 'DISABLED';

export type Project = {
  id: string;
  name: string;
  issuer: string;
  status: ProjectStatus;
  created_at: number;
  updated_at: number;
  active_users: number;
};

export type ApiKey = {
  id: string;
  project_id: string;
  name: string;
  key_hint: string; // last 4 chars
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
};

export type Stats = {
  from: number;
  to: number;
  total: number;
  success: number;
  fail: number;
  success_rate: number | null;
  active_users: number;
  pending_users: number;
  by_event: { event: string; success: number; fail: number }[];
  daily: { date: string /* YYYY-MM-DD UTC */; success: number; fail: number }[];
};

export const AUTH_EVENTS = [
  'SETUP',
  'ACTIVATE',
  'VERIFY',
  'RECOVERY_VERIFY',
  'DISABLE',
  'RESET',
  'RECOVERY_REGENERATE',
] as const;
export type AuthEvent = (typeof AUTH_EVENTS)[number];

export const AUTH_RESULTS = ['SUCCESS', 'FAIL'] as const;
export type AuthResult = (typeof AUTH_RESULTS)[number];

export type AuthLog = {
  id: string;
  user_id: string | null;
  event: AuthEvent;
  result: AuthResult;
  error_code: string | null;
  challenge_id: string | null;
  request_id: string;
  created_at: number;
};

export const CREDENTIAL_STATUSES = ['PENDING', 'ACTIVE'] as const;
export type CredentialStatus = (typeof CREDENTIAL_STATUSES)[number];

export type UserCredential = {
  enrollment_id: string;
  user_id: string;
  status: CredentialStatus;
  failed_attempts: number;
  locked_until: number | null;
  created_at: number;
  activated_at: number | null;
  last_verified_at: number | null;
  pending_expires_at: number | null;
};

export type Me = { email: string | null };

export type Overview = {
  projects: number;
  active_projects: number;
  active_users: number;
  requests_24h: number;
  success_24h: number;
  success_rate_24h: number | null;
};

export type Page<T> = { items: T[]; next_cursor: string | null };

export type CreateProjectInput = { name: string; issuer: string };
export type UpdateProjectInput = { name?: string; issuer?: string; status?: ProjectStatus };
export type CreateKeyInput = { name: string; expires_at?: number | null };
export type CreateKeyResult = { key: ApiKey; api_key: string };

export type PageParams = { limit?: number; cursor?: string | null };
export type StatsParams = { from?: number; to?: number };
export type LogsParams = PageParams & {
  user_id?: string;
  event?: AuthEvent;
  result?: AuthResult;
  from?: number;
  to?: number;
};
export type UsersParams = PageParams & { user_id?: string; status?: CredentialStatus };

/** Client-side codes (not issued by the server) are prefixed with CLIENT_. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string | null;

  constructor(code: string, message: string, status: number, requestId: string | null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}

const BASE = '/admin/api';

type QueryValue = string | number | null | undefined;
type RequestOptions = {
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
};

function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `${BASE}${path}?${qs}` : `${BASE}${path}`;
}

function newRequestId(): string | null {
  // randomUUID matches the server's accepted X-Request-Id charset/length; absent on insecure origins.
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const sentId = newRequestId();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (sentId) headers['X-Request-Id'] = sentId;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : null,
      credentials: 'same-origin',
      cache: 'no-store',
      // An expired Cloudflare Access session answers with a redirect to the login page;
      // following it cross-origin would fail opaquely, so surface it explicitly instead.
      redirect: 'manual',
      signal: opts.signal ?? null,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('CLIENT_NETWORK_ERROR', '서버에 연결할 수 없습니다.', 0, sentId);
  }

  const requestId = res.headers.get('X-Request-Id') ?? sentId;

  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw new ApiError(
      'CLIENT_SESSION_EXPIRED',
      '관리자 세션이 만료되었습니다. 페이지를 새로고침해 다시 로그인하세요.',
      res.status,
      requestId,
    );
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new ApiError(
      'CLIENT_INVALID_RESPONSE',
      `서버 응답을 해석할 수 없습니다 (HTTP ${res.status}).`,
      res.status,
      requestId,
    );
  }

  if (isRecord(payload) && payload.success === true && 'data' in payload && res.ok) {
    return payload.data as T;
  }

  if (isRecord(payload) && payload.success === false && isRecord(payload.error)) {
    const code = typeof payload.error.code === 'string' ? payload.error.code : 'UNKNOWN_ERROR';
    const message =
      typeof payload.error.message === 'string' ? payload.error.message : `HTTP ${res.status}`;
    throw new ApiError(code, message, res.status, requestId);
  }

  throw new ApiError(
    'CLIENT_INVALID_RESPONSE',
    `예상하지 못한 응답 형식입니다 (HTTP ${res.status}).`,
    res.status,
    requestId,
  );
}

const enc = encodeURIComponent;

export const api = {
  me: (signal?: AbortSignal) => request<Me>('GET', '/me', { signal }),

  overview: (signal?: AbortSignal) => request<Overview>('GET', '/overview', { signal }),

  listProjects: (signal?: AbortSignal) =>
    request<{ items: Project[] }>('GET', '/projects', { signal }),

  createProject: (input: CreateProjectInput) =>
    request<Project>('POST', '/projects', { body: input }),

  getProject: (id: string, signal?: AbortSignal) =>
    request<Project>('GET', `/projects/${enc(id)}`, { signal }),

  updateProject: (id: string, input: UpdateProjectInput) =>
    request<Project>('PATCH', `/projects/${enc(id)}`, { body: input }),

  listKeys: (projectId: string, signal?: AbortSignal) =>
    request<{ items: ApiKey[] }>('GET', `/projects/${enc(projectId)}/keys`, { signal }),

  createKey: (projectId: string, input: CreateKeyInput) =>
    request<CreateKeyResult>('POST', `/projects/${enc(projectId)}/keys`, { body: input }),

  revokeKey: (projectId: string, keyId: string) =>
    request<{ key: ApiKey }>('DELETE', `/projects/${enc(projectId)}/keys/${enc(keyId)}`),

  stats: (projectId: string, params: StatsParams = {}, signal?: AbortSignal) =>
    request<Stats>('GET', `/projects/${enc(projectId)}/stats`, {
      query: { from: params.from, to: params.to },
      signal,
    }),

  logs: (projectId: string, params: LogsParams = {}, signal?: AbortSignal) =>
    request<Page<AuthLog>>('GET', `/projects/${enc(projectId)}/logs`, {
      query: {
        limit: params.limit,
        cursor: params.cursor,
        user_id: params.user_id,
        event: params.event,
        result: params.result,
        from: params.from,
        to: params.to,
      },
      signal,
    }),

  users: (projectId: string, params: UsersParams = {}, signal?: AbortSignal) =>
    request<Page<UserCredential>>('GET', `/projects/${enc(projectId)}/users`, {
      query: {
        limit: params.limit,
        cursor: params.cursor,
        user_id: params.user_id,
        status: params.status,
      },
      signal,
    }),
};

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}
