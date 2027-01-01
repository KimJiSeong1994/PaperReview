import type { Notebook } from '../api/projectWorkspace';
import type { EvidenceCard } from './projectEvidence';
import { analyzePair, blankExperiment, summarizeRuns, type Experiment } from './experimentMath';
import { plainMarkdown } from './plainMarkdown';

export const units: Experiment['unit'][] = ['', '%', '%p', 'score', 'ms', 'ms/query', 's', 'GB', 'MB', 'tokens'];
export const changeUnit = (unit: Experiment['unit']) => unit === '%' ? '%p' : unit;
export const directionLabels = { '': '방향 선택', higher: '높을수록 좋음', lower: '낮을수록 좋음' };
export const verdictLabels = { met: '기준 충족', missed: '기준 미달', pending: '판정 대기' };

export function armName(card: EvidenceCard) {
  return card.passage?.key === card.key && card.passage.row ? card.passage.row : card.title || '자료 확인 필요';
}

export function hasRuns(experiment: Experiment) {
  return experiment.runs.some(r => !!(r.baseline || r.candidate));
}

export function linkedPair(book: Notebook) {
  const keys = book.experiment?.source_keys ?? [];
  return keys.flatMap(key => book.cards.filter(card => card.key === key));
}

export function matchesPlan(book: Notebook, base: EvidenceCard, other: EvidenceCard) {
  const keys = book.experiment?.source_keys;
  return keys?.[0] === base.key && keys[1] === other.key;
}

export function draftPair(base: EvidenceCard, other: EvidenceCard) {
  const result = analyzePair(base, other);
  const conditional = result.status === 'conditional';
  const matched = result.controlRows.filter(row => row.status === 'match' && !['metric', 'unit'].includes(row.key));
  const checks = result.controlRows.filter(row => row.status !== 'match' && !['metric', 'unit'].includes(row.key));
  // Copy experiment labels and common controls only after an explicit action. No snippets or results.
  return {
    baseline: armName(base),
    controls: [
      ...matched.map(row => row.label + ' · ' + row.left),
      ...checks.map(row => row.label + ' · ' + (row.status === 'missing' ? '확인 필요' : '동일 조건으로 맞추기')),
    ].join('\n').slice(0, 2000),
    experiment: {
      ...blankExperiment(),
      candidate: armName(other).slice(0, 250),
      metric: conditional ? result.metric.slice(0, 120) : '',
      unit: conditional ? result.unit : '',
      source_keys: [base.key, other.key],
    } satisfies Experiment,
  };
}

export function assessExperiment(exp: Experiment, baseline: string) {
  const summary = summarizeRuns(exp);
  const ready = !!(baseline.trim() && exp.candidate.trim() && exp.unit && exp.metric.trim()
    && baseline.trim() !== exp.candidate.trim());
  return ready ? { ...summary, ready } : {
    ...summary, ready, delta: null, relative: null, range: null, hits: null, verdict: 'pending' as const,
  };
}

export function consistency(summary: ReturnType<typeof assessExperiment>) {
  if (!summary.range) return '';
  const count = summary.hits == null ? '' : ' · ' + summary.completed + '회 중 ' + summary.hits + '회 목표 충족';
  return '회차별 차이 ' + summary.range + count;
}

export function experimentLines(exp: Experiment | undefined, baseline: string) {
  if (!exp) return [];
  const summary = assessExperiment(exp, baseline);
  const lines = [
    exp.candidate && '후보 방법 · ' + exp.candidate,
    exp.metric && '평가 지표 · ' + exp.metric + (exp.unit ? ' (' + exp.unit + ')' : ''),
    exp.direction && '목표 방향 · ' + directionLabels[exp.direction],
    exp.minimum_gain && '최소 개선 폭 · ' + exp.minimum_gain + changeUnit(exp.unit),
    '계획 반복 · ' + exp.repetitions + '회',
  ].filter(Boolean).map(line => '- ' + plainMarkdown(line));
  if (hasRuns(exp)) {
    lines.push('', '### 자체 측정', '');
    exp.runs.forEach((r, i) => {
      if (r.baseline || r.candidate) lines.push(`- ${i + 1}회 · 기준 ${r.baseline || '미입력'} / 후보 ${r.candidate || '미입력'}`);
    });
    if (!summary.error && summary.delta != null) {
      lines.push(`- 완료한 ${summary.completed}쌍의 평균 차이 · ${summary.delta} · ${verdictLabels[summary.verdict]}`);
      if (summary.range) lines.push('- ' + consistency(summary));
    }
  }
  return lines;
}
