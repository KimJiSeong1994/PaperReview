import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import PaperViewerRoute from '../components/PaperViewerRoute';
import { viewerHrefForPaper } from '../utils/blogPaperReference';
import { getBookmarkDetail } from '../api/bookmarks';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../api/bookmarks', () => ({ getBookmarkDetail: vi.fn() }));
vi.mock('../components/mypage/PaperViewerPanel', () => ({
  default: ({ bookmarkDetail, bookmarkId, highlights, initialPage, onPageChange, onAskSelection }: {
    bookmarkDetail: { papers: unknown[] }; bookmarkId?: string; highlights?: unknown[]; initialPage?: number;
    onPageChange?: (page: number) => void;
    onAskSelection?: (text: string, action: 'explain' | 'translate', pages: string) => void;
  }) => (
    <><div data-testid="viewer-paper">{JSON.stringify({ paper: bookmarkDetail.papers[0], bookmarkId, highlights, initialPage })}</div>
      <button type="button" onClick={() => onPageChange?.(9)}>go page 9</button>
      <button type="button" onClick={() => onAskSelection?.('chosen source sentence', 'translate', '7–8')}>translate selected</button></>
  ),
}));

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, String(value)); },
  removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear(),
  key: (index: number) => [...values.keys()][index] ?? null,
  get length() { return values.size; },
} satisfies Storage });

function Probe() {
  const location = useLocation();
  return <output data-testid="location">{JSON.stringify([location.pathname, location.state])}</output>;
}

describe('recommendation viewer identity handoff', () => {
  it.each([
    ['openalex_id', 'W123456'],
    ['semantic_scholar_id', 'a'.repeat(40)],
    ['pmid', '123456'],
  ])('retains %s in the actual viewer panel metadata', async (field, value) => {
    const href = viewerHrefForPaper({ title: 'Provider-only paper', [field]: value }, 'recommendation');
    render(<MemoryRouter initialEntries={[href]}><PaperViewerRoute /></MemoryRouter>);
    const { paper } = JSON.parse((await screen.findByTestId('viewer-paper')).textContent!);
    expect(paper[field]).toBe(value);
    expect(paper.title).toBe('Provider-only paper');
    expect(paper.doi).toBeUndefined();
  });

  it('uses an owned matching bookmark for saved highlights, notes and an exact question reference', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({
      id: 'bm/1', papers: [{ title: 'Exact paper', doi: '10.1234/exact' }],
      highlights: [{ id: 'h', text: 'evidence' }],
    });
    localStorage.setItem('username', 'alice');
    localStorage.setItem('jh.pdfPage:alice:bm%2F1:10.1234%2Fexact', '7');
    const href = viewerHrefForPaper({ title: 'Exact paper', doi: '10.1234/exact' }, 'bookmark', 'bm/1');
    render(<MemoryRouter initialEntries={[href]}><Routes>
      <Route path="/paper-viewer" element={<PaperViewerRoute />} />
      <Route path="/" element={<Probe />} />
    </Routes></MemoryRouter>);
    const viewer = JSON.parse((await screen.findByTestId('viewer-paper')).textContent!);
    expect(viewer).toMatchObject({ bookmarkId: 'bm/1', initialPage: 7, highlights: [{ id: 'h' }] });
    expect(screen.getByRole('link', { name: '저장 메모 열기' })).toHaveAttribute('href', '/mypage?bookmark=bm%2F1');
    fireEvent.click(screen.getByRole('button', { name: 'go page 9' }));
    expect(localStorage.getItem('jh.pdfPage:alice:bm%2F1:10.1234%2Fexact')).toBe('9');
    fireEvent.click(screen.getByRole('button', { name: '이 논문으로 질문' }));
    const [path, state] = JSON.parse(screen.getByTestId('location').textContent!);
    expect(path).toBe('/');
    expect(state).toMatchObject({
      researchDraft: expect.stringContaining('DOI 10.1234/exact'),
      researchRef: { kind: 'bookmark', id: 'bm/1', title: 'Exact paper' },
    });
  });

  it('does not bind a mismatched bookmark from a tampered viewer URL', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({ id: 'bm', papers: [{ title: 'Chosen', doi: '10.1/other' }], highlights: [] });
    const href = viewerHrefForPaper({ title: 'Chosen', doi: '10.1/chosen' }, 'bookmark', 'bm');
    render(<MemoryRouter initialEntries={[href]}><PaperViewerRoute /></MemoryRouter>);
    const viewer = JSON.parse((await screen.findByTestId('viewer-paper')).textContent!);
    expect(viewer.bookmarkId).toBeUndefined();
    expect(screen.queryByRole('link', { name: '저장 메모 열기' })).toBeNull();
  });

  it('opens selected text as an editable grounded translation draft without sending it', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({
      id: 'bm', papers: [{ title: 'Exact', doi: '10.2/exact' }], highlights: [],
    });
    const href = viewerHrefForPaper({ title: 'Exact', doi: '10.2/exact' }, 'bookmark', 'bm');
    render(<MemoryRouter initialEntries={[href]}><Routes>
      <Route path="/paper-viewer" element={<PaperViewerRoute />} />
      <Route path="/" element={<Probe />} />
    </Routes></MemoryRouter>);
    await screen.findByRole('link', { name: '저장 메모 열기' });
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    fireEvent.click(screen.getByRole('button', { name: 'translate selected' }));
    const [path, state] = JSON.parse(screen.getByTestId('location').textContent!);
    expect(path).toBe('/');
    expect(state.researchDraft).toContain('DOI 10.2/exact');
    expect(state.researchDraft).toContain('PDF 7–8쪽');
    expect(state.run).toBeUndefined();
    expect(state).toMatchObject({
      researchDraft: expect.stringContaining('chosen source sentence'),
      researchRef: { kind: 'bookmark', id: 'bm', title: 'Exact' },
    });
  });
});
