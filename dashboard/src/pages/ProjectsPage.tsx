import { useId, useState, type FormEvent } from 'react';
import { api, type ApiError, type Project } from '../api';
import { ConfirmDialog, FormError, Modal } from '../components/Modal';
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
import { formatNumber } from '../format';
import { toApiError, type PageName, type QueryState } from '../hooks';

const MAX_LEN = 64;

type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; project: Project }
  | { kind: 'toggle'; project: Project }
  | null;

export function ProjectsPage({
  projects,
  onOpen,
}: {
  projects: QueryState<{ items: Project[] }>;
  onOpen: (projectId: string, page: PageName) => void;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const items = projects.data?.items ?? null;

  return (
    <section>
      <PageHeader
        title="Projects"
        actions={
          <>
            <Button onClick={projects.reload} disabled={projects.loading}>
              새로고침
            </Button>
            <Button variant="primary" onClick={() => setDialog({ kind: 'create' })}>
              새 프로젝트
            </Button>
          </>
        }
      />

      {projects.error ? (
        <div className="mb-4">
          <ErrorState error={projects.error} onRetry={projects.reload} />
        </div>
      ) : null}

      {items === null ? (
        projects.error ? null : <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState title="아직 프로젝트가 없습니다.">
          <Button variant="primary" className="mt-2" onClick={() => setDialog({ kind: 'create' })}>
            첫 프로젝트 만들기
          </Button>
        </EmptyState>
      ) : (
        <Table caption="프로젝트 목록">
          <thead className="bg-slate-50">
            <tr>
              <th scope="col" className={thClass}>이름</th>
              <th scope="col" className={thClass}>Issuer</th>
              <th scope="col" className={thClass}>상태</th>
              <th scope="col" className={`${thClass} text-right`}>활성 사용자</th>
              <th scope="col" className={thClass}>생성</th>
              <th scope="col" className={thClass}>수정</th>
              <th scope="col" className={thClass}>
                <span className="sr-only">작업</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((p) => (
              <tr key={p.id}>
                <td className={tdClass}>
                  <div className="font-medium text-slate-900">{p.name}</div>
                  <div className="font-mono text-xs text-slate-400">{p.id}</div>
                </td>
                <td className={tdClass}>{p.issuer}</td>
                <td className={tdClass}>
                  {p.status === 'ACTIVE' ? (
                    <Badge tone="green">활성</Badge>
                  ) : (
                    <Badge tone="slate">비활성</Badge>
                  )}
                </td>
                <td className={`${tdClass} text-right tabular-nums`}>{formatNumber(p.active_users)}</td>
                <td className={tdClass}><Time value={p.created_at} /></td>
                <td className={tdClass}><Time value={p.updated_at} /></td>
                <td className={`${tdClass} whitespace-nowrap text-right`}>
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" onClick={() => onOpen(p.id, 'keys')}>Keys</Button>
                    <Button variant="ghost" onClick={() => onOpen(p.id, 'users')}>Users</Button>
                    <Button variant="ghost" onClick={() => onOpen(p.id, 'logs')}>Logs</Button>
                    <Button onClick={() => setDialog({ kind: 'edit', project: p })}>수정</Button>
                    <Button
                      variant={p.status === 'ACTIVE' ? 'danger' : 'primary'}
                      onClick={() => setDialog({ kind: 'toggle', project: p })}
                    >
                      {p.status === 'ACTIVE' ? '비활성화' : '활성화'}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {dialog?.kind === 'create' ? (
        <ProjectFormDialog
          title="새 프로젝트"
          submitLabel="생성"
          initial={{ name: '', issuer: '' }}
          onSubmit={async (v) => {
            await api.createProject(v);
          }}
          onDone={() => {
            close();
            projects.reload();
          }}
          onClose={close}
        />
      ) : null}

      {dialog?.kind === 'edit' ? (
        <ProjectFormDialog
          title="프로젝트 수정"
          submitLabel="저장"
          initial={{ name: dialog.project.name, issuer: dialog.project.issuer }}
          onSubmit={async (v) => {
            const patch: { name?: string; issuer?: string } = {};
            if (v.name !== dialog.project.name) patch.name = v.name;
            if (v.issuer !== dialog.project.issuer) patch.issuer = v.issuer;
            if (Object.keys(patch).length > 0) await api.updateProject(dialog.project.id, patch);
          }}
          onDone={() => {
            close();
            projects.reload();
          }}
          onClose={close}
          note="Issuer를 바꾸면 이후 새로 등록하는 사용자의 인증 앱 표시에만 반영됩니다. 이미 등록된 항목은 바뀌지 않습니다."
        />
      ) : null}

      {dialog?.kind === 'toggle' ? (
        <ConfirmDialog
          title={dialog.project.status === 'ACTIVE' ? '프로젝트 비활성화' : '프로젝트 활성화'}
          danger={dialog.project.status === 'ACTIVE'}
          confirmLabel={dialog.project.status === 'ACTIVE' ? '비활성화' : '활성화'}
          message={
            dialog.project.status === 'ACTIVE' ? (
              <p>
                <strong className="font-semibold">{dialog.project.name}</strong> 프로젝트를
                비활성화하면 이 프로젝트의 모든 API 요청이 <code className="font-mono">PROJECT_DISABLED</code>로
                거부되어 사용자의 2단계 인증이 실패합니다. 계속하시겠습니까?
              </p>
            ) : (
              <p>
                <strong className="font-semibold">{dialog.project.name}</strong> 프로젝트를 다시
                활성화합니다. 유효한 API Key로 즉시 요청이 허용됩니다.
              </p>
            )
          }
          onConfirm={async () => {
            await api.updateProject(dialog.project.id, {
              status: dialog.project.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
            });
            projects.reload();
          }}
          onClose={close}
        />
      ) : null}
    </section>
  );
}

function ProjectFormDialog({
  title,
  submitLabel,
  initial,
  onSubmit,
  onDone,
  onClose,
  note,
}: {
  title: string;
  submitLabel: string;
  initial: { name: string; issuer: string };
  onSubmit: (v: { name: string; issuer: string }) => Promise<void>;
  onDone: () => void;
  onClose: () => void;
  note?: string;
}) {
  const id = useId();
  const [name, setName] = useState(initial.name);
  const [issuer, setIssuer] = useState(initial.issuer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const trimmedName = name.trim();
  const trimmedIssuer = issuer.trim();
  const valid =
    trimmedName.length >= 1 &&
    trimmedName.length <= MAX_LEN &&
    trimmedIssuer.length >= 1 &&
    trimmedIssuer.length <= MAX_LEN;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ name: trimmedName, issuer: trimmedIssuer });
      onDone();
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      onSubmit={submit}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>취소</Button>
          <Button type="submit" variant="primary" disabled={!valid || busy}>
            {busy ? '처리 중…' : submitLabel}
          </Button>
        </>
      }
    >
      <Field label="이름" htmlFor={`${id}-name`} hint={`1~${MAX_LEN}자`}>
        <input
          id={`${id}-name`}
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={MAX_LEN}
          required
          autoComplete="off"
        />
      </Field>
      <Field
        label="Issuer"
        htmlFor={`${id}-issuer`}
        hint={`인증 앱에 표시되는 서비스 이름 (1~${MAX_LEN}자)`}
      >
        <input
          id={`${id}-issuer`}
          className={inputClass}
          value={issuer}
          onChange={(e) => setIssuer(e.target.value)}
          maxLength={MAX_LEN}
          required
          autoComplete="off"
        />
      </Field>
      {note ? <p className="text-xs text-slate-500">{note}</p> : null}
      {error ? <FormError error={error} /> : null}
    </Modal>
  );
}
