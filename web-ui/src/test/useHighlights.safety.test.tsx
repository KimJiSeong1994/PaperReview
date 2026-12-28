import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateBookmarkNotes } from '../api/client';
import { useHighlights } from '../hooks/useHighlights';
import type { Bookmark } from '../components/mypage/types';

vi.mock('../api/client', () => ({
  updateBookmarkNotes: vi.fn(),
  autoHighlightBookmark: vi.fn(),
}));

const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  } satisfies Storage;
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage() });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: storage() });

const bookmark: Bookmark = {
  id: 'paper/1', title: 'Paper', session_id: '', query: '', num_papers: 1,
  created_at: '', tags: [], topic: 'RAG',
};

function setup() {
  return renderHook(() => useHighlights(bookmark, { id: bookmark.id }, vi.fn(), { current: null }));
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.setItem('username', 'alice');
});

describe('memo save safety', () => {
  it('keeps a scoped recovery draft when an autosave fails and retries it', async () => {
    vi.useFakeTimers();
    vi.mocked(updateBookmarkNotes).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    const first = setup();
    act(() => first.result.current.initFromDetail('server memo', []));
    act(() => first.result.current.setNotesText('edited memo'));
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(first.result.current.saveStatus).toBe('error');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(first.result.current.saveStatus).toBe('error');
    first.unmount();

    const second = setup();
    act(() => second.result.current.initFromDetail('server memo', []));
    expect(second.result.current.notesText).toBe('edited memo');
    expect(second.result.current.saveStatus).toBe('unsaved');
    await act(async () => { await second.result.current.handleSaveNotes(); });
    expect(updateBookmarkNotes).toHaveBeenLastCalledWith('paper/1', 'edited memo', undefined, 'server memo');
    expect(second.result.current.saveStatus).toBe('saved');
    second.unmount();
    vi.useRealTimers();
  });

  it('never submits a recovered draft over a newer server note on exit', () => {
    sessionStorage.setItem('jh.notesDraft:alice:paper%2F1', 'local text');
    const hook = setup();
    act(() => hook.result.current.initFromDetail('remote text', [], bookmark.id));
    expect(hook.result.current.recoveredBase).toBe('remote text');
    act(() => hook.result.current.setNotesText('local edit'));
    hook.unmount();
    expect(updateBookmarkNotes).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('jh.notesDraft:alice:paper%2F1')).toBe('local edit');
  });

  it('isolates recovery drafts by account', () => {
    const alice = setup();
    act(() => alice.result.current.initFromDetail('server memo', []));
    act(() => alice.result.current.setNotesText('alice draft'));
    alice.unmount();

    localStorage.setItem('username', 'bob');
    const bob = setup();
    act(() => bob.result.current.initFromDetail('server memo', []));
    expect(bob.result.current.notesText).toBe('server memo');
    bob.unmount();
  });

  it('opens a recovered draft over an empty server note and detects a later server edit on blur', async () => {
    sessionStorage.setItem('jh.notesDraft:alice:paper%2F1', 'recovered note');
    vi.mocked(updateBookmarkNotes).mockRejectedValueOnce({ response: { status: 409 } });
    const hook = setup();
    act(() => hook.result.current.initFromDetail('', [], bookmark.id));
    expect(hook.result.current.notesText).toBe('recovered note');
    expect(hook.result.current.notesCollapsed).toBe(false);
    expect(hook.result.current.saveStatus).toBe('unsaved');
    await act(async () => { await hook.result.current.handleSaveNotes(); });
    expect(updateBookmarkNotes).toHaveBeenCalledWith('paper/1', 'recovered note', undefined, '');
    expect(hook.result.current.saveStatus).toBe('conflict');
    expect(sessionStorage.getItem('jh.notesDraft:alice:paper%2F1')).toBe('recovered note');
    hook.unmount();
  });

  it('serializes saves and leaves the newest edit on the server', async () => {
    let finishFirst!: () => void;
    vi.mocked(updateBookmarkNotes)
      .mockReturnValueOnce(new Promise(resolve => { finishFirst = () => resolve({}); }))
      .mockResolvedValueOnce({});
    const hook = setup();
    act(() => hook.result.current.initFromDetail('', []));
    act(() => hook.result.current.setNotesText('first'));
    let first!: Promise<void>;
    act(() => { first = hook.result.current.handleSaveNotes(); });
    await waitFor(() => expect(updateBookmarkNotes).toHaveBeenCalledTimes(1));
    act(() => hook.result.current.setNotesText('second'));
    act(() => { void hook.result.current.handleSaveNotes(); });
    expect(updateBookmarkNotes).toHaveBeenCalledTimes(1);
    await act(async () => { finishFirst(); await first; });
    await waitFor(() => expect(updateBookmarkNotes).toHaveBeenCalledTimes(2));
    expect(updateBookmarkNotes).toHaveBeenLastCalledWith('paper/1', 'second', undefined, 'first');
    hook.unmount();
  });

  it('keeps the local draft instead of overwriting a newer server memo', async () => {
    vi.mocked(updateBookmarkNotes).mockRejectedValueOnce({ response: { status: 409 } });
    const hook = setup();
    act(() => hook.result.current.initFromDetail('server memo', []));
    act(() => hook.result.current.setNotesText('my local edit'));
    await act(async () => { await hook.result.current.handleSaveNotes(); });
    expect(updateBookmarkNotes).toHaveBeenCalledWith('paper/1', 'my local edit', undefined, 'server memo');
    expect(hook.result.current.saveStatus).toBe('conflict');
    hook.unmount();
  });

  it('never copies A text into B and preserves B while A is still saving', async () => {
    let finishA!: () => void;
    vi.mocked(updateBookmarkNotes)
      .mockReturnValueOnce(new Promise(resolve => { finishA = () => resolve({}); }))
      .mockResolvedValueOnce({});
    const second = { ...bookmark, id: 'paper/2', title: 'Second' };
    const hook = renderHook(({ selected }: { selected: Bookmark }) => (
      useHighlights(selected, { id: selected.id }, vi.fn(), { current: null })
    ), { initialProps: { selected: bookmark } });
    act(() => hook.result.current.initFromDetail('A server', [], bookmark.id));
    act(() => hook.result.current.setNotesText('A edited'));
    act(() => { void hook.result.current.handleSaveNotes(); });
    await waitFor(() => expect(updateBookmarkNotes).toHaveBeenCalledTimes(1));

    hook.rerender({ selected: second });
    act(() => hook.result.current.initFromDetail('B server', [], second.id));
    expect(hook.result.current.notesText).toBe('B server');
    act(() => hook.result.current.setNotesText('B edited'));
    act(() => { void hook.result.current.handleSaveNotes(); });
    expect(updateBookmarkNotes).toHaveBeenCalledTimes(1);
    await act(async () => { finishA(); });
    await waitFor(() => expect(updateBookmarkNotes).toHaveBeenCalledTimes(2));
    expect(updateBookmarkNotes).toHaveBeenNthCalledWith(1, 'paper/1', 'A edited', undefined, 'A server');
    expect(updateBookmarkNotes).toHaveBeenNthCalledWith(2, 'paper/2', 'B edited', undefined, 'B server');
    hook.unmount();
  });
});
