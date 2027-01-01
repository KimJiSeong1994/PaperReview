import { describe, expect, it } from 'vitest';
import { analyzePair, blankExperiment, inputError, summarizeRuns, targetVerdict, type Experiment } from '../utils/experimentMath';
import { compareEvidence, type EvidenceCard, type Passage } from '../utils/projectEvidence';

const controls = { dataset: 'D', split: 'test', model: '8B', budget: '5 passages', protocol: 'accuracy' };
function cell(row: string, value: string, changes: Partial<Passage> = {}): EvidenceCard {
  const column = changes.column ?? 'Recall';
  return {
    key: row, id: 'session', title: 'Title', kind: 'review', note: '',
    passage: {
      key: row, text: row + ' | ' + column + ' | ' + value, verification_status: 'verified', type: 'table_cell',
      table: 'Table 4', paper_id: 'id', page: 20, value, column, row, conditions: controls, ...changes,
    },
  };
}

describe('numerical drilldown', () => {
  const base = cell('A', '72.50%');
  const candidate = cell('B', '74.25%');
  it('distinguishes percentage points, relative percent and a user-specified improvement', () => {
    const pair = analyzePair(base, candidate);
    expect(pair).toMatchObject({
      baseline: '72.50%', candidate: '74.25%', metric: 'Recall', unit: '%',
      delta: '+1.75%p', relative: '+2.41%', status: 'conditional',
    });
    expect(pair.controlRows.map(r => r.key)).toEqual(['metric', 'unit', 'dataset', 'split', 'model', 'budget', 'protocol']);
    expect(pair.controlRows.every(r => r.status === 'match')).toBe(true);
    expect(targetVerdict(base, candidate, 'higher', '1.75')).toBe('met');
    expect(targetVerdict(base, candidate, 'lower', '1.75')).toBe('missed');
    expect(targetVerdict(candidate, base, 'lower', '1.750000000001')).toBe('missed');
    expect(targetVerdict(candidate, base, 'lower', '1.75')).toBe('met');
    expect(targetVerdict(base, candidate, '', '1.75')).toBe('pending');
    expect(targetVerdict(base, candidate, 'higher', '')).toBe('pending');
    expect(targetVerdict(base, candidate, 'higher', '-1')).toBe('pending');
    expect(targetVerdict(base, candidate, 'higher', '101')).toBe('pending');
    expect(analyzePair(candidate, base).delta).toBe('-1.75%p');
  });

  it('inherits explicit header units and will not divide by a zero or non-ratio baseline', () => {
    const a = cell('A', '125', { column: 'Latency (ms)' });
    const b = cell('B', '100', { column: 'Latency (ms)' });
    expect(analyzePair(a, b)).toMatchObject({ baseline: '125ms', candidate: '100ms', delta: '-25ms', relative: '-20%' });
    expect(targetVerdict(a, b, 'lower', '25')).toBe('met');
    expect(analyzePair(cell('A', '0%'), candidate).relative).toBeNull();
    expect(analyzePair(cell('A', '1%p'), cell('B', '-2%p'))).toMatchObject({ delta: '-3%p', relative: null });
    expect(analyzePair(cell('A', '0%'), cell('B', '0%')).delta).toBe('0%p');
  });

  it.each([
    ['dataset', cell('B', '72%', { conditions: { ...controls, dataset: 'Other' } })],
    ['unit', cell('B', '72ms')],
    ['scale', cell('Variant 70B', '72%')],
    ['metric', cell('B', '72%', { column: 'Precision' })],
  ] as const)('explains a %s conflict without offering arithmetic', (name, b) => {
    const pair = analyzePair(base, b);
    expect(pair.controlRows.find(r => r.key === name)?.status).toBe('mismatch');
    expect(pair).toMatchObject({ status: 'hold', delta: null, relative: null });
    expect(targetVerdict(base, b, 'higher', '0')).toBe('pending');
    expect(compareEvidence(base, b).text).toBe('비교 보류 · ' + pair.reason);
  });

  it('reports all missing and mismatched controls, never recovering a stale value', () => {
    const held = analyzePair(base, cell('B', '76%', { conditions: { ...controls, model: 'N/A', split: 'dev' } }));
    expect(held.controlRows.find(r => r.key === 'model')).toMatchObject({ status: 'missing', right: '—' });
    expect(held.controlRows.find(r => r.key === 'split')?.status).toBe('mismatch');
    const copied = analyzePair(cell('Base 70B', '72%'), cell('Variant 70B', '75%'));
    expect(copied.controlRows.find(r => r.key === 'scale')).toMatchObject({
      status: 'mismatch', left: '조건 8B', right: '행 70B',
    });
    const stale = analyzePair(base, { ...candidate, key: 'changed' });
    expect(stale).toMatchObject({ candidate: '—', status: 'hold', delta: null, relative: null });
    expect(JSON.stringify(stale)).not.toContain('74.25');
  });
});

describe('paired run arithmetic', () => {
  const trial = (patch: Partial<Experiment> = {}): Experiment => ({
    ...blankExperiment(), metric: 'Latency', unit: 'ms', minimum_gain: '1', direction: 'lower',
    repetitions: 2, runs: [{ baseline: '10', candidate: '8' }, { baseline: '20', candidate: '18' }], ...patch,
  });

  it('uses paired observations only and changes no recorded input', () => {
    const empty = blankExperiment();
    expect(inputError(empty)).toBeNull();
    expect(summarizeRuns(empty)).toMatchObject({ completed: 0, delta: null, relative: null, verdict: 'pending' });
    const draft = trial({ runs: [{ baseline: '100', candidate: '' }, { baseline: '20', candidate: '18' }] });
    expect(summarizeRuns(draft)).toEqual({
      completed: 1, range: null, hits: null, baseline: '20ms', candidate: '18ms', delta: '-2ms', relative: '-10%', verdict: 'pending', error: null,
    });
    expect(draft.runs[0].candidate).toBe('');
    expect(summarizeRuns(trial())).toMatchObject({
      completed: 2, baseline: '15ms', candidate: '13ms', delta: '-2ms', relative: '-13.33%', verdict: 'met',
    });
  });
  it('separates meeting the mean target from meeting it in every paired run', () => {
    const mixed = trial({ runs: [{ baseline: '20', candidate: '16' }, { baseline: '10', candidate: '12' }] });
    expect(summarizeRuns(mixed)).toMatchObject({
      verdict: 'met', delta: '-1ms', range: '-4ms ~ +2ms', hits: 1,
    });
    expect(summarizeRuns({ ...mixed, repetitions: 3 })).toMatchObject({ verdict: 'pending', hits: null });
    expect(summarizeRuns({ ...mixed, direction: 'higher', minimum_gain: '1.01' })).toMatchObject({
      verdict: 'missed', hits: 1,
    });
  });
  it('uses exact rational targets and never compares a rounded display number', () => {
    const runs = ['1', '1', '2'].map(candidate => ({ baseline: '0', candidate }));
    const test = trial({ unit: '%', direction: 'higher', runs, repetitions: 3 });
    expect(summarizeRuns(test)).toMatchObject({
      candidate: '1.333333333333%', delta: '+1.333333333333%p', relative: null, verdict: 'met',
    });
    const roundedUp = trial({ ...test, minimum_gain: '1.666666666667', runs: [
      ...runs.slice(1), { baseline: '0', candidate: '2' },
    ] });
    expect(summarizeRuns(roundedUp)).toMatchObject({ delta: '+1.666666666667%p', verdict: 'missed' });
    expect(summarizeRuns(trial({ repetitions: 1, minimum_gain: '0.000000000001',
      runs: [{ baseline: '999999999999999.999999999999', candidate: '999999999999999.999999999998' }],
    }))).toMatchObject({ delta: '-0.000000000001ms', verdict: 'met' });
  });
  it('accepts signed points, skips ratio change, and distinguishes zero and empty targets', () => {
    const inputs = trial({ unit: 'score', direction: 'higher', minimum_gain: '0', repetitions: 1,
      runs: [{ baseline: '-0.1', candidate: '-0.1' }] });
    expect(summarizeRuns(inputs)).toMatchObject({ baseline: '-0.1점', delta: '0점', relative: null, verdict: 'met' });
    for (const patch of [{ minimum_gain: '' }, { direction: '' }, { metric: '  ' }, { unit: '' }] as const) {
      expect(summarizeRuns({ ...inputs, ...patch }).verdict).toBe('pending');
    }
  });
  it.each(['0.0000000000001', '-1', '1E2', '--2', '1.2.3', '1,000', '1%', ' 1', '1 ', '1.', 'NaN', '1234567890123456'])(
    'rejects malformed or negative duration %s even in an unfinished row', raw => {
      expect(inputError(trial({ runs: [{ baseline: raw, candidate: '' }] }))).toBeTruthy();
      expect(summarizeRuns(trial({ minimum_gain: raw }))).toMatchObject({ verdict: 'pending', delta: null });
    });
  const invalidCases: Partial<Experiment>[] = [
    { repetitions: 0 }, { repetitions: 31 }, { repetitions: 1.5 }, { repetitions: 1 },
    { unit: '%', minimum_gain: '100.00001' }, { minimum_gain: '-0' },
    { unit: '%', runs: [{ baseline: '120', candidate: '20' }] },
    { unit: 's', runs: [{ baseline: '-2', candidate: '20' }] },
    { source_keys: ['a'] }, { candidate: 'a'.repeat(251) }, { metric: 'a'.repeat(121) },
  ];
  it.each(invalidCases)('blocks out-of-range or inconsistent experiments %#', patch => {
    const invalid = trial(patch);
    expect(inputError(invalid)).toBeTruthy();
    expect(summarizeRuns(invalid).verdict).toBe('pending');
  });
});
