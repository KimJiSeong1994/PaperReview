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
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// jsdom hides [popover] but has no way to show it.
HTMLElement.prototype.showPopover = function () { this.style.display = 'block'; };
function pickMode(name: string) {
  fireEvent.click(screen.getByRole('button', { name: /논문 검색 방식/ }));
  fireEvent.click(screen.getByRole(/…/.test(name) ? 'menuitem' : 'menuitemradio', { name }));
}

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
  pickMode('빠른 검색');
  expect(signal.aborted).toBe(true);
  expect(screen.getByText(/첫 검색 결과만/)).toBeVisible();
  pickMode('자동 탐색');
  await screen.findByText(/새 후보 1편/);
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('does not submit the underlying private composer through a portalled deep-search form', async () => {
  const submit = vi.fn();
  render(<GraphResearchProvider active>
    <form onSubmit={submit}><SearchMode /></form>
  </GraphResearchProvider>);
  await screen.findByRole('button', { name: /논문 검색 방식/ });
  pickMode('심층 탐색…');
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

type Posted = { learning?: { search_id: string }; kind?: string; enabled?: boolean };
function posted(body: unknown): Posted {
  return typeof body === 'object' && body ? body as Posted : {};
}

const grant = 'a'.repeat(32);
const learning = '/api/search/graph-learning';
const followup = '/api/search/graph-followup';
function withLearning(enabled = true) {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'access_token' ? 'session' : 'alice' });
  vi.mocked(api.get).mockImplementation(async url => ({
    data: url === '/api/version' ? { capabilities: ['graph_agentic', 'graph_followup', 'graph_learning'] }
      : { grant: enabled ? grant : null, available: true, preferred: null },
  }));
  vi.mocked(api.post).mockImplementation(async (url, body) => {
    if (url === followup) return { data: { ...result, ...(posted(body).learning && { attempt: 'b'.repeat(32) }) } };
    if (url === learning + '/prepare') return { data: { grant: enabled ? grant : null, edit: 'e'.repeat(32) } };
    return { data: { preferred: null } };
  });
  vi.spyOn(api, 'put').mockImplementation(async (_url, body) => {
    enabled = posted(body).enabled === true;
    return { data: { grant: enabled ? grant : null, preferred: null, available: true } };
  });
}

it('enrolls only subsequent searches, and distinguishes retained, expanded and rated candidates', async () => {
  withLearning(false);
  const page = render(view());
  await screen.findByText(/새 후보 1편/);
  pickMode('맞춤 설정…');
  fireEvent.click(screen.getByText('기록에 동의하고 평가 반영'));
  await screen.findByText('다음 검색부터 평가할 수 있습니다.');
  expect(api.put).toHaveBeenCalledWith(learning, { enabled: true, edit: 'e'.repeat(32) }, expect.anything());
  fireEvent.click(screen.getByText('닫기'));
  pickMode('빠른 검색');
  pickMode('자동 탐색');
  await screen.findByText(/새 후보 1편/);
  const checks = () => vi.mocked(api.post).mock.calls.filter(([path]) => path === followup);
  expect(checks().map(([, body]) => posted(body).learning)).toEqual([undefined, undefined]);
  page.rerender(view('next'));
  const summary = await screen.findByRole('button', { name: /새 후보/ });
  const events = () => vi.mocked(api.post).mock.calls.filter(([path]) => path === learning + '/events').map(([, body]) => posted(body));
  await waitFor(() => expect(events().map(e => e.kind)).toEqual(['retained']));
  fireEvent.click(summary);
  const helpful = screen.getByRole('button', { name: '도움 됨' });
  fireEvent.click(helpful);
  await waitFor(() => expect(helpful).toHaveAttribute('aria-pressed', 'true'));
  fireEvent.click(summary);
  fireEvent.click(summary);
  expect(helpful).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(helpful);
  await waitFor(() => expect(helpful).toHaveAttribute('aria-pressed', 'false'));
  expect(events().map(e => e.kind)).toEqual(['retained', 'expanded', 'helpful', 'retained', 'expanded', 'clear']);
  expect(JSON.stringify(events())).not.toMatch(/next|private|doi.org/i);
  const firstId = posted(checks()[2][1]).learning?.search_id;
  expect(firstId).toMatch(/^[a-f0-9]{32}$/);
  pickMode('빠른 검색');
  pickMode('자동 탐색');
  await screen.findByText(/새 후보/);
  expect(posted(checks()[3][1]).learning?.search_id).toBe(firstId);
});

it('does not restore a revoked grant when an old rating request finishes late', async () => {
  withLearning();
  const post = vi.mocked(api.post).getMockImplementation()!;
  let finish!: () => void;
  vi.mocked(api.post).mockImplementation((...args) => posted(args[1]).kind === 'helpful'
    ? new Promise(resolve => { finish = () => resolve({ data: { preferred: 'citing' } }); })
    : post(...args));
  render(view());
  fireEvent.click(await screen.findByRole('button', { name: /새 후보/ }));
  fireEvent.click(screen.getByText('도움 됨'));
  await waitFor(() => expect(finish).toBeDefined());
  pickMode('맞춤 설정…');
  fireEvent.click(screen.getByText('동의 철회 및 기록 삭제'));
  await screen.findByText('검색 평가 기록과 선호를 삭제했습니다.');
  await act(async () => finish());
  expect(screen.queryByText('도움 됨')).toBeNull();
  expect(screen.getByText('내 평가 반영 꺼짐')).toBeVisible();
  expect(screen.queryByText(/우선 탐색하는 관계/)).toBeNull();
});

it('prevents an outdated 401 response from clearing a newer session', async () => {
  const remove = vi.fn();
  let token = 'first';
  vi.stubGlobal('localStorage', { getItem: () => token, removeItem: remove });
  try {
    await expect(api.request({ url: '/api/search/graph-learning', adapter: async config => {
      token = 'second';
      throw { response: { status: 401 }, config };
    } })).rejects.toMatchObject({ response: { status: 401 } });
    expect(remove).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it('allows withdrawal while server-side learning is paused and sends no learning context', async () => {
  withLearning();
  vi.mocked(api.get).mockImplementation(async url => ({
    data: url === '/api/version' ? { capabilities: ['graph_agentic', 'graph_followup', 'graph_learning'] }
      : { grant, available: false, preferred: null },
  }));
  render(view());
  await screen.findByText(/새 후보/);
  expect(posted(vi.mocked(api.post).mock.calls[0][1]).learning).toBeUndefined();
  pickMode('맞춤 설정…');
  expect(screen.getByText('평가 반영 일시 중지')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '동의 철회 및 기록 삭제' }));
  await screen.findByText('검색 평가 기록과 선호를 삭제했습니다.');
});

it.each([{ caps: [] }, { caps: ['graph_agentic'] }])('keeps withdrawal reachable while follow-up is disabled ($caps)', async ({ caps }) => {
  withLearning();
  vi.mocked(api.get).mockImplementation(async url => ({
    data: url === '/api/version' ? { capabilities: [...caps, 'graph_learning_settings'] }
      : { grant, available: false, preferred: null },
  }));
  render(view());
  fireEvent.click(await screen.findByRole('button', { name: '검색 맞춤 설정' }));
  expect(screen.queryByRole('button', { name: /논문 검색 방식/ })).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '동의 철회 및 기록 삭제' }));
  await screen.findByText('검색 평가 기록과 선호를 삭제했습니다.');
  expect(api.put).toHaveBeenCalledTimes(1);
});

it('runs the search mode menu from the keyboard and gives focus back', async () => {
  const submit = vi.fn();
  render(<GraphResearchProvider active><form onSubmit={submit}><SearchMode /></form></GraphResearchProvider>);
  const trigger = await screen.findByRole('button', { name: '논문 검색 방식: 자동 탐색' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const menu = screen.getByRole('menu');
  expect(screen.getByRole('menuitemradio', { name: '자동 탐색' })).toHaveFocus();
  fireEvent.keyDown(menu, { key: 'ArrowDown' });
  const fast = screen.getByRole('menuitemradio', { name: '빠른 검색' });
  expect(fast).toHaveFocus();
  expect(fast).toHaveAccessibleDescription('첫 검색 결과만 보여 드려요');
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
  pickMode('빠른 검색');
  expect(trigger).toHaveAccessibleName('논문 검색 방식: 빠른 검색');
  expect(submit).not.toHaveBeenCalled();
});
