import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import type { Project } from '../api/researchProjects';
import type { TurnResults } from '../components/conversation/conversationBlocks';
import ProjectConversation from '../components/conversation/ProjectConversation';
import LabDialogue from '../components/home/LabDialogue';
import LabWorkflow from '../components/home/LabWorkflow';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
const post = vi.mocked(api.post);
const get = vi.mocked(api.get);
const project: Project = { id: 'owner/project', name: '평가 연구', goal: '비공개 목표', questions: '측정 오차의 원인은?',
  conflicts: '', findings: '비공개 결과', revision: 6, updated_at: '', entries: [{ kind: 'history', id: 'mine' }] };
const latest: TurnResults & { turnId: string } = {
  seq: 4, turnId: 'response-4', graph: null, search: {
    type: 'search_results', query: 'solar', total: 5, query_hash: 'hash', partial: true, degraded: ['source_incomplete'],
    papers: Array.from({ length: 5 }, (_, i) => ({ title: '논문' + i, doc_id: String(i), authors: [], abstract: i ? '초록' : undefined })),
  },
};
function Location() {
  const at = useLocation();
  return <output aria-label="위치">{at.pathname + at.search + JSON.stringify(at.state)}</output>;
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const location = () => screen.getByLabelText('위치').textContent;
const input = () => screen.getByLabelText('연구 질문 입력');
const edit = (value: string) => fireEvent.change(input(), { target: { value } });
const destination = { data: { id: 'conv', project_id: 'project', project_revision: 7 } };
beforeEach(() => vi.resetAllMocks());

it('starts a linked discussion with just the edited question and no private project fields or URL terms', async () => {
  post.mockResolvedValue(destination);
  render(<MemoryRouter><LabDialogue project={project} history={[{ id: 'other', title: '다른 프로젝트' },
    { id: 'mine', title: '진행 중인 연구' }]} /><Location /></MemoryRouter>);
  expect(screen.getByText('진행 중인 연구')).toHaveAttribute('href', '/c/mine');
  expect(screen.queryByText('다른 프로젝트')).toBeNull();
  expect(input()).toHaveValue('');
  click('프로젝트 질문 가져오기');
  expect(input()).toHaveValue(project.questions);
  edit('연구 방향을 논의하자');
  click('연구 논의');
  fireEvent.keyDown(input(), { key: 'Enter', isComposing: true, keyCode: 229 });
  fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
  expect(post).not.toHaveBeenCalled();
  fireEvent.keyDown(input(), { key: 'Enter' });
  await waitFor(() => expect(location()).toBe('/c/conv{"run":true}'));
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/me/research-projects/conversations',
    { project_id: project.id, project_revision: 6, message: '연구 방향을 논의하자', mode: 'discuss' },
    { signal: expect.any(AbortSignal) });
});

it('requires an explicit first submit when no project exists and preserves input on a conflict', async () => {
  post.mockRejectedValue({ response: { status: 409, data: { detail: '다시 확인해 주세요.' } } });
  render(<MemoryRouter><LabDialogue history={[]} /></MemoryRouter>);
  expect(screen.getByText('프로젝트 만들고 질문')).toBeDisabled();
  click('논문 검색');
  edit('  solar power  ');
  click('프로젝트 만들고 질문');
  expect(await screen.findByRole('alert')).toHaveTextContent('다시 확인');
  expect(input()).toHaveValue('  solar power  ');
  expect(post.mock.calls[0][1]).toEqual({ new_project: true, mode: 'search', message: 'solar power' });
});

it('does not navigate after a switch, even when a late server response arrives', async () => {
  let finish!: () => void;
  post.mockImplementation(() => new Promise(resolve => { finish = () => resolve(destination); }));
  const { rerender } = render(<MemoryRouter><LabDialogue key="a" project={project} history={[]} /><Location /></MemoryRouter>);
  edit('비공개');
  click('대화 시작');
  rerender(<MemoryRouter><LabDialogue key="b" project={{ ...project, id: 'new' }} history={[]} /><Location /></MemoryRouter>);
  await act(async () => finish());
  expect(input()).toHaveValue('');
  expect(location()).toBe('/null');
  expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true);
});

function thread(draft = vi.fn().mockReturnValue(true)) {
  render(<MemoryRouter><ProjectConversation id="mine" project={project} latest={latest} busy={false} draft={draft} /><Location /></MemoryRouter>);
  click('논문 선택·저장');
  return { rows: within(screen.getByRole('dialog')).getAllByRole('checkbox'), draft };
}

it('binds an editable comparison question to its exact result turn without saving or sending it', () => {
  const { rows, draft } = thread();
  fireEvent.click(rows[1]);
  fireEvent.click(rows[0]);
  click('후속 질문 작성');
  expect(draft).toHaveBeenCalledWith(expect.stringContaining('2번, 1번'), {
    id: latest.turnId, kind: 'results', search_seq: 4, paper_indices: [2, 1], title: '2번, 1번',
  });
  expect(post).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('preserves an existing draft, limits selection and sends only ranks before opening the workflow', async () => {
  post.mockResolvedValue({ data: { bookmark_ids: ['one', 'two'], project_revision: 7 } });
  const { rows } = thread(vi.fn().mockReturnValue(false));
  expect(screen.getByText('서지 정보만')).toBeVisible();
  expect(screen.getByText(/일부 출처 미응답/)).toBeVisible();
  rows.slice(0, 4).forEach(row => fireEvent.click(row));
  expect(rows[4]).toBeDisabled();
  fireEvent.click(rows[2]); fireEvent.click(rows[3]);
  click('후속 질문 작성');
  expect(screen.getByRole('alert')).toHaveTextContent('입력 중인 질문');
  expect(post).not.toHaveBeenCalled();
  click('프로젝트에 저장 · 2편');
  fireEvent.click(await screen.findByRole('link', { name: '연구 에이전트로 검토' }));
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/me/research-projects/owner%2Fproject/papers',
    { project_revision: 6, conversation_id: 'mine', search_seq: 4, paper_indices: [1, 2] }, { signal: expect.any(AbortSignal) });
  expect(location()).toContain('/mypage?library=lab');
  expect(location()).toContain('"conversationPapers":["one","two"]');
  expect(location()).not.toContain('solar');
});

it('preselects only saved papers on handoff and waits for an explicit review', async () => {
  get.mockResolvedValue({ data: { revision: 0, cards: [], documents: [], hypothesis: '' } });
  render(<LabWorkflow project={project} linked={['one', 'two', 'extra'].map(id => ({ kind: 'bookmark', id, title: id }))}
    conversationPapers={['one', 'two']} launch={vi.fn()} onPin={vi.fn()} />);
  expect(await screen.findByLabelText('연구 목표')).toHaveValue(project.questions);
  expect(screen.getByLabelText(/one/)).toBeChecked();
  expect(screen.getByLabelText(/two/)).toBeChecked();
  expect(screen.getByLabelText(/extra/)).not.toBeChecked();
  expect(post).not.toHaveBeenCalled();
});

it('creates an editable local experiment question without submitting or reading the notebook', () => {
  const draft = vi.fn().mockReturnValue(true);
  const view = render(<MemoryRouter><ProjectConversation id="mine" project={project} busy={false} draft={draft} /></MemoryRouter>);
  click('실험 검토');
  expect(draft).toHaveBeenCalledWith('저장한 실험 결과를 검토해 줘.');
  expect(screen.getByRole('status')).toHaveTextContent('요약을 대화에 저장');
  view.rerender(<MemoryRouter><ProjectConversation id="mine" project={project} busy draft={draft} /></MemoryRouter>);
  view.rerender(<MemoryRouter><ProjectConversation id="mine" project={project} busy={false} draft={draft} /></MemoryRouter>);
  expect(screen.queryByRole('status')).toBeNull();
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
