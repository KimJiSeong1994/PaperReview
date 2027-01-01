import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { streamTurn } from '../api/conversations';

const storage = new Map<string, string>();
const storageShim = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, String(value)); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear(),
  key: (index: number) => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storageShim });
Object.defineProperty(window, 'localStorage', { configurable: true, writable: true, value: storageShim });

/** A fetch response whose body yields the given chunks, split wherever the server flushed. */
function sseResponse(chunks: string[], status = 200) {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    body: {
      getReader: () => ({
        read: async () => (queue.length
          ? { done: false, value: encoder.encode(queue.shift()!) }
          : { done: true, value: undefined }),
        releaseLock: () => {},
      }),
    },
  };
}

function handlers() {
  return { onStatus: vi.fn(), onBlock: vi.fn(), onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
}

describe('streamTurn', () => {
  beforeEach(() => {
    storage.clear();
    storage.set('access_token', 'tok');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('applies quick search only to the account that selected it in this tab', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => sseResponse([]));
    vi.stubGlobal('fetch', fetchMock);
    sessionStorage.setItem('jh.quickSearch:alice', '1');
    try {
      storage.set('username', 'alice');
      await streamTurn('c1', null, handlers());
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ fast_mode: true });
      storage.set('username', 'bob');
      await streamTurn('c2', null, handlers());
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({});
    } finally { sessionStorage.removeItem('jh.quickSearch:alice'); }
  });

  it('parses status, blocks, deltas and done, skipping keepalive comments and split lines', async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      'data: {"status": "검색하는 중", "stage": "search"}\n\n: keepalive\n\n',
      'data: {"block": {"type": "search_results", "query": "q", "total": 1, "query_hash": "h", "partial": false, "degraded": [], "papers": []}}\n\n',
      'data: {"delta": "첫 문장',
      '"}\n\ndata: {"delta": " [1]"}\n\n',
      'data: {"done": {"turn_id": "t2", "intent": "search", "latency_ms": 10}}\n\n',
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const h = handlers();

    await streamTurn('c1', null, h);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/conversations\/c1\/turns$/);
    expect(init.body).toBe('{}');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(h.onStatus).toHaveBeenCalledWith({ status: '검색하는 중', stage: 'search' });
    expect(h.onBlock.mock.calls[0][0]).toMatchObject({ type: 'search_results', query_hash: 'h' });
    expect(h.onDelta.mock.calls.map(call => call[0])).toEqual(['첫 문장', ' [1]']);
    expect(h.onDone).toHaveBeenCalledWith({ turn_id: 't2', intent: 'search', latency_ms: 10 });
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('sends an exact owner-bound reference without forwarding display metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([
      'data: {"fit":{"query_hash":"x","summary_paper_indices":[10],"fit_verdicts":{"10":"yes"}}}\n\n',
      'data: {"done":{"turn_id":"a"}}\n\n',
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const onFit = vi.fn();
    const ref = { kind: 'bookmark' as const, id: 'bk4', title: 'same title' };
    await streamTurn('c1', '직접 고른 자료', { ...handlers(), onFit }, undefined, ref);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      message: '직접 고른 자료', research_ref: { kind: 'bookmark', id: 'bk4' },
    });
    expect(onFit).toHaveBeenCalledWith(expect.objectContaining({ summary_paper_indices: [10] }));
  });

  it('sends the selected search anchor, announces the accepted turn and flags an interrupted stream', async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([': turn 4 a-4\n\ndata: {"delta": "첫 줄"}\n\n']));
    vi.stubGlobal('fetch', fetchMock);
    const h = { ...handlers(), onAccepted: vi.fn(), onInterrupted: vi.fn() };
    const ref = { kind: 'review' as const, id: 'r5', search_seq: 2, paper_indices: [3, 1], title: '표시 제목' };
    await streamTurn('c1', '비교', h, undefined, ref);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).research_ref).toEqual({
      kind: 'review', id: 'r5', search_seq: 2, paper_indices: [3, 1],
    });
    expect(h.onAccepted).toHaveBeenCalledWith('a-4', 4);
    expect(h.onInterrupted).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledOnce();
  });

  it('marks the related-paper search of a PDF, and only that', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => sseResponse(['data: {"done":{"turn_id":"a"}}\n\n']));
    vi.stubGlobal('fetch', fetchMock);
    const ref = { kind: 'document' as const, id: 'd1', title: '내 원고' };
    await streamTurn('c1', '핵심은?', handlers(), undefined, ref);
    await streamTurn('c1', '관련 논문', handlers(), undefined, { ...ref, search: true });
    expect(fetchMock.mock.calls.map(call => JSON.parse(call[1].body).research_ref))
      .toEqual([{ kind: 'document', id: 'd1' }, { kind: 'document', id: 'd1', search: true }]);
  });

  it('says why a bare retry lost its PDF', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ...sseResponse([], 404), json: async () => ({ detail: '30일이 지나 삭제된 PDF예요.' }),
    }));
    const h = { ...handlers(), onSourceGone: vi.fn() };
    await streamTurn('c1', null, h);
    expect(h.onError.mock.calls[0][0]).toBe('30일이 지나 삭제된 PDF예요.');
    expect(h.onSourceGone).toHaveBeenCalledOnce();
  });

  it('ends on an error event and fires no second terminal callback', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([
      'data: {"delta": "부분"}\n\ndata: {"error": "검색에 실패했어요"}\n\n',
      'data: {"done": {"turn_id": "t", "intent": "search"}}\n\n',
    ])));
    const h = handlers();
    await streamTurn('c1', '후속 질문', h);
    expect(h.onError).toHaveBeenCalledTimes(1);
    // A stream-level error means the server saved the turn.
    expect(h.onError).toHaveBeenCalledWith('검색에 실패했어요', true);
    expect(h.onDone).not.toHaveBeenCalled();
  });

  it('reports a stream that closes without a terminal event', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse(['data: {"delta": "끊김"}\n\n'])));
    const h = handlers();
    await streamTurn('c1', null, h);
    expect(h.onError).toHaveBeenCalledTimes(1);
  });

  it('clears the session and signals logout on 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([], 401)));
    const onLogout = vi.fn();
    window.addEventListener('auth:logout', onLogout);
    const h = handlers();
    await streamTurn('c1', null, h);
    window.removeEventListener('auth:logout', onLogout);
    expect(storage.has('access_token')).toBe(false);
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledTimes(1);
  });

  it('shows the server detail of a 400 as the error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ...sseResponse([], 400),
      json: async () => ({ detail: '이전 답변이 아직 진행 중이에요.' }),
    }));
    const h = handlers();
    await streamTurn('c1', '또 질문', h);
    // Rejected before the server took it: the message was not saved.
    expect(h.onError).toHaveBeenCalledWith('이전 답변이 아직 진행 중이에요.', false);
  });

  it('checks the saved turn instead of blindly retrying a duplicate bare run', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ...sseResponse([], 400),
      json: async () => ({ detail: '이미 답변했거나 답변 중인 메시지입니다' }),
    }));
    const h = { ...handlers(), onInterrupted: vi.fn() };
    await streamTurn('c1', null, h);
    expect(h.onInterrupted).toHaveBeenCalledOnce();
    expect(h.onError).toHaveBeenCalledOnce();
  });

  it('does not log out a newer account when an old request returns 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      storage.set('access_token', 'new-token');
      return sseResponse([], 401);
    }));
    const h = { ...handlers(), onAuthExpired: vi.fn() };
    await streamTurn('c1', '안녕', h);
    expect(storage.get('access_token')).toBe('new-token');
    expect(h.onAuthExpired).not.toHaveBeenCalled();
  });

  it('stays silent when the caller aborts', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    }));
    const h = handlers();
    await streamTurn('c1', null, h, controller.signal);
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onDone).not.toHaveBeenCalled();
  });
});
