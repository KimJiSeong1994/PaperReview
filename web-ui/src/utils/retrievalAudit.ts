import type { Benchmark, CaseReview, Discovery, PairedResult, SearchPath } from '../api/researchBenchmarks';
import { plainMarkdown } from './plainMarkdown';

const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);
const accuracy = (n: number, total: number) => (n * 100 / total).toFixed(2) + '%';
const statuses = { supported: '목표 지지', missed: '기준 미달', inconclusive: '근거 부족' };

export const thresholdNote = '임계값 미만인 문항은 기존 E5와 통합 검색에서 어휘 검색 첫 결과만 씁니다. BM25+ 행에는 원래 후보를 표시합니다.';
export const paths: SearchPath[] = ['lexical', 'incumbent5', 'incumbent', 'hybrid'];
export function pathTitle(name: SearchPath, k: number) {
  if (name === 'lexical') return 'BM25+';
  if (name === 'hybrid') return '통합 검색';
  if (name === 'incumbent5') return '기존 E5 · 5개';
  return '기존 E5 · ' + (k === 5 ? '설정 ' : '') + k + '개';
}

// A v3 receipt must be complete before display, export or local binding.
export function validDiscovery(item: Benchmark) {
  const d = item.details, r = d.result, summary = r?.discovery;
  if (d.program.mode !== 'hybrid') return !summary && d.protocol !== 'paired-top1-v3';
  if (!r || !summary || !r.audit || d.protocol !== 'paired-top1-v3' || d.questions !== r.count) return false;
  const { k, judged_multiple: multiple, paired } = summary;
  const count = (x: number) => Number.isInteger(x) && x >= 0 && x <= r.count;
  if (k !== d.program.top_k || !Number.isInteger(k) || k < 5 || k > 10 || k > d.documents
    || multiple !== d.judged_multiple || !count(multiple) || !paired || !count(paired.wins) || !count(paired.losses)
    || paired.wins + paired.losses > r.count || !Number.isFinite(paired.p_value) || paired.p_value < 0 || paired.p_value > 1
    || ![paired.delta_pp, paired.ci_low_pp, paired.ci_high_pp].every(v => Number.isFinite(v) && Math.abs(v) <= 100)
    || paired.ci_low_pp > paired.ci_high_pp) return false;
  for (const name of paths) {
    const p = summary.paths?.[name];
    if (!p || p.depth !== (name === 'incumbent5' ? 5 : k)
      || ![p.top1, p.top5, p.topk, p.any1, p.any5, p.anyk].every(count)
      || p.top1 > p.top5 || p.top5 > p.topk || p.any1 > p.any5 || p.any5 > p.anyk
      || (p.depth === 5 && (p.top5 !== p.topk || p.any5 !== p.anyk))
      || [p.any1 - p.top1, p.any5 - p.top5, p.anyk - p.topk].some(v => v < 0 || v > multiple)
      || !Number.isFinite(p.mrr) || p.mrr < 0 || p.mrr > 1) return false;
  }
  const { lexical, incumbent5, hybrid } = summary.paths;
  const t = summary.near_ties;
  if (t !== undefined && (!t || t.version !== 'ko-bigram-v1' || ![t.swaps, t.wins, t.losses, t.top1].every(count)
    || t.swaps > r.audit.reranked || t.wins + t.losses > t.swaps || t.losses > hybrid.top1
    || t.wins > hybrid.top5 - hybrid.top1 || t.swaps - t.losses > r.count - hybrid.top1
    || t.top1 !== hybrid.top1 + t.wins - t.losses)) return false;
  return lexical.top1 === r.baseline_correct && lexical.topk === r.count - r.audit.lexical_misses
    && hybrid.top1 === r.candidate_correct && hybrid.topk === r.audit.retrieved
    && paired.wins - paired.losses === hybrid.top1 - incumbent5.top1
    && Math.abs(paired.delta_pp - (paired.wins - paired.losses) * 100 / r.count) < 1e-6;
}

function discoveryLines(summary: Discovery) {
  const { k, paths: scores, paired, judged_multiple: multiple } = summary;
  const lines = [
    '', '## 검색 경로별 정답 순위', '',
    '| 경로 | 후보 수 | 1위 | 5위 이내 | 후보 포함 | MRR |',
    '|---|---:|---:|---:|---:|---:|',
    ...paths.map(name => {
      const p = scores[name];
      return '| ' + [pathTitle(name, k), p.depth, p.top1, p.top5, p.topk, p.mrr.toFixed(3)].join(' | ') + ' |';
    }),
    '', '지정 정답을 찾은 문항 수입니다. MRR은 정답 순위 역수의 평균이며 후보 누락은 0으로 계산합니다.',
    '', '- 기존 E5 후보 5개 대비 통합 검색 1위 차이 · ' + signed(paired.delta_pp) + '%p · 통합만 정답 '
      + paired.wins + '건 · 기존만 정답 ' + paired.losses + '건',
    '- 탐색 비교 · 95% 신뢰구간 ' + signed(paired.ci_low_pp) + ' ~ ' + signed(paired.ci_high_pp)
      + '%p · 양측 McNemar p = ' + paired.p_value.toPrecision(6),
    '- 통합 검색 p95에는 기존 E5 순위 비교 계산이 포함됩니다.',
  ];
  if (summary.near_ties) {
    const t = summary.near_ties;
    lines.push('', '### 한국어 근접 순위 실험', '',
      '통합 검색 기준 1위 정답 ' + scores.hybrid.top1 + '건 → ' + t.top1 + '건 · 순위 교환 ' + t.swaps
      + '건 · 정답으로 변경 ' + t.wins + '건 · 오답으로 변경 ' + t.losses + '건',
      '점수 차이가 0.005 이하인 1·2위의 한국어 표현을 비교했습니다. 사후 실험으로 실측 시간과 채택 판정에서 제외합니다.');
  }
  if (multiple) lines.push('', '### 추가 관련 문헌 포함', '',
    multiple + '문항에 추가 문헌을 지정했습니다. 아래는 전체 문항의 참고 집계이며 판정에는 지정 정답만 사용합니다.', '',
    '| 경로 | 1위 | 5위 이내 | 후보 포함 |', '|---|---:|---:|---:|',
    ...paths.map(name => {
      const p = scores[name];
      return '| ' + [pathTitle(name, k), p.any1, p.any5, p.anyk].join(' | ') + ' |';
    }),
  );
  return lines;
}

// Use only aggregate fields. Local questions, study titles, per-case data, run IDs
// and provider credentials must never enter the file.
export function auditMarkdown(item: Benchmark): string {
  const d = item.details;
  const r = d.result;
  if (!r || item.status !== 'completed') throw new Error('완료된 실측만 내보낼 수 있습니다.');
  if (!validDiscovery(item)) throw new Error('검색 경로별 집계를 확인하세요.');
  const a = r.audit;
  const p = d.program;
  const h = r.hypothesis;
  const lines = [
    '# 집현전 검색 실측 검토 보고서',
    '',
    '## 판정',
    '',
    '- ' + statuses[r.verdict],
    '- 1위 정확도 차이 · ' + signed(r.delta_pp) + '%p',
    '- 짝지은 95% 신뢰구간 · ' + signed(r.ci_low_pp) + '%p ~ ' + signed(r.ci_high_pp) + '%p',
    '- 양측 정확 McNemar 검정 · p = ' + r.p_value.toPrecision(6),
    ...r.reasons.map(s => '- ' + plainMarkdown(s)),
    '',
    '## 측정 조건',
    '',
    ...(d.protocol ? ['- 평가 절차 · ' + plainMarkdown(d.protocol)] : []),
    '- 기준 검색 · ' + plainMarkdown(d.baseline),
    '- 후보 모델 · ' + plainMarkdown(d.model_version),
    '- 문서 ' + d.documents + '건 · 질문 ' + r.count + '건 · 상위 ' + p.top_k + '건 · 분류 임계값 ' + plainMarkdown(p.threshold),
    '- 목표 · 정확도 개선 ' + plainMarkdown(p.minimum_gain) + '%p 이상 · p95 증가 ' + plainMarkdown(p.max_latency_increase) + '% 이내',
    '',
    '| 방식 | 정답 | 1위 정확도 | 검색 p95 |',
    '|---|---:|---:|---:|',
    '| 기준 | ' + r.baseline_correct + ' | ' + accuracy(r.baseline_correct, r.count) + ' | ' + r.baseline_p95_ms + 'ms |',
    '| 후보 | ' + r.candidate_correct + ' | ' + accuracy(r.candidate_correct, r.count) + ' | ' + r.candidate_p95_ms + 'ms |',
    '',
    '- 후보만 정답 ' + r.wins + '건 · 기준만 정답 ' + r.losses + '건 · 모두 정답 ' + r.both_correct + '건 · 모두 오답 ' + r.both_wrong + '건',
    '- p95 변화율 · ' + (r.latency_change_pct === null ? '미확인' : signed(r.latency_change_pct) + '%'),
  ];
  if (a) lines.push(
    '',
    '## 검색 실패 분석',
    '',
    '- 정답 문서 포함 · ' + a.retrieved + ' / ' + r.count + '건 (' + accuracy(a.retrieved, r.count) + ')',
    '- 후보 누락 ' + a.missed_shortlist + '건 · 후보 내 오답 ' + a.within_shortlist_misses + '건',
    '- 어휘 검색 상위 문서에 정답 없음 ' + a.lexical_misses + '건 · 재정렬 대상 ' + a.eligible + '건 · 실제 재정렬 ' + a.reranked + '건',
    '- 결과 없음 · 기준 ' + a.baseline_abstentions + '건 · 후보 ' + a.candidate_abstentions + '건',
    '- 서로 다른 정답 문서 ' + a.distinct_targets + '건',
    ...a.warnings.map(s => '- ' + plainMarkdown(s)),
  );
  if (r.discovery) {
    lines.push(...discoveryLines(r.discovery));
    if (d.routed < r.count) lines.push('', thresholdNote);
  }
  lines.push(
    '',
    '## 해석과 한계',
    '',
    '같은 문항을 두 검색 방식에 적용해 첫 번째 문서가 지정한 정답과 일치하는지 비교했습니다. 분류 점수 계산, 모델 준비와 최종 답변 생성 시간은 제외합니다.',
    '',
    plainMarkdown(r.confidence_method) + '. 독립적인 질문을 사용한 사전 지정 비교 한 건을 가정합니다. 같은 질문으로 후보를 여러 번 고르면 결과를 독립 검증으로 해석하기 어렵습니다.',
    '',
    '## 후속 가설',
    '',
    plainMarkdown(h.question),
    '',
    '- 변경 · ' + plainMarkdown(h.change),
    '- 통제 · ' + plainMarkdown(h.control),
    '- 보류 · ' + plainMarkdown(h.falsifier),
    '',
    '## 파일 대조',
    '',
    '- 문서 SHA-256 · ' + plainMarkdown(d.corpus_sha256),
    '- 질문 SHA-256 · ' + plainMarkdown(d.queries_sha256),
  );
  return lines.join('\n') + '\n';
}

// The server already checked columns and row widths on these exact bytes.
// Keep CSV line breaks inside double quotes in the same logical record.
function csvQuestions(source: string) {
  const rows: string[][] = [];
  let row: string[] = [], value = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      if (quoted && source[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && c === ',') {
      row.push(value);
      value = '';
    } else if (!quoted && (c === '\r' || c === '\n')) {
      rows.push([...row, value]);
      if (c === '\r' && source[i + 1] === '\n') i++;
      row = [];
      value = '';
    } else value += c;
  }
  if (quoted) throw new Error();
  if (row.length || value) rows.push([...row, value]);
  const index = rows.shift()?.indexOf('query') ?? -1;
  return rows.map(fields => fields[index]);
}

export async function localQuestions(file: File, expected: string, count: number): Promise<string[]> {
  if (!globalThis.crypto?.subtle) throw new Error('현재 환경에서 파일 대조를 지원하지 않습니다. HTTPS 환경에서 열어 주세요.');
  if (!file.size || file.size > 1_048_576) throw new Error('1 MiB 이내의 원본 질문 파일을 선택하세요.');
  try {
    const bytes = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (hash === expected) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const questions: unknown[] = text.trimStart().startsWith('[')
        ? JSON.parse(text).map((record: { query: unknown }) => record.query)
        : csvQuestions(text);
      if (questions.length === count && questions.every((q): q is string => typeof q === 'string' && !!q.trim())) {
        return questions.map(q => q.trim());
      }
    }
  } catch {
    // Hide parse errors: they can contain file data.
  }
  throw new Error('실측에 사용한 원본 질문 파일과 일치하지 않습니다. 파일과 판본을 확인하세요.');
}

function ranksMatch(rows: CaseReview[], discovery: Discovery) {
  for (const name of paths) {
    const p = discovery.paths[name];
    const ranks = rows.map(c => c.ranking?.[name]);
    const inRange = (n: number | null) => n === null || (Number.isInteger(n) && n >= 1 && n <= p.depth);
    if (ranks.some(v => !v || !inRange(v.rank) || !inRange(v.relevant_rank)
      || (v.rank !== null && (v.relevant_rank === null || v.relevant_rank > v.rank)))) return false;
    const positions = ranks.flatMap(v => v?.rank ?? []);
    const inclusive = ranks.flatMap(v => v?.relevant_rank ?? []);
    if (positions.length !== p.topk || positions.filter(n => n === 1).length !== p.top1
      || positions.filter(n => n <= 5).length !== p.top5 || inclusive.length !== p.anyk
      || inclusive.filter(n => n === 1).length !== p.any1 || inclusive.filter(n => n <= 5).length !== p.any5
      || Math.abs(positions.reduce((s, n) => s + 1 / n, 0) / rows.length - p.mrr) > 1e-9) return false;
  }
  let wins = 0, losses = 0, changed = 0;
  for (const c of rows) {
    const ranking = c.ranking!;
    const current = ranking.hybrid.rank === 1, old = ranking.incumbent5.rank === 1;
    if (current !== (c.outcome === 'both' || c.outcome === 'win')
      || (ranking.lexical.rank === 1) !== (c.outcome === 'both' || c.outcome === 'loss')
      || c.shortlist_hit !== (ranking.hybrid.rank !== null) || c.lexical_hit !== (ranking.lexical.rank !== null)) return false;
    if (current && !old) wins++;
    if (old && !current) losses++;
    if (paths.some(name => ranking[name].rank !== ranking[name].relevant_rank)) changed++;
  }
  const t = discovery.near_ties;
  const swaps = rows.filter(c => c.near_tie_swap);
  if (t && (rows.some(c => typeof c.near_tie_swap !== 'boolean' || (c.near_tie_swap && !c.reranked))
    || swaps.length !== t.swaps || swaps.filter(c => c.ranking!.hybrid.rank === 2).length !== t.wins
    || swaps.filter(c => c.ranking!.hybrid.rank === 1).length !== t.losses)) return false;
  if (!t && rows.some(c => c.near_tie_swap !== undefined)) return false;
  return wins === discovery.paired.wins && losses === discovery.paired.losses && changed <= discovery.judged_multiple;
}

export function checkedCases(cases: CaseReview[], result: PairedResult) {
  const rows = [...cases].sort((a, b) => a.position - b.position);
  const counts = { win: result.wins, loss: result.losses, both: result.both_correct, neither: result.both_wrong };
  const a = result.audit;
  const mismatch = () => new Error('문항 진단과 요약이 일치하지 않습니다.');
  if (!a || rows.length !== result.count) throw mismatch();
  rows.forEach((c, i) => {
    if (c.position !== i + 1 || !Object.hasOwn(counts, c.outcome) || c.reranked && !c.eligible
      || ((c.outcome === 'both' || c.outcome === 'win') && (!c.shortlist_hit || c.candidate_abstained))
      || ((c.outcome === 'both' || c.outcome === 'loss') && (!c.lexical_hit || c.baseline_abstained))) {
      throw mismatch();
    }
    counts[c.outcome]--;
  });
  if (Object.values(counts).some(v => v !== 0)
    || rows.filter(c => c.shortlist_hit).length !== a.retrieved
    || rows.filter(c => c.reranked).length !== a.reranked
    || rows.filter(c => c.eligible).length !== a.eligible
    || rows.filter(c => !c.lexical_hit).length !== a.lexical_misses
    || rows.filter(c => c.baseline_abstained).length !== a.baseline_abstentions
    || rows.filter(c => c.candidate_abstained).length !== a.candidate_abstentions) throw mismatch();
  if (result.discovery ? !ranksMatch(rows, result.discovery) : rows.some(c => c.ranking !== undefined)) throw mismatch();
  return rows;
}
