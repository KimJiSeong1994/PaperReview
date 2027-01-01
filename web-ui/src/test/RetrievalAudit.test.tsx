import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBenchmarkCases, type Benchmark, type CaseReview } from '../api/researchBenchmarks';
import RetrievalAudit from '../components/home/RetrievalAudit';
import { auditMarkdown, checkedCases, localQuestions } from '../utils/retrievalAudit';

vi.mock('../api/researchBenchmarks', () => ({ getBenchmarkCases: vi.fn() }));

const cases: CaseReview[] = [
  { position: 1, outcome: 'win', eligible: true, reranked: true, lexical_hit: false, shortlist_hit: true,
    baseline_abstained: true, candidate_abstained: false },
  { position: 2, outcome: 'neither', eligible: false, reranked: false, lexical_hit: false, shortlist_hit: false,
    baseline_abstained: false, candidate_abstained: false },
  { position: 3, outcome: 'loss', eligible: true, reranked: true, lexical_hit: true, shortlist_hit: true,
    baseline_abstained: false, candidate_abstained: false },
];
const csv = '\uFEFFquery_id,query,expected_id,route_score\r\nQ1,"개선, 문항",A,1\r\nQ2,"두 ""인용""\n줄",B,0\r\nQ3,비공개 문항,C,1\r\n';
const item: Benchmark = {
  id: 'hidden-run-id', revision: 2, created_at: '2027-01-01', updated_at: '2027-01-01', status: 'completed',
  details: {
    program: { title: '개인 실험명', case_review: true, mode: 'tfidf', source_run_id: 'hidden-parent-id',
      threshold: '0.8', top_k: 3, minimum_gain: '2', max_latency_increase: '10', max_seconds: 120 },
    model_version: 'tfidf-v1', baseline: 'BM25+', documents: 4, questions: 3, routed: 2, protocol: 'paired-top1-v2',
    corpus_sha256: 'b'.repeat(64), queries_sha256: 'a'.repeat(64), quote_id: 'hidden-quote-id',
    budget: { max_calls: 0, max_cost_microusd: 0, max_tokens: 0, usd_per_million: null },
    usage: { pending: null, cost_microusd: 0, calls: 0, tokens: 0 }, reason: '', recorded: false, completed_pairs: 3,
    result: { count: 3, baseline_correct: 1, candidate_correct: 1, wins: 1, losses: 1, both_correct: 0, both_wrong: 1,
      delta_pp: 0, ci_low_pp: -83.52, ci_high_pp: 83.52, confidence_method: 'paired', p_value: 1,
      baseline_p95_ms: 4, candidate_p95_ms: 4.2, latency_change_pct: 5, verdict: 'missed', reasons: ['최소 목표 미달'],
      hypothesis: { question: '무엇이 달라질까?', change: '<img src="x">\n![x](secret)', control: '같은 판본', falsifier: '지연 초과' },
      audit: {
        eligible: 2, reranked: 2, baseline_abstentions: 1, candidate_abstentions: 0, retrieved: 2, lexical_misses: 2,
        missed_shortlist: 1, within_shortlist_misses: 1, distinct_targets: 3,
        by_outcome: { win: 1, loss: 1, both: 0, neither: 1 }, warnings: ['후보 확인 필요'],
      },
    },
  },
};

function hybridFixture() {
  const study = structuredClone(item);
  const d = study.details;
  const result = d.result!;
  d.protocol = 'paired-top1-v3';
  d.documents = 10;
  d.program.mode = 'hybrid';
  d.program.top_k = 10;
  d.judged_multiple = 1;
  const missed = { rank: null, relevant_rank: null };
  const first = { rank: 1, relevant_rank: 1 };
  const ranked: CaseReview[] = [
    { ...cases[0], ranking: { lexical: missed, incumbent5: missed, incumbent: { rank: 8, relevant_rank: 8 }, hybrid: first } },
    { ...cases[1], ranking: { lexical: missed, incumbent5: missed, incumbent: missed, hybrid: missed } },
    { ...cases[2], ranking: { lexical: first, incumbent5: first, incumbent: first, hybrid: { rank: 2, relevant_rank: 1 } } },
  ];
  const path = { depth: 10, top1: 1, top5: 1, topk: 1, any1: 1, any5: 1, anyk: 1, mrr: 1 / 3 };
  result.discovery = {
    k: 10, judged_multiple: 1,
    paths: { lexical: path, incumbent5: { ...path, depth: 5 },
      incumbent: { ...path, topk: 2, anyk: 2, mrr: 1.125 / 3 },
      hybrid: { ...path, top5: 2, topk: 2, any1: 2, any5: 2, anyk: 2, mrr: 0.5 } },
    paired: { wins: 1, losses: 1, delta_pp: 0, ci_low_pp: -83.52, ci_high_pp: 83.52, p_value: 1 },
  };
  return { study, result, ranked };
}

function file(text: string) {
  const bytes = new TextEncoder().encode(text);
  return { size: bytes.length, arrayBuffer: async () => bytes.buffer } as File;
}

describe('retrieval case audit', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
    vi.stubGlobal('crypto', webcrypto);
    vi.mocked(getBenchmarkCases).mockResolvedValue([...cases].reverse());
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function digest(text: string) {
    const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  it('only loads cases on demand, matches CSV bytes including BOM and hides local text on close', async () => {
    const study = { ...item, details: { ...item.details, queries_sha256: await digest(csv) } };
    render(<RetrievalAudit id="study1" item={study} />);
    expect(screen.getByText('후보 확인 필요')).toBeVisible();
    expect(getBenchmarkCases).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('문항별 진단 보기'));
    const rows = within(await screen.findByRole('list', { name: '문항별 결과' }));
    expect(getBenchmarkCases).toHaveBeenCalledWith('study1', item.id);
    expect(rows.getAllByRole('listitem')).toHaveLength(2);
    expect(rows.queryByText('1번')).toBeNull();
    const input = screen.getByLabelText('내 질문 파일 연결');
    fireEvent.change(input, { target: { files: [file(csv.slice(1))] } });
    await screen.findByText(/원본 질문 파일과 일치하지/);
    expect(screen.queryByText('비공개 문항')).toBeNull();
    fireEvent.change(input, { target: { files: [file(csv)] } });
    expect(await screen.findByText('비공개 문항')).toBeVisible();
    expect(rows.getByText('두 "인용" 줄')).toBeVisible();
    fireEvent.click(screen.getByText('개선 1'));
    expect(rows.getByText('개선, 문항')).toBeVisible();
    expect(getBenchmarkCases).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('문항별 진단 접기'));
    expect(screen.queryByText('개선, 문항')).toBeNull();
    fireEvent.click(screen.getByText('문항별 진단 보기'));
    await screen.findByLabelText('내 질문 파일 연결');
    expect(screen.queryByText('개선, 문항')).toBeNull();
  });

  it('shows four ranked paths, optional inclusive hits and primary ranks without exporting individual rows', async () => {
    const { study, ranked } = hybridFixture();
    vi.mocked(getBenchmarkCases).mockResolvedValue(ranked);
    render(<RetrievalAudit id="test" item={study} />);
    const table = within(screen.getByRole('table', { name: '검색 경로별 정답 순위' }));
    expect(table.getAllByRole('row')).toHaveLength(5);
    expect(table.getByText('0.500')).toBeVisible();
    expect(screen.getByText(/임계값 미만인 문항/)).toBeVisible();
    expect(table.getByText('기존 E5 · 5개')).toBeVisible();
    expect(table.getByText('기존 E5 · 10개')).toBeVisible();
    expect(screen.getByText(/추가 관련 문헌 포함/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('문항별 진단 보기'));
    const list = within(await screen.findByRole('list', { name: '문항별 결과' }));
    expect(list.getByText(/통합 검색 2위/)).toBeVisible();
    expect(list.getByText(/관련 문헌 포함 1위/)).toBeVisible();
    const text = auditMarkdown(study);
    expect(text).toContain('검색 경로별 정답 순위');
    expect(text).toContain('기존 E5 · 10개');
    expect(text).toContain('0.500');
    expect(text).toContain('추가 관련 문헌 포함');
    expect(text).not.toMatch(/비공개 문항|개인 실험명|hidden-|3번/);
  });

  it('separates close score experiments from the primary verdict and validates changed ranks', async () => {
    const { study, ranked, result } = hybridFixture();
    result.discovery!.near_ties = { version: 'ko-bigram-v1', swaps: 1, wins: 1, losses: 0, top1: 2 };
    ranked.forEach((row, index) => { row.near_tie_swap = index === 2; });
    vi.mocked(getBenchmarkCases).mockResolvedValue(ranked);
    render(<RetrievalAudit id="test" item={study} />);
    expect(screen.getByText(/한국어 근접 순위 실험/)).toBeVisible();
    expect(auditMarkdown(study)).toContain('1위 정답 1건 → 2건');
    fireEvent.click(screen.getByText('문항별 진단 보기'));
    expect(await screen.findByText(/실험에서 2위 → 1위/)).toBeVisible();
    ranked[1].near_tie_swap = true;
    expect(() => checkedCases(ranked, result)).toThrow();
    result.discovery!.near_ties.top1 = 3;
    expect(() => auditMarkdown(study)).toThrow();
  });

  it('rejects incomplete, out-of-depth and inconsistent rank receipts before attaching text', () => {
    const { study, result, ranked } = hybridFixture();
    expect(checkedCases(ranked, result)).toEqual(ranked);
    expect(() => checkedCases(cases, result)).toThrow();
    expect(() => checkedCases(ranked, item.details.result!)).toThrow();
    for (const rank of [0, 11, 1.5, null, 3]) {
      const stale = structuredClone(ranked);
      stale[2].ranking!.hybrid.rank = rank;
      expect(() => checkedCases(stale, result)).toThrow();
    }
    ranked[2].ranking!.hybrid.relevant_rank = 3;
    expect(() => checkedCases(ranked, result)).toThrow();
    delete result.discovery;
    render(<RetrievalAudit id="test" item={study} />);
    expect(screen.queryByText('문항별 진단 보기')).toBeNull();
    expect(() => auditMarkdown(study)).toThrow();
  });

  it('supports JSON arrays but never maps a partial file', async () => {
    const raw = JSON.stringify([{ query: '질문 A' }, { query: '질문 B' }]);
    const hash = await digest(raw);
    await expect(localQuestions(file(raw), hash, 2)).resolves.toEqual(['질문 A', '질문 B']);
    await expect(localQuestions(file(raw), hash, 3)).rejects.toThrow('일치하지 않습니다');
    vi.stubGlobal('crypto', {});
    await expect(localQuestions(file(raw), hash, 2)).rejects.toThrow('HTTPS');
  });

  it('rejects stale or inconsistent positions and aggregate counts', () => {
    const result = item.details.result!;
    expect(checkedCases([...cases].reverse(), result)).toEqual(cases);
    expect(() => checkedCases([cases[0], cases[0], cases[2]], result)).toThrow();
    expect(() => checkedCases([...cases.slice(0, 2), { ...cases[2], shortlist_hit: false }], result)).toThrow();
    expect(() => checkedCases([...cases.slice(0, 2), { ...cases[2], outcome: 'both' }], result)).toThrow();
  });

  it('does not expose case tools on records without prior consent or unfinished measurements', () => {
    const d = item.details;
    const view = render(<RetrievalAudit id="study1" item={{ ...item, details: { ...d, program: { ...d.program, case_review: false } } }} />);
    expect(screen.queryByText('문항별 진단 보기')).toBeNull();
    expect(screen.getByText('검토 보고서 받기')).toBeVisible();
    view.rerender(<RetrievalAudit id="study1" item={{ ...item, status: 'failed' }} />);
    expect(screen.queryByText('검토 보고서 받기')).toBeNull();
    expect(getBenchmarkCases).not.toHaveBeenCalled();
  });

  it('keeps reports aggregate-only with signed changes and safe Markdown', () => {
    const text = auditMarkdown(item);
    expect(text).toContain('후보 누락 1건 · 후보 내 오답 1건');
    expect(text).toContain('-83.52%p ~ +83.52%p');
    expect(text).toContain('McNemar');
    expect(text).toContain('tfidf-v1');
    expect(text).toContain('a'.repeat(64));
    expect(text).not.toMatch(/비공개 문항|개인 실험명|hidden-|<img|!\[x\]/);
    expect(() => auditMarkdown({ ...item, status: 'running' })).toThrow();
  });
});
