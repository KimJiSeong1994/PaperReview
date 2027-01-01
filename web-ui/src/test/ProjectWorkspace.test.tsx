import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../api/base';
import { ProjectOverview } from '../components/home/ResearchProjects';
import { fetchMyDocuments } from '../api/documents';
import { workspaceBody, type Notebook } from '../api/projectWorkspace';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../api/documents', () => ({ fetchMyDocuments: vi.fn(), getDocumentPage: vi.fn(), createDocument: vi.fn() }));

const project = {
  id: 'p1', revision: 8, updated_at: '2027-01-01', name: '평가', goal: '', findings: '', conflicts: '', questions: '시간 비용은?',
  entries: [{ kind: 'saved' as const, id: 'b1' }, { kind: 'reviews' as const, id: 'r1' }],
};
const items = {
  history: [], saved: [{ id: 'b1', title: '첫 논문' }, { id: 'extra', title: '간접 연결' }],
  reviews: [{ id: 'r1', title: '정밀 분석', status: '완료' }],
};
const initial: Notebook = {
  revision: 0, cards: [], comparison: [], documents: [], decisions: [],
  hypothesis: '', baseline: '', controls: '', success_criteria: '',
};
const path = '/api/me/research-projects/p1/workspace';
const source = { kind: 'bookmark' as const, id: 'b1' };
const key = 'a'.repeat(64);
const passage = { key, text: 'Test time is 20 ms.', type: 'abstract' as const };

async function open(state = initial) {
  vi.mocked(api.get).mockResolvedValue({ data: state });
  render(<MemoryRouter><ProjectOverview project={project} items={items} savedById={new Map()} incomplete={false}
    clear={vi.fn()} onQuestion={vi.fn()} open={vi.fn()} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '연구 근거표' }));
  return within(await screen.findByRole('dialog', { name: '연구 근거표' }));
}

describe('private project evidence', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchMyDocuments).mockResolvedValue([]);
  });

  it('queries explicit links only and saves coordinates, selection and notes without private text', async () => {
    const dialog = await open();
    expect(dialog.queryByText('간접 연결')).toBeNull();
    vi.mocked(api.post).mockResolvedValue({ data: {
      question: project.questions, sources: [{ ...source, title: '첫 논문', status: 'ready', passages: [passage] }], answers: [],
    } });
    fireEvent.click(await dialog.findByRole('checkbox', { name: /첫 논문/ }));
    fireEvent.click(dialog.getByText('선택 자료에서 찾기'));
    fireEvent.click(await dialog.findByText('+ 근거 담기'));
    expect(api.post).toHaveBeenCalledWith(path + '/query', {
      sources: [source], question: project.questions, synthesize: false,
    }, expect.anything());
    fireEvent.click(dialog.getByText(/노트에서 비교하기/));
    fireEvent.change(dialog.getByLabelText('1번 근거 메모'), { target: { value: '메모' } });
    const book = { ...initial, comparison: [key], cards: [{ ...source, title: '첫 논문', key, note: '메모', passage }] };
    vi.mocked(api.put).mockResolvedValue({ data: { ...book, revision: 1 } });
    fireEvent.click(dialog.getByText('근거표 저장'));
    await dialog.findByText('근거표를 저장했습니다.');
    expect(api.put).toHaveBeenCalledWith(path, workspaceBody(book), { params: { revision: 0 } });
    expect(JSON.stringify(vi.mocked(api.put).mock.calls)).not.toContain(passage.text);
    expect(workspaceBody(book).cards).toEqual([{ ...source, key, note: '메모' }]);
  });

  it('keeps edits after a conflict and confirms before discarding them', async () => {
    const dialog = await open();
    fireEvent.click(await dialog.findByText('실험과 판단'));
    fireEvent.change(dialog.getByLabelText('연구 가설'), { target: { value: '연구 가설 초안' } });
    vi.mocked(api.put).mockRejectedValue({ response: { status: 409, data: { detail: '수정 충돌' } } });
    fireEvent.click(dialog.getByText('근거표 저장'));
    await dialog.findByText('수정 충돌');
    fireEvent.click(dialog.getByLabelText('근거표 닫기'));
    fireEvent.click(dialog.getByText('계속 편집'));
    expect(dialog.getByLabelText('연구 가설')).toHaveValue('연구 가설 초안');
    fireEvent.click(dialog.getByLabelText('근거표 닫기'));
    fireEvent.click(dialog.getByText('변경 버리기'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('does not cite an unavailable passage in a new decision', async () => {
    const dialog = await open({ ...initial, revision: 5, comparison: [key],
      cards: [{ ...source, key, note: '', title: '', passage: null }] });
    fireEvent.click(await dialog.findByText('실험과 판단'));
    fireEvent.change(dialog.getByLabelText('판단과 이유'), { target: { value: '미확인' } });
    expect(dialog.getByText('판단 추가 및 저장')).toBeDisabled();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('keeps an unsent question and the explicit AI setting across tasks', async () => {
    const dialog = await open();
    const question = await dialog.findByLabelText('연구 질문');
    const ai = dialog.getByRole('checkbox', { name: 'AI 답변 함께 받기' });
    expect(ai).not.toBeChecked();
    fireEvent.change(question, { target: { value: 'What changes under the same budget?' } });
    fireEvent.click(ai);
    fireEvent.click(dialog.getByText('근거 노트'));
    expect(dialog.getByText('자료 선택하기')).toBeVisible();
    fireEvent.click(dialog.getByText('자료 선택하기'));
    expect(question).toHaveValue('What changes under the same budget?');
    expect(ai).toBeChecked();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
  });
});
