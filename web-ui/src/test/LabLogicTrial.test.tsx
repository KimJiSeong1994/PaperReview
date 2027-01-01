import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import LabLogicTrial from '../components/home/LabLogicTrial';

it('shows why a top-five result does not imply first place', () => {
  render(<LabLogicTrial />);
  expect(screen.getByRole('combobox', { name: '두 번째 전제' })).toHaveValue('B');
  expect(screen.getByRole('combobox', { name: '결론' })).toHaveValue('A');
  expect(screen.getByRole('status')).toHaveTextContent('전제 부족');
  expect(screen.getByRole('status')).toHaveTextContent('2~5위');
  expect(screen.getByText(/Lean 검증은 실행하지 않습니다/)).toBeVisible();
});

it('recomputes the truth table and all sixteen entailment results', () => {
  render(<LabLogicTrial />);
  const premise = screen.getByRole('combobox', { name: '두 번째 전제' });
  const conclusion = screen.getByRole('combobox', { name: '결론' });
  const table = screen.getByRole('table', { name: '논증 진리표' });
  const terms = ['A', 'B', '¬A', '¬B'];
  const expected = [
    ['결론이 따라옴', '결론이 따라옴', '결론과 모순', '결론과 모순'],
    ['전제 부족', '결론이 따라옴', '전제 부족', '결론과 모순'],
    ['결론과 모순', '전제 부족', '결론이 따라옴', '전제 부족'],
    ['결론과 모순', '결론과 모순', '결론이 따라옴', '결론이 따라옴'],
  ];
  terms.forEach((p, i) => {
    fireEvent.change(premise, { target: { value: p } });
    terms.forEach((q, j) => {
      fireEvent.change(conclusion, { target: { value: q } });
      expect(screen.getByRole('status')).toHaveTextContent(expected[i][j]);
      const rows = within(table).getAllByRole('row').slice(1);
      expect(rows).toHaveLength(4);
      const assignments = [[1,1,0,0], [1,0,0,1], [0,1,1,0], [0,0,1,1]];
      rows.forEach((row, n) => {
        const v = assignments[n];
        const mark = (x: number) => x ? '참' : '거짓';
        const applicable = n !== 1 && v[i];
        expect(within(row).getAllByRole('cell').map(cell => cell.textContent)).toEqual([
          mark(v[0]), mark(v[1]), mark(Number(n !== 1)), mark(v[i]), mark(v[j]),
          applicable ? v[j] ? '성립' : '반례' : '제외',
        ]);
      });
    });
  });
});
