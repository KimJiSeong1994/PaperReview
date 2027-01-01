import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LabEvidenceTrial, { type EvidenceDraft } from '../components/home/LabEvidenceTrial';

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
  const submit = screen.getByRole('button', { name: '임시 판단 만들기' });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /2차 결과/ }));
  fireEvent.click(screen.getByLabelText('반박'));
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('판단 근거와 한계'), { target: { value: '2차에서 하락했다. 다른 질의는 확인이 필요하다.' } });
  fireEvent.click(submit);
  const record = screen.getByRole('region', { name: '임시 판단' });
  expect(record).toHaveTextContent('78건');
  expect(record).not.toHaveTextContent('74건');
  view.rerender(<LabEvidenceTrial tool="notes" />);
  fireEvent.click(screen.getByRole('button', { name: '2차 결과 빼기' }));
  view.rerender(<LabEvidenceTrial tool="claim" />);
  expect(within(screen.getByRole('region', { name: '임시 판단' })).getByText(/78건/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '판단 수정' }));
  expect(screen.getByRole('button', { name: '임시 판단 만들기' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '2차 결과 다시 담기' }));
  expect(screen.getByRole('checkbox', { name: /2차 결과/ })).toBeChecked();
  expect(screen.getByRole('button', { name: '임시 판단 만들기' })).toBeEnabled();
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

it('reports complete drafts only on edits and keeps the original judgment when revising', () => {
  const edits = vi.fn<(value: EvidenceDraft) => void>();
  const view = render(<LabEvidenceTrial tool="sources" onDraft={edits} onNavigate={vi.fn()} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '80건' } });
  fireEvent.click(screen.getByRole('button', { name: /노트 보기/ }));
  view.rerender(<LabEvidenceTrial tool="notes" onDraft={edits} />);
  expect(edits).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('비교 메모'), { target: { value: '노트 메모' } });
  view.rerender(<LabEvidenceTrial tool="claim" onDraft={edits} />);
  fireEvent.click(screen.getByRole('checkbox', { name: /2차 결과/ }));
  fireEvent.click(screen.getByLabelText('반박'));
  fireEvent.change(screen.getByLabelText('판단 근거와 한계'), { target: { value: '한 차례 하락' } });
  fireEvent.click(screen.getByRole('button', { name: '임시 판단 만들기' }));
  expect(edits).toHaveBeenCalledTimes(5);
  expect(screen.getByRole('region', { name: '임시 판단' })).toHaveTextContent('프로젝트에 저장되지 않습니다');
  fireEvent.click(screen.getByText('판단 수정'));
  expect(edits).toHaveBeenCalledTimes(5);
  fireEvent.change(screen.getByLabelText('판단 근거와 한계'), { target: { value: '수정 중' } });
  const snapshot = edits.mock.calls.at(-1)![0];
  expect(JSON.parse(JSON.stringify(snapshot))).toMatchObject({
    memo: '노트 메모', rationale: '수정 중',
    notes: [{ id: '2.1' }, { id: '2.2' }],
    citations: [{ id: '2.2', text: '제목만 검색해 78건, 초록까지 검색해 77건을 맞혔다.' }],
    judgment: { stance: '반박', rationale: '한 차례 하락', citations: [{ id: '2.2' }] },
  });
});

it('keeps notes editable even after the last source is removed, with an explicit citation release', () => {
  const edits = vi.fn<(value: EvidenceDraft) => void>();
  const view = render(<LabEvidenceTrial tool="claim" onDraft={edits} />);
  fireEvent.click(screen.getByRole('checkbox', { name: /1차 결과/ }));
  view.rerender(<LabEvidenceTrial tool="notes" onDraft={edits} />);
  fireEvent.change(screen.getByLabelText('비교 메모'), { target: { value: '메모 유지' } });
  for (const label of ['1차 결과 빼기', '2차 결과 빼기']) {
    fireEvent.click(screen.getByRole('button', { name: label }));
  }
  expect(screen.getByLabelText('비교 메모')).toHaveValue('메모 유지');
  view.rerender(<LabEvidenceTrial tool="claim" onDraft={edits} />);
  fireEvent.click(screen.getByRole('button', { name: '1차 결과 인용 해제' }));
  expect(edits.mock.calls.at(-1)![0]).toMatchObject({ notes: [], citations: [], memo: '메모 유지' });
});

it('downloads only on request with safely escaped text and precise quote provenance', async () => {
  const create = vi.fn<(blob: Blob) => string>(() => 'blob:local');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.useFakeTimers();
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: vi.fn() });
  try {
    const view = render(<LabEvidenceTrial tool="notes" />);
    fireEvent.change(screen.getByLabelText('비교 메모'), { target: { value: '<img src="sample"> [링크](x)' } });
    view.rerender(<LabEvidenceTrial tool="claim" />);
    fireEvent.click(screen.getByRole('checkbox', { name: /2차 결과/ }));
    fireEvent.click(screen.getByLabelText('반박'));
    fireEvent.change(screen.getByLabelText('판단 근거와 한계'), { target: { value: '두 번째 회차는 1%p 하락' } });
    fireEvent.click(screen.getByRole('button', { name: '임시 판단 만들기' }));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '노트 내려받기 (.md)' }));
    expect(click).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local');
    vi.useRealTimers();
    const file = create.mock.calls[0][0];
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
    expect(data).toContain('가상 실험');
    expect(data).toContain('2.2');
    expect(data).toContain('제목만 검색해 78건, 초록까지 검색해 77건을 맞혔다.');
    expect(data).toContain('초록을 함께 검색하면');
    expect(data).toContain('반박');
    expect(data).toContain('두 번째 회차는 1%p 하락');
    expect(data).toContain('&lt;img');
    expect(data).not.toContain('<img');
    expect(data).not.toContain('[링크](x)');
  } finally {
    vi.useRealTimers();
    click.mockRestore();
    vi.unstubAllGlobals();
  }
});
