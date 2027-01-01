import { describe, expect, it } from 'vitest';
import { analyzePair } from '../utils/experimentMath';
import type { EvidenceCard, Passage } from '../utils/projectEvidence';
import fixtures from './fixtures/agentComparison.json';

type Changes = Omit<Partial<Passage>, 'type'> & {
  cardKey?: string; session?: string; kind?: string; removed?: boolean; type?: string;
};
type Case = {
  name: string; a: Changes; b: Changes; column?: string; unit?: string;
  reason?: string; delta?: string; relative?: string | null;
};

function card(arm: 'A' | 'B', overrides: Changes, metric = 'Recall'): EvidenceCard {
  const { cardKey = arm, session = 'review1', kind = 'review', removed, conditions, ...fields } = overrides;
  const passage = {
    key: cardKey, type: 'table_cell', verification_status: 'verified',
    conditions: { ...fixtures.controls, ...conditions }, row: arm, column: metric,
    value: arm === 'A' ? '72.50%' : '74.25%', table: 'Table A', paper_id: 'paper', page: 10, ...fields,
  };
  return {
    key: cardKey, kind: kind as EvidenceCard['kind'], id: session, title: 'Ex', note: '',
    passage: removed ? null : {
      text: [passage.row, passage.column, passage.value].join(' | '), ...passage,
    } as Passage,
  };
}

describe('synthetic server and browser comparison contract', () => {
  for (const group of ['allowed', 'held', 'dirty'] as const) {
    const cases: Case[] = fixtures[group];
    it.each(cases)(group + ' / $name', c => {
      const result = analyzePair(card('A', c.a, c.column), card('B', c.b, c.column));
      expect(result).toMatchObject({
        status: group === 'allowed' ? 'conditional' : 'hold', verified: group !== 'dirty',
        reason: c.reason ?? '', delta: c.delta ?? null, relative: c.relative ?? null,
      });
      expect(result).not.toHaveProperty('amounts');
      if (group === 'allowed') {
        expect(result).toMatchObject({ metric: c.column, unit: c.unit });
        expect(result.controlRows.every(r => r.status === 'match')).toBe(true);
      }
      if (group === 'dirty') {
        const first = Object.keys(c.a).length > 0;
        expect(first ? result.baseline : result.candidate).toBe('—');
        expect(JSON.stringify(result)).not.toContain(first ? '72.50' : '74.25');
      }
    });
  }
});
