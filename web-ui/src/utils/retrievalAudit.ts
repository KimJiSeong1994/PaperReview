import type { Benchmark, CaseReview, PairedResult } from '../api/researchBenchmarks';
import { plainMarkdown } from './plainMarkdown';

const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);
const accuracy = (n: number, total: number) => (n * 100 / total).toFixed(2) + '%';
const statuses = { supported: '목표 지지', missed: '기준 미달', inconclusive: '근거 부족' };

// Use only aggregate fields. Local questions, study titles, per-case data, run IDs
// and provider credentials must never enter the file.
export function auditMarkdown(item: Benchmark): string {
  const d = item.details;
  const r = d.result;
  if (!r || item.status !== 'completed') throw new Error('완료된 실측만 내보낼 수 있습니다.');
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
  return rows;
}
