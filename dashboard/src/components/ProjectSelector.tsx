import type { ReactNode } from 'react';
import type { Project } from '../api';
import type { QueryState } from '../hooks';
import { EmptyState, ErrorState, LoadingState, inputClass } from './ui';

/**
 * Shared project picker for the per-project screens. Renders `children(project)` once a valid
 * project is selected, and the loading / error / empty states otherwise.
 */
export function ProjectScope({
  projects,
  projectId,
  onSelect,
  children,
}: {
  projects: QueryState<{ items: Project[] }>;
  projectId: string | null;
  onSelect: (id: string | null) => void;
  children: (project: Project) => ReactNode;
}) {
  if (projects.error && !projects.data) {
    return <ErrorState error={projects.error} onRetry={projects.reload} />;
  }
  if (!projects.data) return <LoadingState label="프로젝트 목록을 불러오는 중…" />;

  const items = projects.data.items;
  if (items.length === 0) {
    return (
      <EmptyState title="프로젝트가 없습니다.">
        <a href="#/projects" className="font-medium text-indigo-600 underline">
          Projects
        </a>{' '}
        화면에서 먼저 프로젝트를 만드세요.
      </EmptyState>
    );
  }

  const selected = items.find((p) => p.id === projectId) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
        <div className="min-w-64">
          <label htmlFor="project-select" className="block text-xs font-medium text-slate-500">
            프로젝트
          </label>
          <select
            id="project-select"
            className={`${inputClass} mt-1`}
            value={selected?.id ?? ''}
            onChange={(e) => onSelect(e.target.value || null)}
          >
            <option value="">— 프로젝트 선택 —</option>
            {items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.status === 'DISABLED' ? ' (비활성)' : ''}
              </option>
            ))}
          </select>
        </div>
        {selected ? (
          <p className="pb-1.5 font-mono text-xs text-slate-500">{selected.id}</p>
        ) : null}
      </div>
      {selected ? (
        children(selected)
      ) : projectId ? (
        <EmptyState title="선택한 프로젝트를 찾을 수 없습니다.">다른 프로젝트를 선택하세요.</EmptyState>
      ) : (
        <EmptyState title="프로젝트를 선택하세요." />
      )}
    </div>
  );
}
