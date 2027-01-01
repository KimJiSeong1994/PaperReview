import {
  decimalScale, displayAmount, inspectPair, measurementUnits, parseAmount, relativeChange, rounded,
  type EvidenceCard, type MeasurementUnit,
} from './projectEvidence';

export type Experiment = {
  candidate: string;
  metric: string;
  unit: '' | 'score' | MeasurementUnit;
  direction: '' | 'higher' | 'lower';
  minimum_gain: string;
  repetitions: number;
  runs: { baseline: string; candidate: string }[];
  source_keys: string[];
};

export function blankExperiment(): Experiment {
  return { candidate: '', metric: '', unit: '', direction: '', minimum_gain: '', repetitions: 3, runs: [], source_keys: [] };
}

type Verdict = 'met' | 'missed' | 'pending';
type Unit = Experiment['unit'];
type Direction = Experiment['direction'];

function withUnit(number: bigint, unit: Unit, signed = false) {
  return displayAmount(number, signed) + (unit === 'score' ? '점' : unit);
}

function threshold(input: string, unit: Unit) {
  if (input.startsWith('-')) return null;
  const value = parseAmount(input);
  return value === null || (unit === '%' && value > 100n * decimalScale) ? null : value;
}

function verdict(delta: bigint, count: bigint, direction: Direction, minimumGain: string, unit: Unit): Verdict {
  if (!unit || (direction !== 'higher' && direction !== 'lower')) return 'pending';
  const limit = threshold(minimumGain, unit);
  if (limit == null) return 'pending';
  const improvement = direction === 'higher' ? delta : -delta;
  return improvement >= limit * count ? 'met' : 'missed';
}

export function analyzePair(base: EvidenceCard, other: EvidenceCard) {
  const { amounts, ...pair } = inspectPair(base, other);
  if (!amounts) return { ...pair, delta: null, relative: null };
  const delta = amounts.right - amounts.left;
  return {
    ...pair,
    delta: withUnit(delta, pair.unit === '%' ? '%p' : pair.unit, true),
    relative: relativeChange(delta, amounts.left, pair.unit),
  };
}

export function targetVerdict(
  base: EvidenceCard, other: EvidenceCard, direction: Direction, minimumGain: string,
): Verdict {
  const { amounts, unit } = inspectPair(base, other);
  return amounts ? verdict(amounts.right - amounts.left, 1n, direction, minimumGain, unit) : 'pending';
}

export function inputError(design: Experiment): string | null {
  if (Array.from(design.candidate).length > 250 || Array.from(design.metric).length > 120) {
    return '후보는 250자, 지표는 120자까지 입력하세요.';
  }
  if (design.source_keys.length && (design.source_keys.length !== 2 || design.source_keys[0] === design.source_keys[1])) {
    return '기준과 후보에 서로 다른 근거 두 건을 연결하세요.';
  }
  if (!Number.isInteger(design.repetitions) || design.repetitions < 1 || design.repetitions > 30) {
    return '반복 횟수는 1~30 사이의 정수로 입력하세요.';
  }
  if (design.runs.length > design.repetitions) return '반복 횟수보다 많은 측정값이 있습니다.';
  if (design.unit && design.unit !== 'score' && !measurementUnits.includes(design.unit)) return '사용할 단위를 선택하세요.';
  if (design.direction && !['higher', 'lower'].includes(design.direction)) return '개선 방향을 선택하세요.';
  if (design.minimum_gain && threshold(design.minimum_gain, design.unit) == null) {
    return design.unit === '%' ? '최소 개선 폭은 0~100 사이의 %p 값으로 입력하세요.' : '최소 개선 폭은 0 이상의 숫자로 입력하세요.';
  }
  for (const [i, row] of design.runs.entries()) {
    for (const field of ['baseline', 'candidate'] as const) {
      if (row[field] === '') continue;
      const label = (i + 1) + '회차 ' + (field === 'baseline' ? '기준' : '후보') + ' 값';
      const amount = parseAmount(row[field]);
      if (amount == null) return label + '에 정수 15자리, 소수 12자리 이내의 숫자만 입력하세요.';
      if (design.unit === '%' && (amount < 0n || amount > 100n * decimalScale)) return label + '은 0~100 사이여야 합니다.';
      if (amount < 0n && design.unit && design.unit !== 'score' && design.unit !== '%p') return label + '은 음수일 수 없습니다.';
    }
  }
  return null;
}

type Summary = {
  completed: number;
  range: string | null;
  hits: number | null;
  baseline: string | null;
  candidate: string | null;
  delta: string | null;
  relative: string | null;
  verdict: Verdict;
  error: string | null;
};

export function summarizeRuns(design: Experiment): Summary {
  const error = inputError(design);
  const result: Summary = {
    completed: 0, range: null, hits: null, baseline: null, candidate: null, delta: null, relative: null, verdict: 'pending', error,
  };
  if (error) return result;
  const differences: bigint[] = [];
  let left = 0n;
  let right = 0n;
  for (const run of design.runs) {
    const a = parseAmount(run.baseline);
    const b = parseAmount(run.candidate);
    if (a == null || b == null) continue;
    differences.push(b - a);
    result.completed++;
    left += a;
    right += b;
  }
  if (!result.completed) return result;
  const count = BigInt(result.completed);
  const delta = right - left;
  result.baseline = withUnit(rounded(left, count), design.unit);
  result.candidate = withUnit(rounded(right, count), design.unit);
  const differenceUnit = design.unit === '%' ? '%p' : design.unit;
  result.delta = withUnit(rounded(delta, count), differenceUnit, true);
  if (differences.length > 1) {
    const low = differences.reduce((a, b) => a < b ? a : b);
    const high = differences.reduce((a, b) => a > b ? a : b);
    result.range = withUnit(low, differenceUnit, true) + ' ~ ' + withUnit(high, differenceUnit, true);
  }
  result.relative = relativeChange(delta, left, design.unit);
  if (result.completed === design.repetitions && design.metric.trim()) {
    const assess = (difference: bigint, n: bigint) => verdict(difference, n, design.direction, design.minimum_gain, design.unit);
    result.verdict = assess(delta, count);
    if (result.verdict !== 'pending') result.hits = differences.filter(d => assess(d, 1n) === 'met').length;
  }
  return result;
}
