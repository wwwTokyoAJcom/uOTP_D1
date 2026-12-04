import { useId, useRef, useState, type FormEvent } from 'react';
import { api, type ApiError, type ApiKey } from '../api';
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
import { dateInputToEndEpoch, nowEpoch, todayInputValue } from '../format';
import { toApiError, useQuery } from '../hooks';

const NAME_MAX = 64;

function keyState(k: ApiKey, now: number): 'revoked' | 'expired' | 'active' {
  if (k.revoked_at !== null) return 'revoked';
  if (k.expires_at !== null && k.expires_at <= now) return 'expired';
  return 'active';
}

type Dialog =
  | { kind: 'issue' }
  | { kind: 'issued'; key: ApiKey; rawKey: string }
  | { kind: 'revoke'; key: ApiKey }
  | null;

export function KeysPage({ projectId }: { projectId: string }) {
  const keys = useQuery((signal) => api.listKeys(projectId, signal), `keys:${projectId}`);
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const now = nowEpoch();
  const items = keys.data?.items ?? null;

  return (
    <section>
      <PageHeader
        title="API Keys"
        actions={
          <>
            <Button onClick={keys.reload} disabled={keys.loading}>새로고침</Button>
            <Button variant="primary" onClick={() => setDialog({ kind: 'issue' })}>
              키 발급
            </Button>
          </>
        }
      />
      <p className="mb-4 text-sm text-slate-500">
        키 교체는 새 키를 발급해 서비스에 배포한 뒤 기존 키를 폐기하는 순서로 진행하세요.
      </p>

      {keys.error ? (
        <div className="mb-4">
          <ErrorState error={keys.error} onRetry={keys.reload} />
        </div>
      ) : null}

      {items === null ? (
        keys.error ? null : <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState title="발급된 API Key가 없습니다." />
      ) : (
        <Table caption="API Key 목록">
          <thead className="bg-slate-50">
            <tr>
              <th scope="col" className={thClass}>이름</th>
              <th scope="col" className={thClass}>키</th>
              <th scope="col" className={thClass}>상태</th>
              <th scope="col" className={thClass}>생성</th>
              <th scope="col" className={thClass}>만료</th>
              <th scope="col" className={thClass}>폐기</th>
              <th scope="col" className={thClass}><span className="sr-only">작업</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((k) => {
              const state = keyState(k, now);
              return (
                <tr key={k.id} className={state === 'active' ? '' : 'text-slate-400'}>
                  <td className={tdClass}>
                    <div className="font-medium text-slate-900">{k.name}</div>
                    <div className="font-mono text-xs text-slate-400">{k.id}</div>
                  </td>
                  <td className={`${tdClass} font-mono whitespace-nowrap`}>
                    <span aria-label={`끝자리 ${k.key_hint}`}>sk_project_…{k.key_hint}</span>
                  </td>
                  <td className={tdClass}>
                    {state === 'active' ? (
                      <Badge tone="green">사용 중</Badge>
                    ) : state === 'expired' ? (
                      <Badge tone="amber">만료</Badge>
                    ) : (
                      <Badge tone="red">폐기됨</Badge>
                    )}
                  </td>
                  <td className={tdClass}><Time value={k.created_at} /></td>
                  <td className={tdClass}><Time value={k.expires_at} empty="없음" /></td>
                  <td className={tdClass}><Time value={k.revoked_at} /></td>
                  <td className={`${tdClass} text-right`}>
                    {k.revoked_at === null ? (
                      <Button variant="danger" onClick={() => setDialog({ kind: 'revoke', key: k })}>
                        폐기
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      {dialog?.kind === 'issue' ? (
        <IssueKeyDialog
          projectId={projectId}
          onClose={close}
          onIssued={(key, rawKey) => {
            setDialog({ kind: 'issued', key, rawKey });
            keys.reload();
          }}
        />
      ) : null}

      {dialog?.kind === 'issued' ? (
        // The raw key exists only in this dialog state; closing drops the last reference.
        <RawKeyDialog apiKey={dialog.key} rawKey={dialog.rawKey} onClose={close} />
      ) : null}

      {dialog?.kind === 'revoke' ? (
        <ConfirmDialog
          title="API Key 폐기"
          danger
          confirmLabel="폐기"
          message={
            <p>
              <strong className="font-semibold">{dialog.key.name}</strong> (
              <span className="font-mono">…{dialog.key.key_hint}</span>) 키를 폐기합니다. 이 키를
              사용하는 서비스는 즉시 <code className="font-mono">INVALID_API_KEY</code> 오류를 받습니다.
              되돌릴 수 없습니다.
            </p>
          }
          onConfirm={async () => {
            await api.revokeKey(projectId, dialog.key.id);
            keys.reload();
          }}
          onClose={close}
        />
      ) : null}
    </section>
  );
}

function IssueKeyDialog({
  projectId,
  onClose,
  onIssued,
}: {
  projectId: string;
  onClose: () => void;
  onIssued: (key: ApiKey, rawKey: string) => void;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const minDate = todayInputValue(1);

  const trimmed = name.trim();
  const expiresAt = expiry ? dateInputToEndEpoch(expiry) : null;
  const expiryInvalid = expiry !== '' && (expiresAt === null || expiresAt <= nowEpoch());
  const valid = trimmed.length >= 1 && trimmed.length <= NAME_MAX && !expiryInvalid;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createKey(projectId, { name: trimmed, expires_at: expiresAt });
      onIssued(res.key, res.api_key);
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="API Key 발급"
      onClose={onClose}
      onSubmit={submit}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>취소</Button>
          <Button type="submit" variant="primary" disabled={!valid || busy}>
            {busy ? '발급 중…' : '발급'}
          </Button>
        </>
      }
    >
      <Field label="이름" htmlFor={`${id}-name`} hint="용도를 알 수 있게 입력하세요 (예: prod-web)">
        <input
          id={`${id}-name`}
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={NAME_MAX}
          required
          autoComplete="off"
        />
      </Field>
      <Field
        label="만료일 (선택)"
        htmlFor={`${id}-expiry`}
        hint="선택한 날짜의 23:59:59(브라우저 로컬 시간)에 만료됩니다. 비워 두면 만료되지 않습니다."
      >
        <input
          id={`${id}-expiry`}
          type="date"
          className={inputClass}
          value={expiry}
          min={minDate}
          onChange={(e) => setExpiry(e.target.value)}
          aria-invalid={expiryInvalid || undefined}
        />
      </Field>
      {expiryInvalid ? (
        <p role="alert" className="text-sm text-red-700">만료일은 미래 날짜여야 합니다.</p>
      ) : null}
      {error ? <FormError error={error} /> : null}
    </Modal>
  );
}

function RawKeyDialog({
  apiKey,
  rawKey,
  onClose,
}: {
  apiKey: ApiKey;
  rawKey: string;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const fieldId = useId();

  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawKey);
      setCopy('copied');
    } catch {
      // Clipboard API unavailable (permissions / insecure context): select so the user can Ctrl+C.
      inputRef.current?.select();
      setCopy('failed');
    }
  };

  return (
    <Modal
      title="API Key가 발급되었습니다"
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          저장했습니다. 닫기
        </Button>
      }
    >
      <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        <p className="font-semibold">이 키는 지금 한 번만 표시되며 다시 볼 수 없습니다.</p>
        <p className="mt-1">
          안전한 시크릿 저장소에 바로 보관하세요. 분실하면 새 키를 발급하고 이 키는 폐기해야 합니다.
        </p>
      </div>
      <Field label={`${apiKey.name} 키`} htmlFor={fieldId}>
        <div className="flex gap-2">
          <input
            ref={inputRef}
            id={fieldId}
            readOnly
            value={rawKey}
            className={`${inputClass} font-mono text-xs`}
            onFocus={(e) => e.currentTarget.select()}
            autoComplete="off"
            spellCheck={false}
            data-autofocus
          />
          <Button variant="secondary" onClick={doCopy} className="shrink-0">
            {copy === 'copied' ? '복사됨' : '복사'}
          </Button>
        </div>
      </Field>
      <p aria-live="polite" className="text-xs text-slate-500">
        {copy === 'copied'
          ? '클립보드에 복사했습니다.'
          : copy === 'failed'
            ? '자동 복사에 실패했습니다. 선택된 키를 직접 복사하세요 (Ctrl/⌘+C).'
            : ''}
      </p>
    </Modal>
  );
}
