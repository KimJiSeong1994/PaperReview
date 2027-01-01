import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../api/base';
import { type Notebook } from '../api/projectWorkspace';
import { blankExperiment } from '../utils/experimentMath';
import ProjectWorkspace from '../components/home/ProjectWorkspace';

vi.mock('../api/base', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
vi.mock('../api/documents', () => ({ fetchMyDocuments: vi.fn(async () => []) }));
const doc = { kind: 'document' as const, id: 'doc', key: 'a'.repeat(64) };
const ref = { kind: 'review' as const, id: 'paper', key: 'b'.repeat(64) };
const saved: Notebook = {
  revision: 3, hypothesis: '원래 가설', controls: '', baseline: '', success_criteria: '',
  comparison: [ref.key], decisions: [], documents: [{ id: doc.id, title: '자료', available: true }],
  cards: [
    { ...doc, note: 'private note', title: '자료', passage: { key: doc.key, type: 'document', text: 'PDF quotation', page: 12 } },
    { ...ref, note: '', title: '연구', passage: { key: ref.key, type: 'verbatim', verification_status: 'verified', text: 'Paper quote', paper_id: 'p' } },
  ],
};
const project = { id: 'p1', revision: 8, updated_at: '2027-01-01', name: '평가', goal: '', findings: '', conflicts: '', questions: '', entries: [] };
async function open(book = saved) {
  vi.mocked(api.get).mockResolvedValue({ data: book });
  render(<MemoryRouter><ProjectWorkspace project={project} linked={[]} close={vi.fn()} /></MemoryRouter>);
  fireEvent.click(await screen.findByText('실험과 판단'));
  return within(screen.getByRole('dialog'));
}
function click(label: string) { fireEvent.click(screen.getByRole('button', { name: label })); }
function fill(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }
function complete() {
  fill('검토할 가설', '검토용 명제');
  fireEvent.click(screen.getByLabelText('1번 원문 선택'));
  fireEvent.click(screen.getByText('반대 근거'));
  fill('판단 근거', '성능이 떨어졌다');
  fill('해석의 한계', '소규모 표본');
}
beforeEach(() => { vi.mocked(api.put).mockReset(); vi.mocked(api.post).mockReset(); });

it('appends only reviewed evidence, preserving the comparison, plan and free-form draft', async () => {
  const d = await open();
  fill('판단과 이유', '별도 판단');
  click('가설과 원문 대조');
  expect(d.getByText('PDF quotation')).toBeVisible();
  expect(d.getByText('Paper quote')).toBeVisible();
  expect(d.getByRole('button', { name: '검토 기록 저장' })).toBeDisabled();
  complete();
  vi.mocked(api.put).mockResolvedValue({ data: { ...saved, revision: 4 } });
  click('검토 기록 저장');
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  const [, body, options] = vi.mocked(api.put).mock.calls[0];
  expect(options).toMatchObject({ params: { revision: 3 } });
  expect(body).toMatchObject({ comparison: [ref.key], hypothesis: saved.hypothesis, decision: {
    evidence: [doc], status: 'proposed', text: expect.stringMatching(/반대 근거[\s\S]*검토용 명제[\s\S]*성능이 떨어졌다[\s\S]*소규모 표본/),
  } });
  expect(JSON.stringify(body)).not.toContain('PDF quotation');
  expect(JSON.stringify(body)).not.toContain('별도 판단');
  expect(await d.findByLabelText('판단과 이유')).toHaveValue('별도 판단');
  expect(api.post).not.toHaveBeenCalled();
});

it('does not allow expired, mismatched or unverified sources', async () => {
  const d = await open({ ...saved, cards: [
    { ...saved.cards[0], passage: null },
    { ...saved.cards[1], passage: { ...saved.cards[1].passage!, key: 'wrong' } },
    { ...saved.cards[1], key: 'other', passage: { key: 'other', type: 'review', text: 'unverified' } },
  ] });
  click('가설과 원문 대조');
  expect(d.queryByLabelText(/원문 선택/)).toBeNull();
  expect(d.queryByText('unverified')).toBeNull();
  expect(d.getByRole('button', { name: '검토 기록 저장' })).toBeDisabled();
});

it('enforces source pairs, limitations, explicit stance and keeps the draft on a stale server revision', async () => {
  const d = await open({ ...saved, experiment: { ...blankExperiment(), source_keys: [doc.key, ref.key] } });
  click('가설과 원문 대조');
  complete();
  const save = d.getByRole('button', { name: '검토 기록 저장' });
  expect(save).toBeDisabled();
  fireEvent.click(d.getByLabelText('2번 원문 선택'));
  expect(save).toBeEnabled();
  fill('해석의 한계', '   ');
  expect(save).toBeDisabled();
  fill('해석의 한계', '다시 검토');
  fireEvent.click(screen.getByText('근거 부족'));
  vi.mocked(api.put).mockRejectedValue({ response: { data: { detail: '만료된 자료' } } });
  fireEvent.click(save);
  expect(await d.findByText('만료된 자료')).toBeVisible();
  expect(vi.mocked(api.put).mock.calls[0][1]).toMatchObject({ decision: { status: 'deferred', evidence: [doc, ref] } });
  expect(d.getByLabelText('검토할 가설')).toHaveValue('검토용 명제');
  click('근거표 닫기');
  expect(d.getByText('계속 편집')).toBeVisible();
});

it('keeps a draft across tabs and blocks detached citations, including after a save', async () => {
  const d = await open();
  click('가설과 원문 대조');
  complete();
  fireEvent.click(d.getByText('근거 노트'));
  click('1번 근거 제거');
  vi.mocked(api.put).mockResolvedValue({ data: { ...saved, revision: 4, cards: [saved.cards[1]] } });
  click('근거표 저장');
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.put).mock.calls[0][1]).not.toHaveProperty('decision');
  fireEvent.click(d.getByText('실험과 판단'));
  expect(d.getByRole('button', { name: '검토 기록 저장' })).toBeDisabled();
  expect(d.getByLabelText('검토할 가설')).toHaveValue('검토용 명제');
  expect(d.queryByText('PDF quotation')).toBeNull();
});

it('can cancel resetting the review, then clear it without changing an unsaved plan or free-form draft', async () => {
  const d = await open();
  fill('연구 가설', '새로운 연구 방향');
  fill('판단과 이유', '기존 초안');
  click('가설과 원문 대조');
  complete();
  expect(d.getByRole('button', { name: '검토 기록 저장' })).toBeDisabled();
  click('검토 초안 지우기');
  click('초안 유지');
  expect(d.getByLabelText('검토할 가설')).toHaveValue('검토용 명제');
  click('검토 초안 지우기');
  click('검토만 지우기');
  expect(d.getByLabelText('검토할 가설')).toHaveValue('');
  expect(d.getByLabelText('1번 원문 선택')).not.toBeChecked();
  click('실험 설계로 돌아가기');
  expect(d.getByLabelText('연구 가설')).toHaveValue('새로운 연구 방향');
  expect(d.getByLabelText('판단과 이유')).toHaveValue('기존 초안');
  expect(api.put).not.toHaveBeenCalled();
});
