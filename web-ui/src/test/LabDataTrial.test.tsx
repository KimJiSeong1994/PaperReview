import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import LabDataTrial from '../components/home/LabDataTrial';

it('routes at the exact score boundary and measures fallback separately from changes', () => {
  render(<LabDataTrial tool="runs" />);
  const limit = screen.getByRole('slider', { name: '초록 포함 임계값' });
  const summary = screen.getByRole('status');
  expect(summary).toHaveTextContent('3/5 → 5/5');
  expect(summary).toHaveTextContent('제목만 2건');
  fireEvent.change(limit, { target: { value: '45' } });
  expect(summary).toHaveTextContent('3/5 → 4/5');
  expect(summary).toHaveTextContent('개선 2건');
  expect(summary).toHaveTextContent('하락 1건');
  fireEvent.change(limit, { target: { value: '100' } });
  expect(summary).toHaveTextContent('3/5 → 3/5');
  expect(summary).toHaveTextContent('제목만 5건');
});

it('ranks matching papers by distinct query terms, excludes zero hits and retains inputs', () => {
  const { rerender } = render(<LabDataTrial tool="benchmarks" />);
  const query = screen.getByRole('textbox', { name: '검색어' });
  const count = screen.getByRole('combobox', { name: '상위 문헌 수' });
  const first = within(screen.getAllByRole('row')[1]);
  expect(first.getAllByRole('cell')[0]).toHaveTextContent('산림 변화');
  expect(first.getAllByRole('cell')[1]).toHaveTextContent('농업 기상');
  fireEvent.change(count, { target: { value: '1' } });
  expect(screen.getAllByRole('row')).toHaveLength(2);
  fireEvent.change(query, { target: { value: '가뭄 가뭄' } });
  expect(screen.getByRole('table')).toHaveTextContent('농업 기상');
  expect(screen.getByRole('table')).not.toHaveTextContent('산림 변화');
  rerender(<LabDataTrial tool="runs" />);
  rerender(<LabDataTrial tool="benchmarks" />);
  expect(screen.getByRole('textbox', { name: '검색어' })).toHaveValue('가뭄 가뭄');
  expect(screen.getByRole('combobox')).toHaveValue('1');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '***' } });
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('검색어');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '없는문자열' } });
  expect(screen.getByRole('status')).toHaveTextContent('일치하는 문헌이 없습니다');
});

it('recalculates both methods on paired rows, shows per-row errors and keeps pasted text local', () => {
  const { rerender } = render(<LabDataTrial tool="replay" />);
  const field = screen.getByRole('textbox', { name: '정답과 예측 표' });
  expect(screen.getByRole('status')).toHaveTextContent('3/5 → 4/5');
  const tsv = 'id\texpected\tbaseline\tcandidate\nq1\tA\tA\tB\nq2\tB\tC\tB';
  fireEvent.change(field, { target: { value: tsv } });
  expect(screen.getByRole('status')).toHaveTextContent('1/2 → 1/2');
  expect(screen.getByRole('row', { name: /q1/ })).toHaveTextContent('하락');
  expect(screen.getByRole('row', { name: /q2/ })).toHaveTextContent('개선');
  rerender(<LabDataTrial tool="benchmarks" />);
  rerender(<LabDataTrial tool="replay" />);
  expect(screen.getByRole('textbox')).toHaveValue(tsv);
});

it.each([
  ['id,expected,baseline,candidate\nQ1,A,B,B\nQ1,A,A,A', '중복'],
  ['id,expected,baseline,candidate\nQ1,A,B,', '4개'],
  ['id,expected,baseline,candidate\nQ1,A,"B",B', '따옴표'],
  ['id,expected,baseline,candidate\nQ1,A,B,B,C', '4개'],
  ['id,expected,baseline,candidate', '50행'],
  ['id|expected|baseline|candidate\nQ1,A,B,B', '첫 줄'],
  ['id,expected,candidate,baseline\nQ1,A,B,B', '첫 줄'],
  ['id,expected,baseline,candidate\n' + 'Q1,A,A,A\n'.repeat(51), '50행'],
])('rejects invalid tables without partial results (%#)', (value, expected) => {
  render(<LabDataTrial tool="replay" />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
  expect(screen.getByRole('alert')).toHaveTextContent(expected);
  expect(screen.queryByRole('table')).toBeNull();
});
