import { useId, useState, type FormEvent } from 'react';
import { api, CREDENTIAL_STATUSES, type CredentialStatus, type UserCredential } from '../api';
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
import { nowEpoch } from '../format';
import { usePaged } from '../hooks';

const PAGE_SIZE = 50;
const USER_ID_PATTERN = '[A-Za-z0-9._:@\\-]{1,128}';

type Filters = { userId: string; status: CredentialStatus | '' };

function isLocked(u: UserCredential, now: number): boolean {
  return u.locked_until !== null && u.locked_until > now;
}

export function UsersPage({ projectId }: { projectId: string }) {
  const id = useId();
  const [draft, setDraft] = useState<Filters>({ userId: '', status: '' });
  const [filters, setFilters] = useState<Filters>(draft);

  const users = usePaged(
    (cursor, signal) =>
      api.users(
        projectId,
        {
          limit: PAGE_SIZE,
          cursor,
          user_id: filters.userId || undefined,
          status: filters.status || undefined,
        },
        signal,
      ),
    `users:${projectId}:${filters.userId}:${filters.status}`,
  );

  const apply = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFilters({ userId: draft.userId.trim(), status: draft.status });
  };
  const reset = () => {
    const empty: Filters = { userId: '', status: '' };
    setDraft(empty);
    setFilters(empty);
  };

  const now = nowEpoch();
  const filtered = filters.userId !== '' || filters.status !== '';

  return (
    <section>
      <PageHeader
        title="Users"
        actions={<Button onClick={users.reload} disabled={users.loading}>새로고침</Button>}
      />

      <form
        onSubmit={apply}
        role="search"
        aria-label="사용자 필터"
        className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3"
      >
        <div className="w-64">
          <Field label="user_id (접두 일치)" htmlFor={`${id}-uid`}>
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
        <div className="w-40">
          <Field label="상태" htmlFor={`${id}-status`}>
            <select
              id={`${id}-status`}
              className={inputClass}
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value as Filters['status'] })}
            >
              <option value="">전체</option>
              {CREDENTIAL_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </Field>
        </div>
        <Button type="submit" variant="primary">조회</Button>
        <Button onClick={reset}>초기화</Button>
      </form>

      {users.loading ? (
        <LoadingState />
      ) : users.error && !users.loaded ? (
        <ErrorState error={users.error} onRetry={users.reload} />
      ) : users.items.length === 0 ? (
        <EmptyState title={filtered ? '조건에 맞는 사용자가 없습니다.' : '등록된 사용자가 없습니다.'} />
      ) : (
        <>
          <Table caption="OTP 등록 사용자 목록">
            <thead className="bg-slate-50">
              <tr>
                <th scope="col" className={thClass}>user_id</th>
                <th scope="col" className={thClass}>상태</th>
                <th scope="col" className={`${thClass} text-right`}>실패 횟수</th>
                <th scope="col" className={thClass}>잠금 해제</th>
                <th scope="col" className={thClass}>생성</th>
                <th scope="col" className={thClass}>활성화</th>
                <th scope="col" className={thClass}>최근 인증</th>
                <th scope="col" className={thClass}>등록 만료</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.items.map((u) => {
                const locked = isLocked(u, now);
                return (
                  <tr key={u.enrollment_id}>
                    <td className={tdClass}>
                      <div className="font-mono text-slate-900 break-all">{u.user_id}</div>
                      <div className="font-mono text-xs text-slate-400">{u.enrollment_id}</div>
                    </td>
                    <td className={tdClass}>
                      <div className="flex flex-wrap gap-1">
                        {u.status === 'ACTIVE' ? (
                          <Badge tone="green">ACTIVE</Badge>
                        ) : (
                          <Badge tone="blue">PENDING</Badge>
                        )}
                        {locked ? <Badge tone="red">잠금</Badge> : null}
                      </div>
                    </td>
                    <td className={`${tdClass} text-right tabular-nums`}>{u.failed_attempts}</td>
                    <td className={tdClass}>{locked ? <Time value={u.locked_until} /> : <span className="text-slate-400">—</span>}</td>
                    <td className={tdClass}><Time value={u.created_at} /></td>
                    <td className={tdClass}><Time value={u.activated_at} /></td>
                    <td className={tdClass}><Time value={u.last_verified_at} /></td>
                    <td className={tdClass}><Time value={u.pending_expires_at} /></td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <LoadMore state={users} count={users.items.length} />
        </>
      )}
    </section>
  );
}
