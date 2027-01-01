import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import type { Notebook } from '../api/projectWorkspace';
import ArgumentReview from '../components/home/ArgumentReview';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
const path = '/api/me/research-projects/p/workspace/agent/logic';
const update = vi.fn();
const book: Notebook = { revision: 1, cards: [], comparison: [], documents: [], decisions: [],
  hypothesis: '', baseline: '', controls: '', success_criteria: '다른 계획의 목표' };
const response = {
  title: '조건부 도입 검토', labels: { A: '도입 기준을 충족한다', B: '정확도가 오른다' }, conclusion: 'A',
  premises: ['A -> B', 'B'], status: 'undetermined', variables: ['A', 'B'], used_premises: [],
  witness: { A: true, B: true }, counterexample: { A: false, B: true }, facts: [], warnings: [],
  lean_status: 'verified', lean_version: '4.37.1', source: '-- proof', source_sha256: 'abc', check_id: 'receipt',
};
function Harness({ dirty = false }: { dirty?: boolean }) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  return <><aside ref={setRail} /><ArgumentReview id="p" book={book} seed="도입 기준을 충족한다" criterion="정확도가 오른다"
    selected={null} onBusy={vi.fn()} updated={update} openPlan={vi.fn()} dirty={dirty} bar={bar} rail={rail} />
    <footer ref={setBar} /></>;
}
describe('hypothesis and argument review', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.get).mockResolvedValue({ data: { available: true, checks: [] } });
  });
  it('uses the proposed criterion, shows both models for a fallacy and never records on check', async () => {
    render(<Harness />);
    expect(screen.getByLabelText('명제 B')).toHaveValue('정확도가 오른다');
    fireEvent.click(screen.getByText('후건 긍정 오류'));
    vi.mocked(api.post).mockResolvedValue({ data: response });
    fireEvent.click(await screen.findByText('Lean으로 검증'));
    expect(await screen.findByText('전제 부족')).toBeVisible();
    expect(screen.getByText('반례')).toBeVisible();
    expect(screen.getByText('결론 참')).toBeVisible();
    expect(api.post).toHaveBeenCalledWith(path + '/check', expect.objectContaining({
      revision: 1, labels: response.labels, premises: response.premises, conclusion: 'A', benchmark_id: null,
    }));
    expect(update).not.toHaveBeenCalled();
    vi.mocked(api.post).mockResolvedValue({ data: { check: response, workspace: { ...book, revision: 2 } } });
    fireEvent.click(screen.getByText('검증 결과 기록'));
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(api.post).toHaveBeenLastCalledWith(path + '/record', expect.objectContaining({
      check_id: 'receipt', confirm: true, revision: 1, conclusion: 'A',
    }));
    expect(vi.mocked(api.post).mock.calls[1][1]).not.toHaveProperty('source');
  });
  it('does not allow truth-table-only results to be recorded as Lean proofs', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { available: false, checks: [] } });
    render(<Harness />);
    fireEvent.click(screen.getByText('후건 긍정 오류'));
    vi.mocked(api.post).mockResolvedValue({ data: { ...response, lean_status: 'unavailable', lean_version: null } });
    fireEvent.click(await screen.findByText('진리표 확인'));
    expect(await screen.findByText('진리표만 확인 · Lean 미검증')).toBeVisible();
    expect(screen.getByText('검증 결과 기록')).toBeDisabled();
    fireEvent.click(screen.getByText('수정'));
    expect(screen.getByLabelText('논증 전제')).toHaveValue('A -> B\nB');
  });
  it('will not submit without a conclusion', async () => {
    render(<Harness />);
    expect(await screen.findByText('Lean으로 검증')).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
  });
});
