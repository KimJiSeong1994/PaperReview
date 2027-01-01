import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { analyzePair, blankExperiment } from '../utils/experimentMath';
import { experimentLines } from '../utils/experimentPlan';
import { api } from '../api/base';
import ProjectWorkspace from '../components/home/ProjectWorkspace';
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

  it('focuses the selected workspace destination after asynchronous loading', async () => {
    const dialog = await open();
    const button = await dialog.findByRole('button', { name: '자료와 질문' });
    expect(button).toHaveFocus();
    const notes = dialog.getByRole('button', { name: '근거 노트' });
    notes.focus();
    fireEvent.click(notes);
    expect(notes).toHaveFocus();
  });

  it('opts in to local ranking separately from synthesis and explains fallback', async () => {
    const dialog = await open();
    fireEvent.click(await dialog.findByRole('checkbox', { name: /첫 논문/ }));
    const toggle = dialog.getByRole('checkbox', { name: '의미 검색' });
    expect(toggle).not.toBeChecked();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(api.post).toHaveBeenCalledWith(path + '/prepare-semantic', {}, expect.anything());
    const data = {
      question: project.questions, sources: [{ ...source, title: '첫 논문', status: 'ready', passages: [passage] }], answers: [],
    };
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ...data, search_info: { mode: 'terms', reason: 'busy', candidate_count: 2 } } })
      .mockResolvedValueOnce({ data: { ...data, search_info: { mode: 'hybrid', reason: 'ok', candidate_count: 2 } } });
    fireEvent.click(dialog.getByText('선택 자료에서 찾기'));
    expect(await dialog.findByText(/용어 검색 결과를 표시합니다/)).toBeVisible();
    expect(api.post).toHaveBeenCalledWith(path + '/query', {
      sources: [source], question: project.questions, synthesize: false, semantic: true,
    }, expect.anything());
    fireEvent.click(dialog.getByText('선택 자료에서 찾기'));
    expect(await dialog.findByText(/발췌 2건의 의미와 용어/)).toBeVisible();
    fireEvent.click(toggle);
    expect(dialog.queryByText('+ 근거 담기')).toBeNull();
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

describe('research agent proposals', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchMyDocuments).mockResolvedValue([]);
  });
  const state = { ...comparisonBook(), revision: 1 };
  const keys = state.comparison.slice(0, 2);
  const plan = {
    hypothesis: '같은 입력으로 비교한다.', baseline: 'Dense', controls: '8k', success_criteria: '독립 검증',
    experiment: { ...blankExperiment(), source_keys: keys, candidate: 'Graph', metric: 'Recall', unit: '%' as const },
  };
  const item = {
    id: 'review1', kind: 'review', status: 'pending', revision: 1, created_at: '2027-01-01T00:00:00Z',
    details: {
      plan, goal: project.questions, source_keys: keys, can_apply: true, locations: [{ row: 'Dense' }, { row: 'Graph' }],
      advice: { mode: 'rules', next_step: '독립 표본으로 대조하세요.', risk: '불균형', falsifier: '개선 없음' },
      pair: analyzePair(state.cards[0], state.cards[1]),
    },
  };

  it('stages the two references without excerpts, then applies only the server-approved plan', async () => {
    const dialog = await open(state);
    const button = await dialog.findByText('에이전트');
    vi.mocked(api.get).mockResolvedValue({ data: { proposals: [] } });
    fireEvent.click(button);
    expect(dialog.getByText('AI로 가설과 반례 검토').querySelector('input')).not.toBeChecked();
    vi.mocked(api.post).mockResolvedValue({ data: item });
    fireEvent.click(dialog.getByText('비교와 설계 검토'));
    await dialog.findByText('승인하고 계획 적용');
    expect(api.post).toHaveBeenCalledWith(path + '/agent/review', {
      revision: 1, source_keys: keys, goal: project.questions, direction: '', minimum_gain: '', repetitions: 3, use_ai: false,
    });
    expect(dialog.getByText('독립 표본으로 대조하세요.')).toBeVisible();
    expect(api.put).not.toHaveBeenCalled();
    const approved = { ...item, status: 'approved' };
    vi.mocked(api.get).mockResolvedValue({ data: { proposals: [approved] } });
    vi.mocked(api.post).mockResolvedValue({ data: { proposal: approved, workspace: { ...state, ...plan, revision: 2 } } });
    fireEvent.click(dialog.getByText('승인하고 계획 적용'));
    fireEvent.click(await dialog.findByText('실험과 판단 보기'));
    expect(api.post).toHaveBeenLastCalledWith(path + '/agent/review1/approve', { revision: 1, confirm: true });
    expect(dialog.getByLabelText('연구 가설')).toHaveValue(plan.hypothesis);
    expect(dialog.getByLabelText('1회차 기준 값')).toHaveValue('');
    expect(dialog.getByText('근거표 저장')).toBeDisabled();
  });

  it('holds stale proposals and lets an owner reject without replacing a newer draft', async () => {
    const dialog = await open({ ...state, revision: 2, hypothesis: '새 계획' });
    const agent = await dialog.findByText('에이전트');
    vi.mocked(api.get).mockResolvedValue({ data: { proposals: [item] } });
    fireEvent.click(agent);
    fireEvent.click(await dialog.findByText(project.questions, { selector: 'button span' }));
    expect(dialog.getByText('승인하고 계획 적용')).toBeDisabled();
    expect(dialog.getByText(/저장된 근거표가 변경/)).toBeVisible();
    vi.mocked(api.post).mockResolvedValue({ data: {
      proposal: { ...item, status: 'rejected' }, workspace: { ...state, revision: 2, hypothesis: '새 계획' },
    } });
    fireEvent.click(dialog.getByText('반려'));
    await dialog.findByText('반려됨 · 계획 유지');
    expect(api.post).toHaveBeenCalledWith(path + '/agent/review1/reject', { revision: 2, confirm: true });
    fireEvent.click(dialog.getByText('실험과 판단 보기'));
    expect(dialog.getByLabelText('연구 가설')).toHaveValue('새 계획');
  });

  it('blocks analysis of unsaved edits and accepts only a paired file request', async () => {
    const dialog = await open({ ...state, ...plan });
    fireEvent.change(await dialog.findByLabelText('1번 근거 메모'), { target: { value: 'draft' } });
    vi.mocked(api.get).mockResolvedValue({ data: { proposals: [] } });
    fireEvent.click(dialog.getByText('에이전트'));
    expect(dialog.getByText('비교와 설계 검토')).toBeDisabled();
    vi.mocked(api.put).mockResolvedValue({ data: { ...state, ...plan, revision: 2 } });
    fireEvent.click(dialog.getByText('근거표 저장'));
    await waitFor(() => expect(dialog.getByText('비교와 설계 검토')).toBeEnabled());
    fireEvent.click(dialog.getByText('파일 재평가'));
    const file = (field: string, value: string) => {
      const data = new TextEncoder().encode(value);
      fireEvent.change(dialog.getByLabelText(field), { target: { files: [
        { name: 'test.csv', size: data.length, arrayBuffer: async () => data.buffer },
      ] } });
    };
    file('정답 파일', 'REF');
    expect(dialog.getByText('결과 재평가')).toBeDisabled();
    file('예측 파일', 'PRED');
    vi.mocked(api.post).mockRejectedValue({ response: { data: { detail: '열 이름을 확인하세요.' } } });
    fireEvent.click(dialog.getByText('결과 재평가'));
    await dialog.findByText('열 이름을 확인하세요.');
    expect(api.post).toHaveBeenCalledWith(path + '/agent/replay', {
      revision: 2, baseline: 'Dense', candidate: 'Graph', reference: 'REF', predictions: 'PRED',
      minimum_gain: '1', max_null_drop: '1', max_latency_increase: '10',
    });
    expect(dialog.queryByText('승인하고 결과 기록')).toBeNull();
  });
});


describe('trial plan transfer', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchMyDocuments).mockResolvedValue([]);
  });
  function transfer() {
    render(<MemoryRouter><ProjectWorkspace start={{ tab: 2 }} template={{ minimum: '2.25', repetitions: 4 }}
      project={project} linked={[]} close={vi.fn()} /></MemoryRouter>);
  }

  it('retains the preview across a failed first read and requires a separate save', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error()).mockResolvedValue({ data: initial });
    transfer();
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('실험 설계 가져오기')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '빈 설계에 가져오기' }));
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '근거표 저장' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.put).mock.calls[0][1]).toMatchObject({
      baseline: '제목만 검색', cards: [], document_ids: [],
      experiment: { minimum_gain: '2.25', repetitions: 4, runs: [], source_keys: [] },
    });
    expect(vi.mocked(api.put).mock.calls[0][1]).not.toHaveProperty('decision');
  });

  it('refuses replacement of an existing hypothesis or design', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { ...initial, hypothesis: '기존 연구 가설' } });
    transfer();
    expect(await screen.findByText(/덮어쓸 수 없습니다/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '빈 설계에 가져오기' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '기존 설계 열기' }));
    expect(screen.getByRole('button', { name: '근거표 저장' })).toBeDisabled();
    expect(api.put).not.toHaveBeenCalled();
  });
});
