import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import EvidenceMatrix from '../components/home/EvidenceMatrix';
import type { EvidenceCard } from '../utils/projectEvidence';

function card(row: string, value: string): EvidenceCard {
  return {
    kind: 'review', id: 'review-id', key: row, note: '실험 계획에 포함', title: '논문 ' + row,
    passage: {
      type: 'table_cell', key: row, text: row + ' | F1 | ' + value, verification_status: 'verified',
      row, column: 'F1', value, paper_id: 'same', table: 'Table 4', page: 8,
      conditions: { dataset: '셋 A', model: '8B', budget: 'k=5', split: 'test', protocol: 'QA' },
    },
  };
}

describe('evidence matrix', () => {
  it('uses the first displayed card as baseline and distinguishes passages from measurements', () => {
    const abstract: EvidenceCard = {
      title: '자료 C', kind: 'bookmark', id: 'id-c', key: 'k', note: '',
      passage: { key: 'k', text: '초록 내용', type: 'abstract' },
    };
    render(<EvidenceMatrix cards={[card('A', '71.0%'), card('B', '61.5%'), abstract, { ...card('D','50%'), passage: null }]} />);
    const table = within(screen.getByRole('table', { name: '연구 근거 비교표' }));
    expect(table.getAllByRole('columnheader')).toHaveLength(5);
    expect(table.getByText('조건부 차이 -9.5%p')).toHaveAttribute('data-status', 'conditional');
    expect(table.getByText('초록 내용')).toBeVisible();
    expect(table.getAllByText('8쪽 · Table 4')).toHaveLength(2);
    expect(table.getByText(/비교 보류 · 원문 표/)).toBeVisible();
    expect(table.getByText(/비교 보류 · 자료 변경/)).toBeVisible();
    expect(table.getAllByText('원문 표의 행·열 대조')).toHaveLength(2);
  });
  it('shows guidance until a second card is selected', () => {
    render(<EvidenceMatrix cards={[card('A', '75%')]} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText(/2개 이상/)).toBeVisible();
  });
});

it('uses the actual source title for a claim inside a multi-paper review', () => {
  const item = card('A', '71.0%');
  item.passage!.paper_title = 'Actual source';
  render(<EvidenceMatrix cards={[item, card('B', '61.5%')]} />);
  expect(screen.getByText('1. Actual source')).toBeVisible();
});
