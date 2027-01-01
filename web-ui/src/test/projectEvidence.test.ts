import { describe, expect, it } from 'vitest';
import { compareEvidence, exportEvidence, type EvidenceCard, type Passage } from '../utils/projectEvidence';

const conditions = { dataset: '2Wiki', split: 'test', model: '8B', budget: '5 passages', protocol: 'exact match' };
function cell(row: string, value: string, extra: Partial<Passage> = {}): EvidenceCard {
  const key = 'private-key-' + row;
  const column = extra.column ?? 'Recall';
  return {
    kind: 'review', id: 'private-session', key, title: 'Review “sample”', note: 'opt-in note',
    passage: {
      type: 'table_cell', key, text: [row, column, value].join(' | '),
      page: 4, table: 'Table 5', paper_id: 'private-paper', claim_id: 'private-claim-' + row,
      row, column, value, verification_status: 'verified', conditions, ...extra,
    },
  };
}

describe('project evidence guardrails', () => {
  const base = cell('A', '69.33%');
  it('subtracts the first reported value with explicit units and exact decimals', () => {
    expect(compareEvidence(base, cell('B', '69.01%'))).toEqual({ status: 'conditional', text: '조건부 차이 -0.32%p' });
    expect(compareEvidence(base, cell('B', '69.330000000001%')).text).toContain('+0.000000000001%p');
    expect(compareEvidence(base, cell('B', '69.33%')).text).toContain('0%p');
    expect(compareEvidence(cell('A', '120', { column: 'Latency (ms)' }),
      cell('B', '132.5', { column: 'Latency (ms)' })).text).toContain('+12.5ms');
  });

  it('holds contradictory row-level scales even when a copied model condition agrees', () => {
    expect(compareEvidence(cell('8B A', '20%'), cell('70B B', '25%')).text).toContain('모델 크기');
    expect(compareEvidence(cell('70B A', '20%'), cell('70B B', '25%')).text).toContain('모델 크기');
    expect(compareEvidence(cell('8B A', '20%'), cell('8B B', '25%')).text).toContain('+5%p');
  });
  it('accepts an explicitly named Null metric and preserves percentage points', () => {
    const column = 'Null';
    expect(compareEvidence(cell('A', '89.04%', { column }), cell('B', '80.07%', { column })).text)
      .toContain('-8.97%p');
  });
  it.each(['dataset', 'split', 'model', 'budget', 'protocol'])('rejects missing and conflicting %s', field => {
    const without = cell('B', '75%', { conditions: { ...conditions, [field]: 'N/A' } });
    const conflict = cell('B', '75%', { conditions: { ...conditions, [field]: 'different' } });
    expect(compareEvidence(base, without).text).toContain('미확인');
    expect(compareEvidence(base, conflict).text).toContain('불일치');
  });

  it.each([
    cell('B', '75%', { verification_status: 'partially_verified' }),
    cell('B', '75%', { verification_status: 'contradicted' }),
    cell('B', '75%', { type: 'abstract' }),
    cell('B', '75%', { text: 'B | Precision | 75%' }),
    cell('B', '75%', { paper_id: 'different' }),
    cell('B', '75%', { paper_id: 'unknown' }),
    cell('B', '75%', { table: 'Table 6' }),
    cell('B', '75%', { page: 5 }),
    cell('B', '75%', { column: 'Precision' }),
    cell('A', '75%'),
    cell('B', '75ms'),
    cell('B', '75'),
    cell('B', '75% ± 1%'),
    cell('B', '75% / 81%'),
    cell('B', '75.2%*'),
    { ...cell('B', '75%'), id: 'another-review' },
    { ...cell('B', '75%'), kind: 'document' as const },
    { ...cell('B', '75%'), key: 'stale' },
    { ...cell('B', '75%'), passage: null },
  ])('holds invalid comparison %#', candidate => {
    const result = compareEvidence(base, candidate);
    expect(result.status).toBe('hold');
    expect(result.text).not.toContain('조건부 차이');
  });

  it('rejects contradictory column and cell units even if the cells agree', () => {
    const column = 'Latency (s)';
    expect(compareEvidence(cell('A', '30ms', { column }), cell('B', '55ms', { column })).status).toBe('hold');
  });
});

describe('evidence export', () => {
  const sample = { ...cell('A', '69.33%'), title: '  =HYPERLINK("bad")', note: '  @SUM(1,2)' };
  it.each(['csv', 'md'] as const)('includes condition and location without private IDs or notes by default (%s)', format => {
    const output = exportEvidence([sample, cell('B', '69.01%')], format, false);
    expect(output).toContain('4쪽');
    expect(output).toContain('Table 5');
    expect(output).toContain('5 passages');
    expect(output).toContain('-0.32%p');
    expect(output).toContain('상대 변화');
    expect(output).toContain('-0.46%');
    expect(output).not.toMatch(/private-|opt-in|SUM|내 메모/);
    expect(exportEvidence([sample], format, true)).toContain('SUM');
  });
  it('escapes Markdown and CSV formulae, separators and quotes', () => {
    const csv = exportEvidence([sample], 'csv', true);
    expect(csv).toContain('"\'  =HYPERLINK(""bad"")"');
    expect(csv).toContain('"\'  @SUM(1,2)"');
    const md = exportEvidence([{ ...sample, title: '<script>\n![stolen](x)' }], 'md', true);
    expect(md).not.toContain('<script>');
    expect(md).not.toContain('](');
  });
  it('does not export a mismatched or removed passage', () => {
    const output = exportEvidence([{ ...cell('A', '34%'), key: 'changed' }, { ...cell('B', '23%'), passage: null }], 'csv', false);
    expect(output).not.toMatch(/34%|23%|Table 5/);
    expect(output).toContain('보관 만료');
    expect(output).toContain('미확인');
  });
});
