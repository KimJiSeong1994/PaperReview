import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import type { Notebook } from '../api/projectWorkspace';
import type { Benchmark, Quote } from '../api/researchBenchmarks';
import ResearchBenchmarks, { type Transfer } from '../components/home/ResearchBenchmarks';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../utils/researchInputs', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/researchInputs')>(),
  readFile: async (file: File) => 'contents of ' + file.name,
}));
const url = '/api/me/research-projects/test/workspace/agent/benchmarks';
const book: Notebook = { revision: 1, cards: [], comparison: [], documents: [], decisions: [],
  hypothesis: '', baseline: '', controls: '', success_criteria: '' };
const updated = vi.fn();
const quote: Quote = {
  program: { mode: 'embedding', title: '검색 비교', threshold: '0', minimum_gain: '1', max_latency_increase: '10',
    max_seconds: 120, top_k: 5, source_run_id: null },
  model_version: 'text-embedding-3-small', baseline: 'BM25+', quote_id: 'locked-quote',
  documents: 8, questions: 12, routed: 12, corpus_sha256: 'x', queries_sha256: 'y',
  budget: { max_tokens: 100, max_calls: 12, max_cost_microusd: 20, usd_per_million: '0.2' },
};
const item: Benchmark = {
  id: 'test1', created_at: '2027-01-01', updated_at: '2027-01-01', status: 'completed', revision: 1,
  details: { ...quote, reason: '', completed_pairs: 12, recorded: false,
    usage: { calls: 12, tokens: 90, cost_microusd: 18, pending: null },
    result: { count: 12, baseline_correct: 11, candidate_correct: 12, delta_pp: 100 / 12,
      wins: 1, losses: 0, both_correct: 11, both_wrong: 0, ci_low_pp: -30.49, ci_high_pp: 42.68,
      p_value: 1, confidence_method: 'Bonferroni', baseline_p95_ms: 2, candidate_p95_ms: 2.1,
      latency_change_pct: 5, verdict: 'inconclusive', reasons: ['추가 표본이 필요합니다.'],
      hypothesis: { question: '다른 표본에서도 개선될까요?', change: '표본 추가', control: '판본 고정', falsifier: '재현 실패' },
    },
  },
};
function harness(benchmarks: Benchmark[] = [], enable = false, parent: Transfer | null = null, hybrid = false) {
  vi.mocked(api.get).mockResolvedValue({ data: { benchmarks, providers: {
    hybrid, minilm: false, embedding: { enabled: enable, model: 'text-embedding-3-small', usd_per_million: '0.2' },
  } } });
  function Panel() {
    const [bar, setBar] = useState<HTMLElement | null>(null);
    const [rail, setRail] = useState<HTMLElement | null>(null);
    return <><aside ref={setRail} /><ResearchBenchmarks id="test" book={book} dirty={false} bar={bar} rail={rail}
      parent={parent} updated={updated} onBusy={vi.fn()} openPlan={vi.fn()} /><footer ref={setBar} /></>;
  }
  render(<Panel />);
}
describe('paired retrieval verification', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it('locks a transferred threshold and leaves local mode as the only choice when other engines are not ready', async () => {
    harness([], false, { id: 'parent1', title: '검색 조건', threshold: '0.80' });
    expect(await screen.findByLabelText('분류 임계값 (0~1)')).toBeDisabled();
    expect(screen.getByLabelText('분류 임계값 (0~1)')).toHaveValue('0.80');
    expect(screen.getByRole('option', { name: /OpenAI/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /MiniLM/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /통합 검색/ })).toBeDisabled();
    expect(screen.getByLabelText('후보 재정렬 모델')).toHaveValue('tfidf');
    expect(api.post).not.toHaveBeenCalled();
  });
  it('keeps hybrid local, bounds the comparison depth and distinguishes alternative judgments', async () => {
    harness([], false, null, true);
    await waitFor(() => expect(screen.getByRole('option', { name: /통합 검색/ })).toBeEnabled());
    fireEvent.click(screen.getByText('예시 채우기'));
    fireEvent.change(screen.getByLabelText('후보 재정렬 모델'), { target: { value: 'hybrid' } });
    const field = screen.getByLabelText('상위 문서 수 (5~10)');
    expect(field).toHaveValue('5');
    expect(screen.getByText(/relevant_ids/)).toBeInTheDocument();
    for (const value of ['4', '11']) {
      fireEvent.change(field, { target: { value } });
      expect(screen.getByText('전송 범위와 비용 확인')).toBeDisabled();
    }
    fireEvent.change(field, { target: { value: '8' } });
    fireEvent.click(screen.getByLabelText('문항별 진단 저장'));
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ...quote, protocol: 'paired-top1-v3', judged_multiple: 3,
      program: { ...quote.program, mode: 'hybrid', top_k: 8, case_review: true } } });
    fireEvent.click(screen.getByText('전송 범위와 비용 확인'));
    expect(await screen.findByText('승인하고 실측')).toBeEnabled();
    expect(api.post).toHaveBeenCalledWith(url + '/quote', expect.objectContaining({
      program: expect.objectContaining({ mode: 'hybrid', top_k: 8, case_review: true }),
    }));
    expect(screen.getByText(/추가 관련 문헌 3문항/)).toBeVisible();
    expect(screen.getByText(/서버 안에서만 계산/)).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
  it('requires explicit consent and sufficient limits before sending a paid approval', async () => {
    harness([], true);
    await waitFor(() => expect(screen.getByRole('option', { name: /OpenAI/ })).toBeEnabled());
    fireEvent.click(screen.getByText('예시 채우기'));
    fireEvent.change(screen.getByLabelText('후보 재정렬 모델'), { target: { value: 'embedding' } });
    vi.mocked(api.post).mockResolvedValueOnce({ data: quote });
    fireEvent.click(screen.getByText('전송 범위와 비용 확인'));
    const start = await screen.findByText('승인하고 실측');
    expect(api.post).toHaveBeenCalledWith(url + '/quote', expect.objectContaining({ revision: 1 }));
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('비용 한도 (USD)'), { target: { value: '0.000019' } });
    expect(start).toBeDisabled();
    fireEvent.change(screen.getByLabelText('비용 한도 (USD)'), { target: { value: '0.000020' } });
    fireEvent.change(screen.getByLabelText('토큰 한도'), { target: { value: '99' } });
    expect(start).toBeDisabled();
    fireEvent.change(screen.getByLabelText('토큰 한도'), { target: { value: '100' } });
    expect(api.post).toHaveBeenCalledTimes(1);
    vi.mocked(api.post).mockRejectedValueOnce({ response: { data: { detail: '단가 변경' } } });
    fireEvent.click(start);
    await screen.findByText('단가 변경');
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post).toHaveBeenLastCalledWith(url + '/start', expect.objectContaining({
      confirm: true, allow_external: true, max_cost_microusd: 20, max_tokens: 100, quote_id: 'locked-quote',
    }));
  });
  it('keeps an inconclusive gain out of the notebook and requires fresh files for the next hypothesis', async () => {
    harness([item]);
    expect(await screen.findByText('근거 부족')).toBeVisible();
    expect(screen.getByText('+8.33%p')).toBeVisible();
    expect(screen.getByText('-30.49 ~ +42.68%p')).toBeVisible();
    fireEvent.click(screen.getByText('후속 실측 준비'));
    expect(screen.getByLabelText('실측 이름')).toHaveValue('다른 표본에서도 개선될까요?');
    expect(screen.getByText('전송 범위와 비용 확인')).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
  });
  it('records only a completed result on request, with no file replay', async () => {
    harness([item]);
    const saved = { ...item, details: { ...item.details, recorded: true } };
    vi.mocked(api.post).mockResolvedValue({ data: { benchmark: saved, workspace: { ...book, revision: 2 } } });
    fireEvent.click(await screen.findByText('결과와 가설 기록'));
    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    expect(api.post).toHaveBeenCalledWith(url + '/test1/record', { revision: 1, confirm: true });
  });
});
