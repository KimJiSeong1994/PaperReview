import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useExploration } from '../hooks/useExploration';
import { getCitationTree } from '../api/client';
import type { Bookmark, CitationTreeData } from '../components/mypage/types';

vi.mock('../api/client', () => ({
  generateCitationTree: vi.fn(),
  getCitationTree: vi.fn(),
  deleteCitationTree: vi.fn(),
}));

const bookmark = (id: string): Bookmark => ({
  id, title: id, session_id: 's', query: '', num_papers: 1,
  created_at: '2026-01-01T00:00:00Z', tags: [], topic: 'General',
});
const tree = (id: string, skipped_papers: string[] = []): CitationTreeData => ({
  nodes: [{ id, title: id, authors: [], year: 2026, citations: 0, depth: 0, direction: 'root', x: 0, y: 0 }],
  edges: [], root_paper_ids: [id], generated_at: '2026-01-01T00:00:00Z', skipped_papers,
});

describe('useExploration bookmark state', () => {
  it('reads an embedded tree directly and does not leak it to the next bookmark', () => {
    const setBookmarks = vi.fn();
    const first = bookmark('one');
    const second = bookmark('two');
    type Detail = { id: string; citation_tree?: CitationTreeData };
    const { result, rerender } = renderHook(
      ({ selected, detail }: { selected: Bookmark; detail: Detail }) => useExploration(selected, setBookmarks, detail),
      { initialProps: { selected: first, detail: { id: 'one', citation_tree: tree('one', ['missing']) } as Detail } },
    );
    expect(result.current.citationTreeData?.nodes[0].id).toBe('one');
    expect(result.current.citationTreeWarning).toContain('1 paper');

    rerender({ selected: second, detail: { id: 'two' } });
    expect(result.current.citationTreeData).toBeNull();
    expect(result.current.citationTreeWarning).toBeNull();

    rerender({ selected: first, detail: { id: 'one', citation_tree: tree('one') } });
    expect(result.current.citationTreeData?.nodes[0].id).toBe('one');
    expect(result.current.citationTreeWarning).toBeNull();
  });

  it('ignores a stale A response after B starts and rejects malformed stored trees', async () => {
    let resolveA!: (tree: CitationTreeData) => void;
    let resolveB!: (tree: CitationTreeData) => void;
    vi.mocked(getCitationTree)
      .mockReturnValueOnce(new Promise(resolve => { resolveA = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { resolveB = resolve; }));
    const setBookmarks = vi.fn();
    const first = bookmark('one');
    const second = bookmark('two');
    type Detail = { id: string; citation_tree?: CitationTreeData | { edges: [] } };
    const { result, rerender } = renderHook(
      ({ selected, detail }: { selected: Bookmark; detail: Detail }) => useExploration(selected, setBookmarks, detail),
      { initialProps: { selected: first, detail: { id: 'one' } as Detail } },
    );

    act(() => { void result.current.handleLoadCitationTree('one'); });
    rerender({ selected: second, detail: { id: 'two', citation_tree: { edges: [] } } });
    expect(result.current.citationTreeData).toBeNull();
    act(() => { void result.current.handleLoadCitationTree('two'); });

    await act(async () => { resolveA(tree('one')); });
    expect(result.current.citationTreeLoading).toBe(true);
    expect(result.current.citationTreeData).toBeNull();

    await act(async () => { resolveB(tree('two')); });
    expect(result.current.citationTreeLoading).toBe(false);
    expect(result.current.citationTreeData?.nodes[0].id).toBe('two');

    rerender({ selected: first, detail: { id: 'one', citation_tree: tree('fresh-one') } });
    expect(result.current.citationTreeData?.nodes[0].id).toBe('fresh-one');
  });
});
