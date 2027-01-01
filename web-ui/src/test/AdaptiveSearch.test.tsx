import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import AdaptiveSearch from '../components/AdaptiveSearch';
import { GraphResearchProvider, SearchMode } from '../components/GraphResearch';
import { fetchFollowup, publicSeeds, uniqueAdditions, type Followup } from '../api/graphFollowup';

const papers = [{ doc_id: 'local', title: 'Evidence', authors: [], abstract: 'A graph retrieval study.',
  year: 2026, doi: '10.1234/a', user_note: 'private' }];
const candidate = { title: 'Next paper', url: 'https://doi.org/10.1234/b',
  via: 'citing' as const, seed_rank: 1, year: '2026' };
const result: Followup = {
  reason: 'citing', stop_reason: 'sufficient', needs_external: false,
  steps: [{ action: 'citing', status: 'ok', new: 1 }], additions: [candidate],
  evidence: [{ rank: 1, excerpt: 'graph retrieval', signal: 'uncertain' }],
};
const view = (query = 'graph') => <StrictMode>
  <GraphResearchProvider active>
    <AdaptiveSearch query={query} papers={papers} key={query} />
  </GraphResearchProvider>
</StrictMode>;

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(api, 'get').mockResolvedValue({ data: { capabilities: ['graph_agentic', 'graph_followup'] } });
  vi.spyOn(api, 'post').mockResolvedValue({ data: result });
});
afterEach(() => vi.restoreAllMocks());

it('uses the first ten public records and retains the original evidence number and caution', async () => {
  expect(publicSeeds(Array(18).fill(papers[0]))).toHaveLength(10);
  render(view());
  fireEvent.click(await screen.findByRole('button', { name: /새 후보 1편/ }));
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith('/api/search/graph-followup',
    { query: 'graph', papers: publicSeeds(papers) }, { signal: expect.any(AbortSignal), timeout: 15000 });
  expect(JSON.stringify(vi.mocked(api.post).mock.calls[0][1])).not.toContain('private');
  expect(screen.getByText('1번 · Evidence')).toBeVisible();
  expect(screen.getByText('불확실한 표현')).toBeVisible();
  expect(screen.getByRole('link', { name: /Next paper/ })).toHaveAttribute('href', candidate.url);
});

it('does not replay after a late answer, retry or a superseding query', async () => {
  let finish!: (v: { data: Followup }) => void;
  vi.mocked(api.post).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const page = render(view());
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  const signal = vi.mocked(api.post).mock.calls[0][2]!.signal!;
  page.rerender(view('new'));
  expect(signal.aborted).toBe(true);
  await screen.findByText(/새 후보 1편/);
  await act(async () => finish({ data: { ...result, evidence: [], additions: [] } }));
  expect(screen.getByText(/새 후보 1편/)).toBeVisible();
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('aborts an active check when the reader switches to quick search', async () => {
  vi.mocked(api.post).mockImplementationOnce(() => new Promise(() => {}));
  render(view());
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  const signal = vi.mocked(api.post).mock.calls[0][2]!.signal!;
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fast' } });
  expect(signal.aborted).toBe(true);
  expect(screen.getByText(/첫 검색 결과만/)).toBeVisible();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'auto' } });
  await screen.findByText(/새 후보 1편/);
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('does not submit the underlying private composer through a portalled deep-search form', async () => {
  const submit = vi.fn();
  render(<GraphResearchProvider active>
    <form onSubmit={submit}><SearchMode /></form>
  </GraphResearchProvider>);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'deep' } });
  const field = screen.getByLabelText('외부에 보낼 공개 질문');
  expect(field).toHaveValue('');
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: 'public only' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '질문 전송 및 탐색' })));
  expect(submit).not.toHaveBeenCalled();
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith('/api/deep-search', expect.objectContaining({ query: 'public only', save_papers: false }),
    { signal: expect.any(AbortSignal) });
});

it.each([
  { additions: [{ ...candidate, url: 'javascript:bad()' }] },
  { additions: [{ ...candidate, seed_rank: 2 }] },
  { evidence: [{ rank: 1, signal: 'unmarked', excerpt: 'invented' }] },
  { steps: Array(4).fill(result.steps[0]) },
])('rejects unsupported paths, false excerpts and excess steps', async change => {
  vi.mocked(api.post).mockResolvedValueOnce({ data: { ...result, ...change } });
  await expect(fetchFollowup('graph', publicSeeds(papers), new AbortController().signal)).rejects.toThrow();
});

it('omits later references already in the full list without changing its ranks', () => {
  const late = [...Array(10).fill(papers[0]), { ...papers[0], doi: '10.1234/B' }];
  expect(uniqueAdditions([candidate], late)).toEqual([]);
  expect(uniqueAdditions([candidate, candidate], papers)).toEqual([candidate]);
});
