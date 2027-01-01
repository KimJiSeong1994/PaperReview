import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LabEvidenceTrial from '../components/home/LabEvidenceTrial';

it('searches only the example text and moves an exact result into the note', () => {
  const move = vi.fn();
  const view = render(<LabEvidenceTrial tool="sources" onNavigate={move} />);
  const field = screen.getByRole('searchbox', { name: '원문 검색' });
  fireEvent.change(field, { target: { value: '없는 단어' } });
  expect(screen.getByText(/일치하는 문장이 없습니다/)).toBeVisible();
  fireEvent.change(field, { target: { value: '80건' } });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  const text = screen.getByRole('listitem').querySelector('q')!.textContent;
  expect(text).toContain('76건');
  fireEvent.click(screen.getByRole('button', { name: '3차 결과 담기' }));
  fireEvent.click(screen.getByRole('button', { name: /노트 보기/ }));
  expect(move).toHaveBeenCalledWith('notes');
  view.rerender(<LabEvidenceTrial tool="notes" />);
  expect(screen.getByText(text!)).toBeInTheDocument();
  expect(screen.getByText('+4%p')).toBeVisible();
  expect(screen.getByText('−1%p')).toBeVisible();
  fireEvent.change(screen.getByLabelText('비교 메모'), { target: { value: '두 번째 회차만 하락했다.' } });
  view.rerender(<LabEvidenceTrial tool="sources" />);
  expect(screen.getByRole('searchbox')).toHaveValue('80건');
  view.rerender(<LabEvidenceTrial tool="notes" />);
  expect(screen.getByLabelText('비교 메모')).toHaveValue('두 번째 회차만 하락했다.');
});

it('keeps a judgment tied to its original quote even when the note changes', () => {
  const view = render(<LabEvidenceTrial tool="claim" />);
  const submit = screen.getByRole('button', { name: '판단 기록' });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /2차 결과/ }));
  fireEvent.click(screen.getByLabelText('반박'));
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('판단 근거와 한계'), { target: { value: '2차에서 하락했다. 다른 질의는 확인이 필요하다.' } });
  fireEvent.click(submit);
  const record = screen.getByRole('region', { name: '기록한 판단' });
  expect(record).toHaveTextContent('78건');
  expect(record).not.toHaveTextContent('74건');
  view.rerender(<LabEvidenceTrial tool="notes" />);
  fireEvent.click(screen.getByRole('button', { name: '2차 결과 빼기' }));
  view.rerender(<LabEvidenceTrial tool="claim" />);
  expect(within(screen.getByRole('region', { name: '기록한 판단' })).getByText(/78건/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '판단 수정' }));
  expect(screen.getByRole('button', { name: '판단 기록' })).toBeDisabled();
});

it('offers a way back to the sources after the last note is removed', () => {
  const move = vi.fn();
  const view = render(<LabEvidenceTrial tool="notes" onNavigate={move} />);
  fireEvent.click(screen.getByRole('button', { name: '1차 결과 빼기' }));
  fireEvent.click(screen.getByRole('button', { name: '2차 결과 빼기' }));
  view.rerender(<LabEvidenceTrial tool="claim" onNavigate={move} />);
  fireEvent.click(screen.getByRole('button', { name: '원문 선택하기' }));
  expect(move).toHaveBeenCalledWith('sources');
});
