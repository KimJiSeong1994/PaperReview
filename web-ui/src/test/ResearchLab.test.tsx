import { TrialSession } from '../contexts/TrialSession';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import ResearchLibrary from '../components/home/ResearchLibrary';
import { groups } from '../components/home/labTools';
import { listProjects, saveProject, type Project } from '../api/researchProjects';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, userRole: 'user' }) }));
vi.mock('../api/researchProjects', () => ({ listProjects: vi.fn(), saveProject: vi.fn(), deleteProject: vi.fn() }));
vi.mock('../api/conversations', () => ({ fetchMyConversations: vi.fn().mockResolvedValue([]) }));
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

vi.mock('../components/home/ManuscriptDesk', () => ({
  default: ({ project }: { project: Project }) => <section aria-label="원고 창">{project.id}</section>,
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
  const nav = within(screen.getByRole('navigation', { name: '주요 메뉴' }));
  const link = nav.getByRole('link', { name: 'AI 연구실' });
  expect(link).toHaveAttribute('href', '/mypage?library=lab');
  fireEvent.click(link);
  expect(await screen.findByRole('heading', { level: 1, name: 'AI 연구실' })).toBeVisible();
  expect(nav.getAllByRole('link', { current: 'page' })).toEqual([link]);
  expect(screen.getByRole('combobox', { name: '연구 프로젝트' })).toHaveValue(second.id);
  expect(screen.getByLabelText('주소')).toHaveTextContent('/mypage?library=lab');
});

it('keeps the chosen project when 내 연구 and then 저장한 논문 are opened', async () => {
  open('?library=history', second.id);
  await screen.findByRole('region', { name: '현재 프로젝트' });
  fireEvent.click(within(screen.getByRole('navigation', { name: '주요 메뉴' })).getByRole('link', { name: '내 연구' }));
  fireEvent.click(within(screen.getByRole('navigation', { name: '연구 자료 분류' })).getByRole('link', { name: /저장한 논문/ }));
  expect(screen.getByLabelText('주소')).toHaveTextContent('/mypage?library=saved');
  expect(screen.getByRole('region', { name: '현재 프로젝트' })).toHaveTextContent(second.name);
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

it('offers a first action and a shortcut for the last chosen tool within the selected project only', async () => {
  open();
  await screen.findByRole('option', { name: sample.name });
  fireEvent.click(screen.getByRole('button', { name: '근거 찾기' }));
  const panel = screen.getByRole('region', { name: '선택한 도구' });
  expect(panel).toHaveTextContent('{"tab":0}');
  fireEvent.click(within(panel).getByText('닫기'));
  fireEvent.click(screen.getByRole('button', { name: '논증 검증' }));
  fireEvent.click(screen.getByText('닫기'));
  fireEvent.click(screen.getByRole('button', { name: '논증 검증 다시 열기' }));
  expect(screen.getByRole('region', { name: '선택한 도구' })).toHaveTextContent('"panel":"logic"');
  fireEvent.click(screen.getByText('닫기'));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: second.id } });
  expect(screen.queryByRole('button', { name: '논증 검증 다시 열기' })).toBeNull();
  expect(screen.getByRole('button', { name: '근거 찾기' })).toBeEnabled();
  expect(saveProject).not.toHaveBeenCalled();
});

it('opens the current project directly for linking with its existing metadata intact', async () => {
  const current = { ...sample, goal: '장문 실험 검토', findings: '숨긴 항목 유지' };
  vi.mocked(listProjects).mockResolvedValue([current]);
  vi.mocked(saveProject).mockResolvedValue({ ...current, revision: 2 });
  open();
  fireEvent.click(await screen.findByRole('button', { name: '자료 연결' }));
  const dialog = within(screen.getByRole('dialog', { name: '프로젝트 편집' }));
  expect(dialog.getByLabelText('프로젝트 이름')).toHaveValue(sample.name);
  expect(dialog.getByRole('checkbox', { name: '직접 연결' })).toBeChecked();
  fireEvent.click(dialog.getByRole('button', { name: '프로젝트 저장' }));
  expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({
    goal: current.goal, findings: current.findings, entries: current.entries,
  }), current);
  await screen.findByRole('option', { name: sample.name });
});

it('preserves all nine tool destinations while changing the amount of guidance', async () => {
  open();
  await screen.findByRole('option', { name: sample.name });
  for (const mode of ['간편 보기', '상세 보기']) {
    const b = screen.getByRole('button', { name: mode });
    fireEvent.click(b);
    expect(b).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '파일 재평가' })).toHaveAccessibleDescription(/정답.*예측/);
    expect(screen.getByRole('button', { name: '논증 검증' })).toHaveAccessibleDescription(/Lean/);
    expect(screen.getByRole('button', { name: '설계 제안' })).toHaveAccessibleDescription(/근거 2/);
    expect(screen.queryByRole('region', { name: '선택한 도구' })).toBeNull();
  }
});

it('offers the manuscript desk for a real project only, apart from the nine tools', async () => {
  open();
  await screen.findByRole('region', { name: '원고 검토와 투고 준비' });
  expect(within(screen.getByRole('region', { name: '연구 도구' })).queryByRole('button', { name: '원고 검토대' })).toBeNull();
  expect(groups.flatMap(group => group.tools)).toHaveLength(9);
  fireEvent.click(screen.getByRole('button', { name: '예제 열기' }));
  expect(screen.queryByRole('button', { name: '원고 검토대' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '프로젝트로 돌아가기' }));
  fireEvent.click(screen.getByRole('button', { name: '원고 검토대' }));
  expect(screen.getByRole('region', { name: '원고 창' })).toHaveTextContent(sample.id);
});

it('does not present an incomplete list as a zero count and supports retry', async () => {
  const { getBookmarks } = await import('../api/bookmarks');
  vi.mocked(getBookmarks).mockRejectedValueOnce(new Error('unavailable'));
  open();
  const retry = await screen.findByRole('button', { name: '자료 다시 불러오기' });
  expect(screen.queryByText('저장 자료 0건')).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText('저장 자료 1건')).toBeInTheDocument();
  expect(screen.getByText('완료 리뷰 0건')).toBeInTheDocument();
});

it('keeps older edits safe when reopening a project from the direct connection shortcut', async () => {
  const updated = { ...sample, revision: 7 };
  vi.mocked(listProjects).mockResolvedValue([updated]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'username' ? 'lab-editor' : null });
  const key = 'jh.projectDraft:' + JSON.stringify(['lab-editor', sample.id]);
  sessionStorage.setItem(key, JSON.stringify({ revision: 5, body: { ...sample, name: '작성 중인 초안' } }));
  try {
    open();
    fireEvent.click(await screen.findByRole('button', { name: '자료 연결' }));
    const dialog = within(screen.getByRole('dialog', { name: '프로젝트 편집' }));
    expect(dialog.getByLabelText('프로젝트 이름')).toHaveValue('작성 중인 초안');
    expect(dialog.getByRole('button', { name: '프로젝트 저장' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: '사본으로 저장' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: '프로젝트 삭제' })).toBeNull();
    expect(saveProject).not.toHaveBeenCalled();
  } finally {
    sessionStorage.removeItem(key);
    vi.unstubAllGlobals();
  }
});

it('collapses extensive project context and resets it on a project switch', async () => {
  const goal = '임계값과 지연 조건을 맞춰 비교한다. '.repeat(9).trim();
  vi.mocked(listProjects).mockResolvedValue([{ ...sample, goal }, { ...second, goal }]);
  open();
  const expand = await screen.findByRole('button', { name: '프로젝트 정보 더 보기' });
  expect(screen.queryByText(goal)).toBeNull();
  fireEvent.click(expand);
  expect(screen.getByText(goal)).toBeVisible();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: second.id } });
  expect(screen.queryByText(goal)).toBeNull();
  expect(screen.getByRole('button', { name: '프로젝트 정보 더 보기' })).toHaveAttribute('aria-expanded', 'false');
});

it('opens a real editable example without a project or any write to the workspace', async () => {
  vi.mocked(listProjects).mockResolvedValue([]);
  open();
  const lab = await screen.findByRole('region', { name: '예제 노트' });
  expect(screen.queryByText('연구 도구 미리보기')).toBeNull();
  const compare = within(lab);
  expect(compare.getByLabelText('평균 차이')).toHaveTextContent('+2%p');
  const first = compare.getByLabelText('1회 제목과 초록');
  fireEvent.change(first, { target: { value: '68' } });
  expect(compare.getByLabelText('평균 차이')).toHaveTextContent('-1%p');
  expect(compare.getByText('기준 미달')).toBeVisible();
  fireEvent.click(compare.getByRole('button', { name: '논증 검증' }));
  expect(compare.getByRole('table', { name: '논증 진리표' })).toBeVisible();
  fireEvent.click(compare.getByRole('button', { name: '실험과 판단' }));
  expect(compare.getByLabelText('1회 제목과 초록')).toHaveValue('68');
  fireEvent.change(first, { target: { value: '120' } });
  expect(compare.getByRole('alert')).toHaveTextContent('0~100');
  expect(compare.getByLabelText('평균 차이')).toHaveTextContent('—');
  expect(saveProject).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: '선택한 도구' })).toBeNull();
});

it('keeps project tools and the example independent without losing the selected project', async () => {
  open('?library=lab', second.id);
  fireEvent.click(await screen.findByRole('button', { name: '예제 열기' }));
  const trial = within(await screen.findByRole('region', { name: '예제 노트' }));
  expect(screen.queryByText(second.name)).toBeNull();
  for (const name of ['자료와 질문', '근거 노트', '가설과 원문 대조', '실험과 판단', '설계 제안', '반복 실험', '논증 검증', '검색 실측', '파일 재평가']) {
    const action = trial.getByRole('button', { name });
    fireEvent.click(action);
    expect(action).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('region', { name: '선택한 도구' })).toBeNull();
  }
  fireEvent.click(screen.getByRole('button', { name: '프로젝트로 돌아가기' }));
  expect(screen.getByRole('combobox')).toHaveValue(second.id);
  expect(screen.getByRole('button', { name: '근거 찾기' })).toBeEnabled();
  expect(saveProject).not.toHaveBeenCalled();
});

it('preserves changed work when switching to a project and only deletes it after confirmation', async () => {
  open('?library=lab', sample.id);
  fireEvent.click(await screen.findByRole('button', { name: '예제 열기' }));
  const trial = await screen.findByRole('region', { name: '예제 노트' });
  fireEvent.change(within(trial).getByLabelText('1회 제목과 초록'), { target: { value: '68' } });
  fireEvent.click(within(trial).getByRole('button', { name: '근거 노트' }));
  fireEvent.change(within(trial).getByRole('textbox', { name: '비교 메모' }), { target: { value: '내 판단의 근거' } });
  fireEvent.click(screen.getByRole('button', { name: '프로젝트로 돌아가기' }));
  expect(screen.queryByRole('region', { name: '예제 노트' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '예제 이어서 열기' }));
  expect(screen.getByRole('textbox', { name: '비교 메모' })).toHaveValue('내 판단의 근거');
  fireEvent.click(within(trial).getByRole('button', { name: '실험과 판단' }));
  expect(within(trial).getByLabelText('평균 차이')).toHaveTextContent('-1%p');
  fireEvent.click(screen.getByRole('button', { name: '임시 작업 지우기' }));
  fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
  expect(within(trial).getByLabelText('1회 제목과 초록')).toHaveValue('68');
  fireEvent.click(screen.getByRole('button', { name: '임시 작업 지우기' }));
  fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
  expect(screen.getByLabelText('1회 제목과 초록')).toHaveValue('77');
  expect(saveProject).not.toHaveBeenCalled();
});

it('puts open research questions, conflicting findings and conclusions in the current project only', async () => {
  vi.mocked(listProjects).mockResolvedValue([{ ...sample, questions: '공개 자료에도 재현되는가?', conflicts: '2차는 하락', findings: '평균 개선' }, second]);
  open();
  expect(await screen.findByText('공개 자료에도 재현되는가?')).toBeVisible();
  expect(screen.getByText('2차는 하락')).toBeVisible();
  expect(screen.getByText('평균 개선')).toBeVisible();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: second.id } });
  expect(screen.queryByText('공개 자료에도 재현되는가?')).toBeNull();
  expect(screen.queryByText('2차는 하락')).toBeNull();
});


it('reads private progress only on request and refreshes an open summary when closing a tool', async () => {
  const workspace = await import('../api/projectWorkspace');
  const empty = { revision: 0, controls: '', success_criteria: '', baseline: '', comparison: [], documents: [], cards: [], decisions: [] };
  const read = vi.spyOn(workspace, 'readWorkspace')
    .mockResolvedValueOnce({ ...empty, hypothesis: '저장한 첫 가설' })
    .mockResolvedValueOnce({ ...empty, hypothesis: '변경한 둘째 가설' });
  try {
    open();
    const action = await screen.findByRole('button', { name: '저장한 실험·판단 보기' });
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(action);
    expect(await screen.findByText('저장한 첫 가설')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '실험과 판단' }));
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(await screen.findByText('변경한 둘째 가설')).toBeVisible();
    expect(screen.queryByText('저장한 첫 가설')).toBeNull();
  } finally { read.mockRestore(); }
});

it('restores only in this login, clears on account change, and warns before reload', async () => {
  vi.mocked(listProjects).mockResolvedValue([]);
  function view(session: number, lab: boolean) {
    return <MemoryRouter initialEntries={['/mypage?library=lab']}>
      <TrialSession session={session}>{lab && <ResearchLibrary />}</TrialSession>
    </MemoryRouter>;
  }
  const { rerender } = render(view(1, true));
  const first = await screen.findByLabelText('1회 제목과 초록');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  fireEvent.change(first, { target: { value: '67' } });
  fireEvent.click(screen.getByRole('button', { name: '근거 노트' }));
  fireEvent.change(screen.getByRole('textbox', { name: '비교 메모' }), { target: { value: '임시 기록' } });
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  rerender(view(1, false));
  rerender(view(1, true));
  expect(await screen.findByRole('textbox', { name: '비교 메모' })).toHaveValue('임시 기록');
  fireEvent.click(screen.getByRole('button', { name: '실험과 판단' }));
  expect(screen.getByLabelText('1회 제목과 초록')).toHaveValue('67');
  rerender(view(2, true));
  expect(screen.getByLabelText('1회 제목과 초록')).toHaveValue('77');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '근거 노트' }));
  expect(screen.getByRole('textbox', { name: '비교 메모' })).toHaveValue('');
});
