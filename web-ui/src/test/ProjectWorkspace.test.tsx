import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { blankExperiment } from '../utils/experimentMath';
import { experimentLines } from '../utils/experimentPlan';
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

function comparisonBook(): Notebook {
  const cards = ['Dense', 'Graph', 'Budget'].map((row, i) => {
    const key = String(i).repeat(64);
    const value = ['72.5%', '74.25%', '75%'][i];
    return {
      key, title: 'Retrieval', note: '', kind: 'review' as const, id: 'r1',
      passage: {
        key, type: 'table_cell' as const, text: [row, 'Recall', value].join(' | '), row, value, column: 'Recall',
        verification_status: 'verified', table: 'Table 1', paper_id: 'paper', page: 2,
        conditions: { dataset: 'Example', split: 'test', model: '8B', budget: i === 2 ? '4k' : '8k', protocol: 'top 5' },
      },
    };
  });
  return { ...initial, cards, comparison: cards.map(c => c.key) };
}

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
  it('persists the active pair order and replaces the difference with labelled conflicting controls', async () => {
    const state = comparisonBook();
    const dialog = await open(state);
    const pair = within(await dialog.findByRole('region', { name: '선택한 두 근거 비교' }));
    expect(pair.getByText('+1.75%p')).toBeVisible();
    expect(pair.getByText('상대 변화 +2.41%')).toBeVisible();
    fireEvent.click(pair.getByLabelText('기준과 후보 바꾸기'));
    expect(pair.getByText('-1.75%p')).toBeVisible();
    fireEvent.change(pair.getByLabelText('비교 후보'), { target: { value: state.comparison[2] } });
    expect(pair.getByText('직접 비교 보류')).toBeVisible();
    expect(pair.queryByText('-1.75%p')).toBeNull();
    expect(pair.getByText('기준 8k')).toBeVisible();
    expect(pair.getByText('후보 4k')).toBeVisible();
    fireEvent.click(pair.getByText('실험 설계로 가져오기'));
    fireEvent.click(pair.getByText('설계 초안 적용'));
    expect(dialog.getByLabelText('평가 지표')).toHaveValue('');
    expect(dialog.getByLabelText('단위')).toHaveValue('');
    expect((dialog.getByLabelText('통제할 조건') as HTMLTextAreaElement).value).toContain('예산 · 동일 조건으로 맞추기');
    expect(dialog.getByLabelText('1회차 후보 값')).toBeDisabled();
    vi.mocked(api.put).mockResolvedValue({ data: state });
    fireEvent.click(dialog.getByText('근거표 저장'));
    await dialog.findByText('근거표를 저장했습니다.');
    const [a, b, c] = state.comparison;
    expect(vi.mocked(api.put).mock.calls[0][1]).toMatchObject({
      comparison: [b, c, a], baseline: 'Graph', experiment: { candidate: 'Budget', source_keys: [b, c], runs: [] },
    });
  });

  it('copies conditions only after confirmation and distinguishes raw paired results from reported values', async () => {
    const state = comparisonBook();
    const dialog = await open(state);
    fireEvent.click(await dialog.findByText('실험 설계로 가져오기'));
    expect(dialog.getByText('설계 초안 적용')).toBeVisible();
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByText('설계 초안 적용'));
    const change = (label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    expect(dialog.getByLabelText('1회차 기준 값')).toHaveValue('');
    expect(dialog.getByLabelText('평가 지표')).toHaveValue('Recall');
    expect(dialog.getByLabelText('단위')).toHaveValue('%');
    change('목표 방향', 'higher');
    change('최소 개선 폭', '1.5');
    change('반복 횟수', '2');
    const results = within(dialog.getByRole('region', { name: '직접 측정한 결과' }));
    change('1회차 기준 값', '70');
    change('1회차 후보 값', '71');
    change('2회차 기준 값', '80');
    expect(results.getByText('판정 대기')).toBeVisible();
    expect(dialog.getByLabelText('단위')).toBeDisabled();
    expect(dialog.getByLabelText('비교 기준선')).toHaveAttribute('readonly');
    expect(dialog.getByRole('option', { name: '1회' })).toBeDisabled();
    change('2회차 후보 값', '101');
    expect(dialog.getByText('근거표 저장')).toBeDisabled();
    change('2회차 후보 값', '82');
    expect(results.getByText('기준 충족')).toBeVisible();
    expect(results.getByText(/2회 중 1회 목표 충족/)).toBeVisible();
    expect(results.getByText('+1.5%p')).toBeVisible();
    fireEvent.click(dialog.getByText('측정값 비우기'));
    fireEvent.click(dialog.getByText('취소'));
    expect(dialog.getByLabelText('2회차 후보 값')).toHaveValue('82');
    change('판단 상태', 'experiment_result');
    change('판단과 이유', '일부 회차만 목표 충족');
    vi.mocked(api.put).mockResolvedValue({ data: state });
    fireEvent.click(dialog.getByText('판단 추가 및 저장'));
    await dialog.findByText('근거표와 판단을 저장했습니다.');
    const payload = vi.mocked(api.put).mock.calls[0][1];
    expect(payload).toMatchObject({
      baseline: 'Dense', decision: { status: 'experiment_result' },
      experiment: { candidate: 'Graph', direction: 'higher', minimum_gain: '1.5', repetitions: 2,
        runs: [{ baseline: '70', candidate: '71' }, { baseline: '80', candidate: '82' }] },
    });
    expect(JSON.stringify(payload)).not.toMatch(/74\.25|72\.5|verdict/);
  });

  it('keeps unresolved arms pending in history and prevents replacing a pending decision', async () => {
    const experiment = { ...blankExperiment(), unit: 'ms' as const, direction: 'lower' as const,
      candidate: 'A', metric: 'Time', minimum_gain: '2', repetitions: 1, runs: [{ baseline: '10', candidate: '4' }] };
    expect(experimentLines(experiment, 'A').join(' ')).not.toContain('기준 충족');
    expect(experimentLines(experiment, 'B').join(' ')).toContain('기준 충족');
    const dialog = await open({ ...comparisonBook(), experiment, baseline: 'A' });
    fireEvent.click(await dialog.findByText('실험과 판단'));
    fireEvent.change(dialog.getByLabelText('판단과 이유'), { target: { value: '확인 필요' } });
    fireEvent.click(dialog.getByText('근거 노트'));
    fireEvent.click(dialog.getByText('실험 설계로 가져오기'));
    expect(dialog.getByText('새 계획으로 교체')).toBeDisabled();
    fireEvent.click(dialog.getByText('실험과 판단'));
    expect(dialog.getByLabelText('1회차 후보 값')).toHaveValue('4');
    expect(dialog.getByLabelText('판단과 이유')).toHaveValue('확인 필요');
  });
});
