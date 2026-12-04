import { useCallback, useEffect, type ReactNode } from 'react';
import { api } from './api';
import { ProjectScope } from './components/ProjectSelector';
import { useHashRoute, useQuery, routeToHash, type PageName } from './hooks';
import { DashboardPage } from './pages/DashboardPage';
import { KeysPage } from './pages/KeysPage';
import { LogsPage } from './pages/LogsPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { UsersPage } from './pages/UsersPage';

const NAV: { page: PageName; label: string }[] = [
  { page: 'dashboard', label: 'Dashboard' },
  { page: 'projects', label: 'Projects' },
  { page: 'keys', label: 'API Keys' },
  { page: 'users', label: 'Users' },
  { page: 'logs', label: 'Logs' },
];

const LAST_PROJECT_KEY = 'uotp.console.lastProject';

function readLastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function App() {
  const [route, navigate] = useHashRoute();
  const me = useQuery((signal) => api.me(signal), 'me');
  const projects = useQuery((signal) => api.listProjects(signal), 'projects');

  // Remember the last selected project (an id only, not sensitive) for per-project screens.
  const projectId = route.projectId ?? readLastProject();
  useEffect(() => {
    if (!route.projectId) return;
    try {
      localStorage.setItem(LAST_PROJECT_KEY, route.projectId);
    } catch {
      /* storage unavailable: selection still lives in the URL */
    }
  }, [route.projectId]);

  const selectProject = useCallback(
    (id: string | null) => navigate({ page: route.page, projectId: id }),
    [navigate, route.page],
  );

  useEffect(() => {
    const label = NAV.find((n) => n.page === route.page)?.label ?? '';
    document.title = `${label} · uOTP Console`;
  }, [route.page]);

  const scoped = (render: (id: string) => ReactNode) => (
    <ProjectScope projects={projects} projectId={projectId} onSelect={selectProject}>
      {(project) => render(project.id)}
    </ProjectScope>
  );

  let content: ReactNode;
  switch (route.page) {
    case 'dashboard':
      content = <DashboardPage />;
      break;
    case 'projects':
      content = (
        <ProjectsPage
          projects={projects}
          onOpen={(id, page) => navigate({ page, projectId: id })}
        />
      );
      break;
    case 'keys':
      content = scoped((id) => <KeysPage key={id} projectId={id} />);
      break;
    case 'users':
      content = scoped((id) => <UsersPage key={id} projectId={id} />);
      break;
    case 'logs':
      content = scoped((id) => <LogsPage key={id} projectId={id} />);
      break;
  }

  return (
    <div className="min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        본문으로 건너뛰기
      </a>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-6">
            <span className="text-base font-semibold text-slate-900">uOTP Console</span>
            <nav aria-label="주 메뉴">
              <ul className="flex flex-wrap gap-1">
                {NAV.map((item) => {
                  const active = item.page === route.page;
                  return (
                    <li key={item.page}>
                      <a
                        href={routeToHash({
                          page: item.page,
                          projectId: item.page === 'dashboard' || item.page === 'projects' ? null : projectId,
                        })}
                        aria-current={active ? 'page' : undefined}
                        className={`rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-indigo-600 ${
                          active ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {item.label}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </div>
          <div className="text-sm text-slate-600" aria-live="polite">
            {me.error ? (
              <span className="text-red-700" title={`${me.error.code}: ${me.error.message}`}>
                {me.error.code === 'CLIENT_SESSION_EXPIRED' || me.error.status === 401
                  ? '세션 만료 — 새로고침 필요'
                  : '관리자 정보 오류'}
              </span>
            ) : me.data ? (
              <span className="flex items-center gap-3">
                <span>{me.data.email ?? '(이메일 없음)'}</span>
                {/* Served by Cloudflare Access at the edge: clears this host's Access session cookie. */}
                <a
                  href="/cdn-cgi/access/logout"
                  className="rounded-md px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-600"
                >
                  로그아웃
                </a>
              </span>
            ) : (
              <span className="text-slate-400">…</span>
            )}
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl px-4 py-6 outline-none">
        {content}
      </main>
    </div>
  );
}
