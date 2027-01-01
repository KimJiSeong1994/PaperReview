import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import LabWorkflow from '../components/home/LabWorkflow';
import { api } from '../api/base';
import type { Notebook } from '../api/projectWorkspace';
import type { WorkflowReceipt } from '../api/researchWorkflow';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

const project = { id: 'study/x', revision: 9, name: '실험', questions: 'Recall 기준과 후보를 비교해줘', goal: '',
  conflicts: '', findings: '', entries: [], updated_at: '' };
const source = { kind: 'review' as const, id: 'rev', title: '검색 리뷰' };
const keys = ['a'.repeat(64), 'b'.repeat(64)];
const notebook: Notebook = {
  revision: 3, hypothesis: '', baseline: '', controls: '', success_criteria: '', decisions: [], comparison: [],
  documents: [{ id: 'pdf', title: '내 문서', available: true }, { id: 'expired', title: '만료 PDF', available: false }],
  cards: keys.map((key, i) => ({
    key, kind: source.kind, id: source.id, title: '표 ' + (i + 1), note: '개인 메모',
    passage: { key, type: 'table_cell', text: 'Recall ' + i },
  })),
};
const path = '/api/me/research-projects/study%2Fx/workspace';
const url = path + '/agent/workflow';
const input = { revision: 3, project_revision: 9, goal: project.questions, source_keys: [], sources: [],
  semantic: false, use_experiment: false, benchmark_id: null, direction: '', minimum_gain: '', repetitions: 3 };
const blocked: WorkflowReceipt = {
  protocol: 'research-workflow-v1', receipt_id: 'd'.repeat(64), revision: 3, project_revision: 9, external_calls: 0,
  status: 'blocked', action: 'none', summary: '근거가 부족합니다.',
  steps: [{ tool: 'scope', message: '범위 확인', status: 'done' }, { tool: 'decide', message: '근거가 필요합니다.', status: 'held' }],
  next: { tool: 'sources', label: '발췌 선택', reason: '원문을 선택하세요.' },
  blockers: ['비교할 자료가 없습니다.'], evidence: [], search_info: null, comparison: null, design: null, measurement: null,
  verification: null,
};
const evidence = keys.map((key, i) => ({
  ...source, key, saved: true, text: '근거 문장 ' + i, type: 'table_cell', verification: 'verified',
  page: i + 1, table: 'Table 1', row: '측정 ' + i, column: 'Recall',
}));
const ready: WorkflowReceipt = {
  ...blocked, action: 'propose', status: 'ready', summary: '설계 가능', blockers: [], evidence,
  next: { tool: 'review', label: '제안 검토', reason: '조건 확인' },
  comparison: { status: 'conditional', baseline: '72.5%', candidate: '74.25%', metric: 'Recall', unit: '%', delta: '+1.75%p', relative: '+2.41%', reason: '' },
  design: { hypothesis: '빠른 검색', controls: '같은 문서', success_criteria: '1%p', repetitions: 3, risk: '과적합', falsifier: '기준 미달' },
};
const pin: WorkflowReceipt = {
  ...ready, status: 'review', action: 'pin', evidence: evidence.map(e => ({ ...e, saved: false })),
  search_info: { mode: 'hybrid', reason: 'ok', candidate_count: 17 },
};
const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const setup = (book = notebook) => {
  get.mockResolvedValue({ data: book });
  const launch = vi.fn(), onPin = vi.fn();
  const component = render(<LabWorkflow project={project} linked={[source]} launch={launch} onPin={onPin} />);
  return { launch, onPin, ...component };
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function open() {
  click('연구 에이전트 열기');
  await screen.findByLabelText('연구 목표');
}
const review = () => screen.findByRole('region', { name: '에이전트 검토 결과' });
beforeEach(() => vi.resetAllMocks());

it('does not read a notebook until opened or silently include any private source', async () => {
  const { launch } = setup({ ...notebook, cards: [...notebook.cards, { ...notebook.cards[0], title: '삭제된 근거', passage: null }] });
  expect(get).not.toHaveBeenCalled();
  await open();
  expect(get).toHaveBeenCalledWith(path, expect.objectContaining({ signal: expect.anything() }));
  expect(screen.queryByText(/만료 PDF|삭제된 근거|개인 메모/)).toBeNull();
  expect(post).not.toHaveBeenCalled();
  post.mockResolvedValueOnce({ data: blocked });
  click('연구 흐름 실행');
  expect(await review()).toHaveTextContent('비교할 자료가 없습니다.');
  expect(post).toHaveBeenCalledWith(url, input, expect.objectContaining({ signal: expect.anything() }));
  click('자료와 질문 열기');
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ id: 'sources' }));
  expect(post).toHaveBeenCalledTimes(1);
});

it('uses the chosen order and discards approval as soon as an input changes', async () => {
  setup();
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: /표 1/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /표 2/ }));
  click('기준과 후보 바꾸기');
  post.mockResolvedValueOnce({ data: { ...ready, evidence: [...evidence].reverse() } });
  click('연구 흐름 실행');
  const result = await review();
  expect(result).toHaveTextContent('+1.75%p');
  expect(post.mock.calls[0][1]).toEqual({ ...input, source_keys: [...keys].reverse() });
  expect(within(result).getByRole('button', { name: '설계 제안 만들기' })).toBeVisible();
  fireEvent.change(screen.getByLabelText('연구 목표'), { target: { value: '비용' } });
  expect(screen.queryByRole('button', { name: '설계 제안 만들기' })).toBeNull();
});

it('pins only on request, rereads the saved pair and rechecks without rerunning retrieval', async () => {
  const { launch, onPin } = setup({ ...notebook, cards: [] });
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: /검색 리뷰/ }));
  fireEvent.click(screen.getByLabelText('의미 검색'));
  post.mockResolvedValueOnce({ data: pin });
  click('연구 흐름 실행');
  const result = await review();
  expect(result).toHaveTextContent('서버 내 의미 검색');
  expect(result).toHaveTextContent('근거 문장 1');
  const selected = { ...input, sources: [{ kind: 'review', id: 'rev' }], semantic: true };
  expect(post.mock.calls[0][1]).toEqual(selected);
  expect(post).toHaveBeenCalledTimes(1);
  post.mockResolvedValueOnce({ data: { action: 'pin', revision: 4, proposal_id: null } })
    .mockResolvedValueOnce({ data: { ...ready, revision: 4, receipt_id: 'e'.repeat(64) } });
  get.mockResolvedValueOnce({ data: { ...notebook, revision: 4 } });
  click('선택 근거 저장 및 재검토');
  await screen.findByRole('button', { name: '설계 제안 만들기' });
  expect(post.mock.calls[1].slice(0, 2)).toEqual([url + '/advance', { ...selected, receipt_id: pin.receipt_id, confirm: true }]);
  expect(onPin).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[2].slice(0, 2)).toEqual([url, { ...input, revision: 4, source_keys: keys }]);
  expect(post).toHaveBeenCalledTimes(3);
  post.mockResolvedValueOnce({ data: { action: 'propose', revision: 4, proposal_id: 'pending-id' } });
  click('설계 제안 만들기');
  await waitFor(() => expect(launch).toHaveBeenCalledWith(expect.objectContaining({ id: 'review' }), 'pending-id'));
  expect(post).toHaveBeenCalledTimes(4);
  expect(post.mock.calls[3][1]).toEqual({ ...input, revision: 4, source_keys: keys, receipt_id: 'e'.repeat(64), confirm: true });
  expect(post.mock.calls.some(([route]) => String(route).endsWith('/approve'))).toBe(false);
});

it('exposes completed benchmark choices only on demand and separates arithmetic from formal verification', async () => {
  const { launch } = setup();
  await open();
  get.mockResolvedValueOnce({ data: { benchmarks: [
    { id: 'done', status: 'completed', details: { program: { title: '판정 A' }, questions: 5 } },
    { id: 'pending', status: 'running', details: { program: { title: '미완료' }, questions: 5 } },
  ] } });
  fireEvent.click(screen.getByText('실험 조건과 검증 범위'));
  fireEvent.click(screen.getByLabelText('저장한 실험값 포함'));
  click('실측 기록 불러오기');
  fireEvent.change(await screen.findByLabelText('실측 기록 선택'), { target: { value: 'done' } });
  expect(screen.queryByText(/미완료/)).toBeNull();
  post.mockResolvedValueOnce({ data: {
    ...blocked,
    next: { tool: 'benchmarks', label: '채택 기준 확인', reason: '표본 변경' },
    blockers: ['지연 한도', '지연 한도'],
    measurement: { status: 'met', completed: 3, planned: 3, baseline_mean: '10ms', candidate_mean: '8ms', delta: '-2ms',
      improved: 3, declined: 0, tied: 0, reason: '산술 기준' },
    verification: { benchmark_id: 'done', status: 'refuted', lean_status: 'unavailable', lean_version: null,
      criteria: [{ symbol: 'A', label: '지연 한도', met: false }] },
  } });
  click('연구 흐름 실행');
  const result = await review();
  expect(result).toHaveTextContent('수치 기준 충족');
  expect(result).toHaveTextContent('Lean 검증 사용 불가');
  expect(result).toHaveTextContent('지연 한도 · 미달');
  expect(result).toHaveTextContent('선택한 실측 · 판정 A · 5문항');
  expect(result).toHaveTextContent('산술 비교 · 통계적 유의성 미검정');
  expect(within(result).getAllByText(/지연 한도/)).toHaveLength(1);
  expect(within(result).getByText(/검토 과정 2단계 · 보류 1단계/).closest('details')).not.toHaveAttribute('open');
  click('검색 실측 열기');
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ id: 'benchmarks' }), undefined, expect.objectContaining({ id: 'done' }));
  expect(post.mock.calls[0][1]).toEqual({ ...input, use_experiment: true, benchmark_id: 'done' });
});

it('ignores late responses after closing the workflow', async () => {
  setup();
  await open();
  let resolve!: (v: { data: WorkflowReceipt }) => void;
  post.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  click('연구 흐름 실행');
  const signal = post.mock.calls[0][2]?.signal as AbortSignal;
  click('연구 에이전트 닫기');
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ data: blocked }));
  expect(screen.queryByText('근거가 부족합니다.')).toBeNull();
});

it('blocks stale approval and requires a fresh review', async () => {
  setup();
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: /검색 리뷰/ }));
  post.mockResolvedValueOnce({ data: pin }).mockRejectedValueOnce({ response: { status: 409 } });
  click('연구 흐름 실행');
  await review();
  click('선택 근거 저장 및 재검토');
  expect(await screen.findByRole('alert')).toHaveTextContent('최신 자료');
  expect(screen.queryByRole('button', { name: '선택 근거 저장 및 재검토' })).toBeNull();
  click('최신 기록 불러오기');
  await screen.findByLabelText('연구 목표');
  expect(screen.getByRole('checkbox', { name: /검색 리뷰/ })).not.toBeChecked();
});

it.each([
  { revision: 2 }, { external_calls: 1 }, { receipt_id: 'unbound' }, { action: 'propose' }, { project_revision: 0 },
  { evidence: [{ ...evidence[0], id: 'outside' }] },
])('rejects an unbound receipt without rendering it or enabling approval: %o', async invalid => {
  setup();
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: /검색 리뷰/ }));
  post.mockResolvedValueOnce({ data: { ...pin, ...invalid } });
  click('연구 흐름 실행');
  await screen.findByRole('alert');
  expect(screen.queryByRole('region', { name: '에이전트 검토 결과' })).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
});

it('marks unverified extracts and holds comparison without inventing a pass', async () => {
  setup();
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: /검색 리뷰/ }));
  post.mockResolvedValueOnce({ data: {
    ...pin,
    evidence: [{ ...pin.evidence[0], type: 'review', verification: null }],
    comparison: null, design: null,
  } });
  click('연구 흐름 실행');
  expect(await review()).toHaveTextContent('미검증 발췌');
  expect(screen.queryByText('설계 제안 만들기')).toBeNull();
});

it('does not commit after a selected project link disappears', async () => {
  const { rerender, launch, onPin } = setup();
  await open();
  fireEvent.click(screen.getByRole('checkbox', { name: /검색 리뷰/ }));
  post.mockResolvedValueOnce({ data: pin });
  click('연구 흐름 실행');
  await review();
  rerender(<LabWorkflow project={project} linked={[]} launch={launch} onPin={onPin} />);
  expect(screen.getByRole('alert')).toHaveTextContent('연결이 바뀐 자료');
  expect(screen.queryByText('선택 근거 저장 및 재검토')).toBeNull();
  expect(screen.getByRole('button', { name: '연구 흐름 실행' })).toBeDisabled();
});

it('prevents unsupported numerical constraints on the client', async () => {
  setup();
  await open();
  fireEvent.click(screen.getByText('실험 조건과 검증 범위'));
  fireEvent.change(screen.getByLabelText('최소 개선 폭'), { target: { value: '1%' } });
  expect(screen.getByRole('alert')).toHaveTextContent('단위 기호');
  expect(screen.getByRole('button', { name: '연구 흐름 실행' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('최소 개선 폭'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('반복 횟수'), { target: { value: 31 } });
  expect(screen.getByRole('alert')).toHaveTextContent('1~30');
  expect(post).not.toHaveBeenCalled();
});


it('never describes unclassified changes in a partial run as zero gains or zero losses', async () => {
  setup();
  await open();
  fireEvent.click(screen.getByText('실험 조건과 검증 범위'));
  fireEvent.click(screen.getByLabelText('저장한 실험값 포함'));
  const note = '지표가 높을수록 좋은지 낮을수록 좋은지 정하세요.';
  post.mockResolvedValueOnce({ data: { ...blocked, blockers: [note], next: { ...blocked.next, reason: note },
    measurement: { status: 'pending', completed: 3, planned: 3, baseline_mean: '10ms', candidate_mean: '8ms',
      delta: '-2ms', improved: 0, declined: 0, tied: 0, reason: note },
  } });
  click('연구 흐름 실행');
  const result = await review();
  expect(result).not.toHaveTextContent('개선 0회');
  expect(result).not.toHaveTextContent('하락 0회');
  expect(within(result).getAllByText(note)).toHaveLength(1);
  expect(result).toHaveTextContent('완료 3/3회');
});
