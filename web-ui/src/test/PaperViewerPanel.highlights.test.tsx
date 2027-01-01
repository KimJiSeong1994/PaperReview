import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PaperViewerPanel from '../components/mypage/PaperViewerPanel';
import * as client from '../api/client';
import type { HighlightItem } from '../api/client';

// pdf.js does not run in jsdom: the document is a stub that records what it was asked to load.
vi.mock('react-pdf', () => ({
  Document: ({ file, children, onLoadError, error }: { file: string; children?: unknown; onLoadError: () => void; error: unknown }) => (
    <div data-testid="pdf-document" data-file={file}>
      <button type="button" onClick={onLoadError}>fail load</button>
      {error as never}
      {children as never}
    </div>
  ),
  Page: () => <div data-testid="pdf-page" />,
  pdfjs: { GlobalWorkerOptions: {}, version: 'test' },
}));
vi.mock('../api/client', () => ({
  resolvePdfUrl: vi.fn().mockResolvedValue({ pdf_url: null, source: null }),
  batchResolvePdfUrls: vi.fn().mockResolvedValue({ results: [] }),
  getS2ReaderUrl: vi.fn().mockResolvedValue({ reader_url: null, pdf_url: null }),
  generatePdfHighlights: vi.fn(),
  explainMathFormula: vi.fn(),
}));
const bookmarkApi = vi.hoisted(() => ({ getBookmarkDetail: vi.fn(), updateBookmarkNotes: vi.fn() }));
vi.mock('../api/bookmarks', () => bookmarkApi);

beforeAll(() => {
  if (!('ResizeObserver' in globalThis)) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

const highlights: HighlightItem[] = [
  { id: 'h1', text: 'graph memory improves recall', color: '#86efac', memo: '', created_at: '', category: 'finding' },
  { id: 'h2', text: 'only English corpora', color: '#fda4af', memo: '', created_at: '', category: 'limitation' },
];

describe('PaperViewerPanel with tool-made highlights', () => {
  it('loads the paper through the PDF proxy and seeds its overlay with the given highlights', async () => {
    render(
      <PaperViewerPanel
        bookmarkDetail={{ papers: [{ title: 'HippoRAG', authors: ['B. Gutiérrez'], year: 2024, pdf_url: 'https://arxiv.org/pdf/2405.14831' }] }}
        loadingDetail={false}
        hasSelectedBookmark
        autoSelectFirst
        highlights={highlights}
      />,
    );
    const document = await screen.findByTestId('pdf-document');
    expect(document.getAttribute('data-file')).toContain('/api/pdf/proxy');
    expect(document.getAttribute('data-file')).toContain(encodeURIComponent('https://arxiv.org/pdf/2405.14831'));
    await waitFor(() => expect(screen.getByRole('button', { name: /임시 AI 강조 \(2\)/ })).toBeTruthy());
  });

  it('starts with an empty overlay when no highlights are given', async () => {
    render(
      <PaperViewerPanel
        bookmarkDetail={{ papers: [{ title: 'HippoRAG', authors: [], pdf_url: 'https://arxiv.org/pdf/2405.14831' }] }}
        loadingDetail={false}
        hasSelectedBookmark
        autoSelectFirst
      />,
    );
    await screen.findByTestId('pdf-document');
    expect(screen.getByRole('button', { name: /자동 하이라이트/ })).toBeTruthy();
  });

  it('resets the selected document when the paper collection changes', async () => {
    const first = { papers: [{ title: 'HippoRAG', authors: [], pdf_url: 'https://arxiv.org/pdf/2405.14831' }] };
    const second = { papers: [{ title: 'GraphRAG', authors: [], pdf_url: 'https://arxiv.org/pdf/2404.16130' }] };
    const { rerender } = render(
      <PaperViewerPanel
        bookmarkDetail={first}
        loadingDetail={false}
        hasSelectedBookmark
        autoSelectFirst
      />,
    );
    expect((await screen.findByTestId('pdf-document')).getAttribute('data-file'))
      .toContain(encodeURIComponent(first.papers[0].pdf_url));

    rerender(
      <PaperViewerPanel
        bookmarkDetail={second}
        loadingDetail={false}
        hasSelectedBookmark
        autoSelectFirst
      />,
    );
    await waitFor(() => expect(screen.getByTestId('pdf-document').getAttribute('data-file'))
      .toContain(encodeURIComponent(second.papers[0].pdf_url)));
  });

  it('labels temporary AI highlights and merges them into the saved bookmark on request', async () => {
    const existing = { id: 'old', text: 'existing evidence', color: '#ddd', memo: '', created_at: '' };
    bookmarkApi.getBookmarkDetail.mockResolvedValue({ notes: 'keep this memo', highlights: [existing] });
    bookmarkApi.updateBookmarkNotes.mockResolvedValue({});
    render(
      <PaperViewerPanel
        bookmarkDetail={{ papers: [{ title: 'HippoRAG', authors: [], pdf_url: 'https://arxiv.org/pdf/2405.14831' }] }}
        loadingDetail={false}
        hasSelectedBookmark
        autoSelectFirst
        bookmarkId="bm-1"
        highlights={highlights}
        highlightsSource="temporary"
      />,
    );
    const save = await screen.findByRole('button', { name: '저장 자료에 보관' });
    expect(screen.getByRole('button', { name: /임시 AI 강조 \(2\)/ })).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(bookmarkApi.updateBookmarkNotes).toHaveBeenCalledWith(
      'bm-1', undefined, [existing, ...highlights], undefined, ['old'],
    ));
    expect(screen.getByRole('button', { name: /저장된 강조 \(3\)/ })).toBeTruthy();
    expect(screen.getByRole('status')).toHaveTextContent('보관됨');
  });

  it('refetches and merges once when another tab changes highlights', async () => {
    const old = { id: 'old', text: 'old', color: '#ddd', memo: '', created_at: '' };
    const concurrent = { id: 'new', text: 'new in other tab', color: '#ddd', memo: '', created_at: '' };
    bookmarkApi.getBookmarkDetail
      .mockResolvedValueOnce({ highlights: [old] })
      .mockResolvedValueOnce({ highlights: [old, concurrent] });
    bookmarkApi.updateBookmarkNotes
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValueOnce({});
    render(<PaperViewerPanel bookmarkDetail={{ papers: [{ title: 'HippoRAG', authors: [], pdf_url: 'https://example.org/p.pdf' }] }}
      loadingDetail={false} hasSelectedBookmark autoSelectFirst bookmarkId="bm"
      highlights={highlights.slice(0, 1)} highlightsSource="temporary" />);
    fireEvent.click(await screen.findByRole('button', { name: '저장 자료에 보관' }));
    await waitFor(() => expect(bookmarkApi.updateBookmarkNotes).toHaveBeenCalledTimes(2));
    expect(bookmarkApi.updateBookmarkNotes).toHaveBeenLastCalledWith(
      'bm', undefined, [old, concurrent, highlights[0]], undefined, ['old', 'new'],
    );
    expect(screen.getByRole('status')).toHaveTextContent('보관됨');
  });

  it('renders paper choices as keyboard buttons', async () => {
    render(
      <PaperViewerPanel
        bookmarkDetail={{ papers: [
          { title: 'First', authors: [], pdf_url: 'https://example.org/first.pdf' },
          { title: 'Second', authors: [], pdf_url: 'https://example.org/second.pdf' },
        ] }}
        loadingDetail={false}
        hasSelectedBookmark
      />,
    );
    const second = screen.getByRole('button', { name: /Second/ });
    second.focus();
    fireEvent.keyDown(second, { key: 'Enter' });
    fireEvent.click(second);
    await waitFor(() => expect(second).toHaveAttribute('aria-pressed', 'true'));
  });

  it('restores a saved reading page when bookmark state arrives after the viewer', async () => {
    const detail = { papers: [{ title: 'First', authors: [], pdf_url: 'https://example.org/first.pdf' }] };
    const { rerender } = render(<PaperViewerPanel bookmarkDetail={detail} loadingDetail={false}
      hasSelectedBookmark autoSelectFirst initialPage={1} />);
    expect(await screen.findByRole('textbox', { name: '페이지 번호' })).toHaveValue('1');
    rerender(<PaperViewerPanel bookmarkDetail={detail} loadingDetail={false}
      hasSelectedBookmark autoSelectFirst bookmarkId="bm" initialPage={7} />);
    expect(await screen.findByRole('textbox', { name: '페이지 번호' })).toHaveValue('7');
  });

  it('opens the next source when the publisher refuses the PDF, and reports only when none is left', async () => {
    const publisher = 'https://publisher.example/a.pdf';
    const arxiv = 'https://arxiv.org/pdf/1710.10903.pdf';
    vi.mocked(client.resolvePdfUrl)
      .mockResolvedValueOnce({ pdf_url: arxiv, source: 'arxiv' })
      .mockResolvedValueOnce({ pdf_url: null, source: null });
    render(<PaperViewerPanel bookmarkDetail={{ papers: [{ title: 'GAT', authors: [], arxiv_id: '1710.10903', pdf_url: publisher }] }}
      loadingDetail={false} hasSelectedBookmark autoSelectFirst />);
    const fail = async () => fireEvent.click(await screen.findByRole('button', { name: 'fail load' }));
    const openFile = async (url: string) => waitFor(() => expect(screen.getByTestId('pdf-document').dataset.file)
      .toContain(encodeURIComponent(url)));

    await openFile(publisher);
    await fail();
    await openFile(arxiv);
    expect(client.resolvePdfUrl).toHaveBeenLastCalledWith('GAT', undefined, '1710.10903', [publisher]);

    await fail();
    await openFile(publisher); // nothing else: one retry of the paper's own link
    expect(client.resolvePdfUrl).toHaveBeenLastCalledWith('GAT', undefined, '1710.10903', [publisher, arxiv]);
    expect(screen.queryByText(/이 뷰어에서 PDF를 열 수 없습니다/)).toBeNull();
    await fail();
    expect(await screen.findByText(/이 뷰어에서 PDF를 열 수 없습니다/)).toBeTruthy();
    expect(client.resolvePdfUrl).toHaveBeenCalledTimes(2);
    expect(client.getS2ReaderUrl).not.toHaveBeenCalled();
  });

  it('keeps a fallback it already found when the reader returns to the paper', async () => {
    const [publisher, arxiv, other] = ['https://publisher.example/a.pdf', 'https://arxiv.org/pdf/1.pdf', 'https://arxiv.org/pdf/2.pdf'];
    vi.mocked(client.resolvePdfUrl).mockResolvedValueOnce({ pdf_url: arxiv, source: 'arxiv' });
    render(<PaperViewerPanel bookmarkDetail={{ papers: [
      { title: 'First', authors: [], pdf_url: publisher }, { title: 'Second', authors: [], pdf_url: other }] }}
      loadingDetail={false} hasSelectedBookmark autoSelectFirst />);
    const openFile = async (url: string) => waitFor(() => expect(screen.getByTestId('pdf-document').dataset.file)
      .toContain(encodeURIComponent(url)));
    await openFile(publisher);
    fireEvent.click(screen.getByRole('button', { name: 'fail load' }));
    await openFile(arxiv);
    fireEvent.click(screen.getByTitle('Second'));
    await openFile(other);
    fireEvent.click(screen.getByTitle('First'));
    await openFile(publisher);
    fireEvent.click(screen.getByRole('button', { name: 'fail load' }));
    await openFile(arxiv);
    await act(async () => {});
    await openFile(arxiv);
    expect(client.resolvePdfUrl).toHaveBeenCalledOnce();
  });

  it('keeps the open fallback when a slow batch lookup returns the link that failed', async () => {
    const [dead, arxiv] = ['https://publisher.example/a.pdf', 'https://arxiv.org/pdf/1.pdf'];
    let finishBatch: (value: unknown) => void = () => {};
    vi.mocked(client.batchResolvePdfUrls).mockReturnValueOnce(new Promise(resolve => { finishBatch = resolve as never; }));
    vi.mocked(client.resolvePdfUrl)
      .mockResolvedValueOnce({ pdf_url: dead, source: 'unpaywall' })
      .mockResolvedValueOnce({ pdf_url: arxiv, source: 'arxiv' });
    render(<PaperViewerPanel bookmarkDetail={{ papers: [{ title: 'First', authors: [] }] }}
      loadingDetail={false} hasSelectedBookmark autoSelectFirst />);
    const openFile = async (url: string) => waitFor(() => expect(screen.getByTestId('pdf-document').dataset.file)
      .toContain(encodeURIComponent(url)));
    await openFile(dead);
    fireEvent.click(screen.getByRole('button', { name: 'fail load' }));
    await openFile(arxiv);
    await act(async () => finishBatch({ results: [{ pdf_url: dead, source: 'unpaywall' }] }));
    await openFile(arxiv);
  });

  it('offers an article link when no open PDF can be resolved', async () => {
    render(<PaperViewerPanel bookmarkDetail={{ papers: [{ title: 'Paper', authors: [], arxiv_id: '2401.01234' }] }}
      loadingDetail={false} hasSelectedBookmark autoSelectFirst />);
    expect(await screen.findByRole('link', { name: /원문 보기/ })).toHaveAttribute('href', 'https://arxiv.org/abs/2401.01234');
  });

  it('hands selected PDF text to an editable question action without making a request', async () => {
    const ask = vi.fn();
    render(<PaperViewerPanel bookmarkDetail={{ papers: [{ title: 'First', authors: [], pdf_url: 'https://example.org/first.pdf' }] }}
      loadingDetail={false} hasSelectedBookmark autoSelectFirst onAskSelection={ask} />);
    const document = await screen.findByTestId('pdf-document');
    const node = window.document.createTextNode('selected  '.repeat(180));
    document.dataset.page = '7';
    document.appendChild(node);
    const selection = {
      anchorNode: node, focusNode: node, isCollapsed: false, rangeCount: 1,
      toString: () => node.textContent!,
      getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 20, top: 80 }) }),
    } as unknown as Selection;
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    await act(async () => {});
    fireEvent(window.document, new Event('selectionchange'));
    expect(await screen.findByRole('toolbar')).toHaveTextContent(/1,200자/);
    fireEvent.click(screen.getByRole('button', { name: '설명 질문' }));
    expect(ask).not.toHaveBeenCalled();
    const excerpt = screen.getByRole('textbox', { name: '질문에 포함할 원문' });
    expect((excerpt as HTMLTextAreaElement).value.length).toBeGreaterThan(1200);
    expect(screen.getByRole('button', { name: '질문 초안 열기' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '뒤 1,200자' }));
    expect((excerpt as HTMLTextAreaElement).value.length).toBe(1200);
    fireEvent.change(excerpt, { target: { value: 'selected final sentence' } });
    fireEvent.click(screen.getByRole('button', { name: '질문 초안 열기' }));
    expect(ask).toHaveBeenCalledOnce();
    expect(ask).toHaveBeenCalledWith('selected final sentence', 'explain', '7');
    expect(bookmarkApi.updateBookmarkNotes).not.toHaveBeenCalled();
  });
});
