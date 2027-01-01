import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LabComparison from '../components/home/LabComparison';

function mount() {
  const onDraft = vi.fn();
  const onNavigate = vi.fn();
  const node = (tool: 'plan' | 'review') => <LabComparison tool={tool} onDraft={onDraft} onNavigate={onNavigate} />;
  const view = render(node('plan'));
  return { onDraft, onNavigate, show: (tool: 'plan' | 'review') => view.rerender(node(tool)) };
}

const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('distinguishes the arithmetic target, rising and falling rows, unchecked conditions and statistics', () => {
  const { onDraft, onNavigate, show } = mount();
  expect(onDraft).not.toHaveBeenCalled();
  expect(screen.getByLabelText('평균 차이')).toHaveTextContent('+2%p');
  expect(screen.getByText('기준 충족')).toBeVisible();
  expect(screen.getByText(/상승 2회/)).toBeVisible();
  expect(screen.getByText(/하락 1회/)).toBeVisible();
  expect(screen.getByText(/자료 범위 미확인/)).toBeVisible();
  expect(screen.getByText(/통계적 유의성 미검정/)).toBeVisible();
  click('비교 조건 점검');
  expect(onNavigate).toHaveBeenCalledWith('review');
  show('review');
  fireEvent.click(screen.getByRole('checkbox', { name: /자료 범위/ }));
  expect(onDraft.mock.lastCall?.[0].checks).toEqual([true, true, true]);
  show('plan');
  expect(screen.getByText(/비교 조건 3개 확인/)).toBeVisible();
  expect(screen.getByText(/통계적 유의성 미검정/)).toBeVisible();
});

it.each(['78.001', '76.999999999999', '-1', '120', '1e2'])('validates the 100-question count %s next to its own field', value => {
  mount();
  change('1회 제목과 초록', value);
  const cell = screen.getByLabelText('1회 제목과 초록');
  expect(cell).toHaveAttribute('aria-invalid', 'true');
  expect(cell).toHaveAccessibleDescription(/0~100/);
  expect(within(cell.closest('tr')!).getByRole('alert')).toBeVisible();
  expect(screen.getByLabelText('평균 차이')).toHaveTextContent('—');
  expect(screen.getByRole('button', { name: 'CSV 내려받기' })).toBeDisabled();
});

it('preserves the shared reference scale, offering a deliberate range change for outliers', () => {
  mount();
  const bar = () => screen.getByTestId('delta-3');
  expect(bar().style.width).toBe('40%');
  change('1회 제목과 초록', '100');
  expect(screen.getByText('범위 밖')).toBeVisible();
  expect(bar().style.width).toBe('40%');
  change('그래프 범위', '100');
  expect(bar().style.width).toBe('2%');
  expect(screen.getByTestId('delta-1').style.width).toBe('13%');
  expect(screen.getByTestId('delta-2')).toHaveAttribute('data-side', 'left');
});

it('validates the minimum independently, then keeps exact and concise comparison results', () => {
  const { onDraft } = mount();
  change('최소 개선 폭', '0.3333333333');
  expect(screen.getByLabelText('최소 개선 폭')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.queryByText('기준 충족')).toBeNull();
  expect(screen.getByLabelText('평균 차이')).toHaveTextContent('+2%p');
  change('최소 개선 폭', '1.67');
  change('1회 제목과 초록', '76');
  expect(screen.getByLabelText('평균 차이')).toHaveTextContent('+1.6667%p');
  expect(screen.getByText('기준 미달')).toBeVisible();
  expect(onDraft.mock.lastCall?.[0].minimum).toBe('1.67');
});

it('retains input across panel changes, removal undo and confirmed reset', () => {
  const { show, onDraft } = mount();
  change('3회 제목만', '60');
  click('마지막 행 빼기');
  expect(screen.queryByLabelText('3회 제목만')).toBeNull();
  click('행 복구');
  show('review');
  show('plan');
  expect(screen.getByLabelText('3회 제목만')).toHaveValue('60');
  click('예제 값 복원');
  click('취소');
  expect(screen.getByLabelText('3회 제목만')).toHaveValue('60');
  click('예제 값 복원');
  click('되돌리기');
  expect(screen.getByLabelText('3회 제목만')).toHaveValue('76');
  expect(onDraft.mock.lastCall?.[0].checks).toEqual([true, false, true]);
  click('+ 회차 추가');
  expect(screen.getByLabelText('평균 차이')).toHaveTextContent('—');
  expect(screen.getByLabelText('4회 제목만')).toHaveFocus();
});

it('distinguishes equality and all-unchecked design review from an adoption conclusion', () => {
  const { show } = mount();
  change('1회 제목과 초록', '74');
  change('2회 제목과 초록', '78');
  change('3회 제목과 초록', '76');
  change('최소 개선 폭', '0');
  show('review');
  for (const box of screen.getAllByRole('checkbox')) {
    if ((box as HTMLInputElement).checked) fireEvent.click(box);
  }
  show('plan');
  expect(screen.getByLabelText('평균 차이')).toHaveTextContent('0%p');
  expect(screen.getByText('기준 충족')).toBeVisible();
  expect(screen.getByText(/동일 3회/)).toBeVisible();
  expect(screen.getByText(/해석 보류.*질문과 정답.*자료 범위.*평가 기준 미확인/)).toBeVisible();
  expect(screen.queryByText(/채택/)).toBeNull();
});
