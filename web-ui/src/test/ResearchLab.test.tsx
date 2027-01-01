import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import ResearchLibrary from '../components/home/ResearchLibrary';
import { listProjects, saveProject, type Project } from '../api/researchProjects';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, userRole: 'user' }) }));
vi.mock('../api/researchProjects', () => ({ listProjects: vi.fn(), saveProject: vi.fn(), deleteProject: vi.fn() }));
vi.mock('../api/conversations', () => ({ fetchMyConversations: vi.fn().mockResolvedValue([]) }));
vi.mock('../api/curriculum', () => ({ fetchCurricula: vi.fn().mockResolvedValue({ curricula: [] }) }));
vi.mock('../api/bookmarks', () => ({ getBookmarks: vi.fn().mockResolvedValue({ bookmarks: [
  { id: 's1', title: '직접 연결', num_papers: 1, session_id: 'r1', created_at: '' },
] }) }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn().mockResolvedValue({ total: 2, sessions: [
  { session_id: 'r1', title: '간접 연결', status: 'completed', num_papers: 1 },
  { session_id: 'r2', title: '진행 중', status: 'processing', num_papers: 1 },
] }) }));
vi.mock('../components/home/ProjectWorkspace', () => ({
  default: ({ project, linked, start, close }: {
    project: Project; linked: { title: string }[]; start: unknown; close: () => void;
  }) => <section aria-label="선택한 도구">
    {project.id} {JSON.stringify(start)} {linked.map(item => item.title).join(',')}
    <button onClick={close}>닫기</button>
  </section>,
}));

const sample: Project = { id: 'private-1', name: '첫 프로젝트', revision: 1, updated_at: '', goal: '', conflicts: '', findings: '',
  questions: '', entries: [{ kind: 'saved', id: 's1' }, { kind: 'reviews', id: 'r2' }] };
const second = { ...sample, id: 'private-2', name: '다른 연구', entries: [] };
function Address() {
  const at = useLocation();
  return <output aria-label="주소">{at.pathname + at.search}</output>;
}
function open(search = '?library=lab', projectId?: string) {
  render(<MemoryRouter initialEntries={[{ pathname: '/mypage', search, state: { projectId } }]}>
    <ResearchLibrary /><Address />
  </MemoryRouter>);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listProjects).mockResolvedValue([sample, second]);
});

it('opens the lab from the sidebar with the current project and one active navigation item', async () => {
  open('?library=reviews', second.id);
  await screen.findByRole('region', { name: '현재 프로젝트' });
  const nav = within(screen.getByRole('navigation', { name: '내 기록' }));
  const link = nav.getByRole('link', { name: 'AI 연구실' });
  expect(link).toHaveAttribute('href', '/mypage?library=lab');
  fireEvent.click(link);
  expect(await screen.findByRole('heading', { level: 1, name: 'AI 연구실' })).toBeVisible();
  expect(nav.getAllByRole('link', { current: 'page' })).toEqual([link]);
  expect(screen.getByRole('combobox', { name: '연구 프로젝트' })).toHaveValue(second.id);
  expect(screen.getByLabelText('주소')).toHaveTextContent('/mypage?library=lab');
});

it('opens only explicit and ready sources and routes each choice to its own tool', async () => {
  open();
  await screen.findByRole('option', { name: sample.name });
  const tools = [
    ['자료와 질문', { tab: 0 }], ['근거 노트', { tab: 1 }], ['실험과 판단', { tab: 2 }],
    ['가설과 원문 대조', { tab: 2, claim: true }], ['설계 제안', { tab: 3, panel: 'review' }],
    ['반복 실험', { tab: 3, panel: 'runs' }], ['검색 실측', { tab: 3, panel: 'benchmarks' }],
    ['논증 검증', { tab: 3, panel: 'logic' }], ['파일 재평가', { tab: 3, panel: 'replay' }],
  ] as const;
  for (const [label, start] of tools) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    const panel = screen.getByRole('region', { name: '선택한 도구' });
    expect(panel).toHaveTextContent(JSON.stringify(start));
    expect(panel).toHaveTextContent('직접 연결');
    expect(panel).not.toHaveTextContent(/간접 연결|진행 중/);
    fireEvent.click(within(panel).getByText('닫기'));
  }
  fireEvent.change(screen.getByRole('combobox'), { target: { value: second.id } });
  fireEvent.click(screen.getByRole('button', { name: '논증 검증' }));
  expect(screen.getByRole('region', { name: '선택한 도구' })).toHaveTextContent(second.id);
  expect(screen.getByLabelText('주소')).not.toHaveTextContent(second.id);
  expect(saveProject).not.toHaveBeenCalled();
});

it('creates the first project without leaving the lab or starting a task', async () => {
  vi.mocked(listProjects).mockResolvedValue([]);
  vi.mocked(saveProject).mockResolvedValue(second);
  open();
  fireEvent.click(await screen.findByRole('button', { name: '새 프로젝트' }));
  fireEvent.change(screen.getByLabelText('프로젝트 이름'), { target: { value: second.name } });
  fireEvent.click(screen.getByRole('button', { name: '프로젝트 저장' }));
  expect(await screen.findByRole('combobox')).toHaveValue(second.id);
  expect(screen.getByLabelText('주소')).toHaveTextContent('?library=lab');
  expect(screen.queryByRole('region', { name: '선택한 도구' })).toBeNull();
});

it('retries failed loading and never silently switches away from a missing project', async () => {
  vi.mocked(listProjects).mockRejectedValueOnce(new Error());
  open('?library=lab', 'removed');
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
  expect(await screen.findByRole('combobox')).toHaveValue('');
  expect(screen.getByRole('button', { name: '논증 검증' })).toBeDisabled();
});
