import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef, useState, type ComponentProps, type ReactNode } from 'react';
import { previewShare } from '../api/share';
import ReportViewer from '../components/mypage/ReportViewer';
import { getReviewReport, getVerificationDetail, generatePoster, generatePosterDirect } from '../api/review';

vi.mock('../api/share', () => ({ previewShare: vi.fn() }));
vi.mock('../api/review', async importOriginal => ({
  ...await importOriginal<typeof import('../api/review')>(),
  getReviewReport: vi.fn(), getVerificationDetail: vi.fn(), generatePoster: vi.fn(), generatePosterDirect: vi.fn(),
}));

const detail = {
  id: 'bm_1', title: 'Graph RAG survey', query: 'graph rag 2026',
  papers: [], report_markdown: '# Report\n\nBody', notes: '', highlights: [],
};
const share = { token: 'tok123', share_url: '/share/tok123', created_at: '2026-09-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' };

const base: ComponentProps<typeof ReportViewer> = {
  bookmarkDetail: detail, loadingDetail: false, hasSelectedBookmark: true,
  reportScrollRef: createRef<HTMLDivElement>(),
  userHighlights: [], sortedHighlights: [], applyUserHighlights: (children: ReactNode) => children,
  expandedHighlightId: null, setExpandedHighlightId: vi.fn(),
  highlightPopover: null, popoverPos: null, setHighlightPopover: vi.fn(),
  notesText: '', setNotesText: vi.fn(), notesSaving: false, notesCollapsed: true, setNotesCollapsed: vi.fn(),
  saveStatus: 'idle', autoHighlighting: false,
  onSaveNotes: vi.fn(), onAutoHighlight: vi.fn(), onClearAllHighlights: vi.fn(), onRemoveHighlight: vi.fn(),
  papersCollapsed: true, setPapersCollapsed: vi.fn(), onExportReport: vi.fn(),
  selectionToolbar: null, memoMode: false, memoInput: '', setMemoInput: vi.fn(),
  onAddHighlight: vi.fn(), onStartMemo: vi.fn(), onSaveMemo: vi.fn(), onCancelMemo: vi.fn(),
  citationTreeData: null, citationTreeLoading: false, citationTreeError: null, citationTreeWarning: null,
  onGenerateCitationTree: vi.fn(), onDeleteCitationTree: vi.fn(), onRenameBookmark: vi.fn(),
  shareInfo: null, shareLoading: false, onCreateShare: vi.fn(), onRevokeShare: vi.fn(),
} as unknown as ComponentProps<typeof ReportViewer>;

const setClipboard = (writeText: unknown) => {
  Object.defineProperty(navigator, 'clipboard', { value: writeText === undefined ? undefined : { writeText }, configurable: true });
  // The helper only trusts the async API on secure origins; jsdom is not one by default.
  Object.defineProperty(window, 'isSecureContext', { value: writeText !== undefined, configurable: true });
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => setClipboard(undefined));

describe('ReportViewer without a chat panel or PDF tab', () => {
  it('points the empty state at conversations for questions about bookmarks', () => {
    render(<ReportViewer {...base} hasSelectedBookmark={false} />);
    expect(screen.getByText(/북마크에 대해 묻고 싶으면 ‘이 리포트로 새 대화’를 누르거나 홈에서 ‘내 북마크에서 …’라고 물어보세요/)).toBeTruthy();
  });

  it('allows retrying an unavailable selection without opening the previous memo', () => {
    const retry = vi.fn();
    render(<ReportViewer {...base} bookmarkDetail={null} openNotes onRetryDetail={retry} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('opens each listed paper in the standalone viewer, in a new tab', () => {
    const papers = [{ title: 'HippoRAG', authors: ['B. Gutiérrez', 'Y. Shu'], year: 2024, pdf_url: 'https://arxiv.org/pdf/2405.14831' }];
    render(<ReportViewer {...base} bookmarkDetail={{ ...detail, papers }} papersCollapsed={false} />);
    const link = screen.getByRole('link', { name: /PDF 보기/ });
    const href = new URL(link.getAttribute('href')!, 'https://x');
    expect(href.pathname).toBe('/paper-viewer');
    expect(href.searchParams.get('title')).toBe('HippoRAG');
    expect(href.searchParams.get('pdf_url')).toBe('https://arxiv.org/pdf/2405.14831');
    expect(href.searchParams.get('authors')).toBe('B. Gutiérrez;Y. Shu');
    expect(href.searchParams.get('year')).toBe('2024');
    expect(href.searchParams.get('source')).toBe('bookmark');
    expect(href.searchParams.get('bookmarkId')).toBe('bm_1');
    expect(link.getAttribute('target')).toBe('_blank');
  });
});

describe('saved review continuity', () => {
  it('opens verification by keyboard, returns to the saved text and generates nothing on tab change', async () => {
    vi.mocked(getReviewReport).mockResolvedValue({ ...detail, session_id: 'r1', created_at: '', num_papers: 1 });
    vi.mocked(getVerificationDetail).mockResolvedValue({ session_id: 'r1', claims: [], cross_references: [], consensus: [] });
    render(<ReportViewer {...base} reviewSessionId="r1" />);
    expect(getReviewReport).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('tab', { name: '리포트' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '검증 근거' })).toHaveFocus();
    expect(await screen.findByText(/빠른 리뷰에는/)).toBeInTheDocument();
    expect(getVerificationDetail).toHaveBeenCalledWith('r1');
    fireEvent.click(screen.getByRole('tab', { name: '포스터' }));
    expect(await screen.findByRole('button', { name: '포스터 생성' })).toBeEnabled();
    expect(generatePoster).not.toHaveBeenCalled();
    expect(generatePosterDirect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: '리포트' }));
    expect(screen.getByText('Body')).toBeVisible();
  });

  it('can open the original review if the bookmark detail is unavailable', async () => {
    vi.mocked(getReviewReport).mockResolvedValue({ ...detail, session_id: 'r1', created_at: '', num_papers: 1 });
    render(<ReportViewer {...base} bookmarkDetail={null} reviewSessionId="r1" />);
    expect(screen.getByRole('alert')).toHaveTextContent('저장 자료');
    expect(await screen.findByText('Body')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '포스터' }));
    expect(screen.getByRole('button', { name: '포스터 생성' })).toBeEnabled();
  });

  it('keeps the saved report available when the original review has expired', async () => {
    vi.mocked(getReviewReport).mockRejectedValue({ response: { status: 404 } });
    vi.mocked(generatePosterDirect).mockResolvedValue({ status: 'succeeded', poster_html: '<div>Saved</div>' } as never);
    render(<ReportViewer {...base} reviewSessionId="expired" />);
    fireEvent.click(screen.getByRole('tab', { name: '포스터' }));
    expect(await screen.findByText(/저장된 리포트를 사용합니다/)).toHaveAttribute('role', 'status');
    expect(generatePosterDirect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '포스터 생성' }));
    expect(await screen.findByTitle('Graph RAG survey 포스터 미리보기')).toBeVisible();
    expect(generatePosterDirect).toHaveBeenCalledWith(detail.report_markdown, 1);
    expect(generatePoster).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: '리포트' }));
    expect(screen.getByText('Body')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '포스터' }));
    expect(await screen.findByTitle('Graph RAG survey 포스터 미리보기')).toBeVisible();
    expect(generatePosterDirect).toHaveBeenCalledTimes(1);
  });

  it('offers a dedicated highlight retry even with notes folded', () => {
    const retry = vi.fn();
    render(<ReportViewer {...base} highlightStatus="error" onRetryHighlights={retry} />);
    fireEvent.click(screen.getByRole('button', { name: '하이라이트 다시 저장' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(base.onSaveNotes).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '자동 하이라이트' })).toBeDisabled();
  });
});

describe('ReportViewer header', () => {
  it('keeps a failed memo save visible and offers retry', () => {
    render(<ReportViewer {...base} notesCollapsed={false} saveStatus="error" />);
    fireEvent.click(screen.getByRole('button', { name: '저장 실패 · 다시 시도' }));
    expect(base.onSaveNotes).toHaveBeenCalledTimes(1);
  });

  it('explains that a conflicting server edit did not overwrite the local draft', () => {
    render(<ReportViewer {...base} notesCollapsed={false} saveStatus="conflict" />);
    expect(screen.getByText('다른 화면의 변경 감지 · 현재 초안 보관')).toBeInTheDocument();
  });

  it('opens and focuses notes once when the library requests it', async () => {
    const consumed = vi.fn();
    function Harness() {
      const [collapsed, setCollapsed] = useState(true);
      return <ReportViewer {...base} notesCollapsed={collapsed} setNotesCollapsed={setCollapsed}
        openNotes onOpenNotesConsumed={consumed} />;
    }
    render(<Harness />);
    expect(screen.getByRole('region', { name: '메모와 하이라이트' })).toHaveAttribute('aria-label', '메모와 하이라이트');
    await waitFor(() => expect(screen.getByPlaceholderText('메모를 남겨 보세요...')).toHaveFocus());
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it('offers 이 리포트로 새 대화 beside the export actions and shows its error inline', () => {
    const onOpenInConversation = vi.fn();
    const { rerender } = render(<ReportViewer {...base} onOpenInConversation={onOpenInConversation} />);
    fireEvent.click(screen.getByRole('button', { name: /이 리포트로 새 대화/ }));
    expect(onOpenInConversation).toHaveBeenCalledTimes(1);
    rerender(<ReportViewer {...base} onOpenInConversation={onOpenInConversation} openingConversation />);
    expect(screen.getByRole('button', { name: /여는 중/ })).toBeDisabled();
    rerender(<ReportViewer {...base} onOpenInConversation={onOpenInConversation} conversationError="대화를 시작하지 못했어요." />);
    expect(screen.getByRole('alert').textContent).toBe('대화를 시작하지 못했어요.');
  });

  it('calls the highlight pass what it is, and shows the question the report answered', () => {
    render(<ReportViewer {...base} />);
    expect(screen.queryByText('Auto Review')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /자동 하이라이트/ }));
    expect(base.onAutoHighlight).toHaveBeenCalledTimes(1);
    expect(screen.getByText('검색어 · graph rag 2026')).toBeInTheDocument();
  });

  it('opens the title editor from a visible button, not only a double-click', () => {
    render(<ReportViewer {...base} />);
    fireEvent.click(screen.getByRole('button', { name: '제목 수정' }));
    expect(screen.getByDisplayValue('Graph RAG survey')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '제목 수정' })).not.toBeInTheDocument();
  });

  it('returns focus to the rename button after a keyboard exit, and saves on Enter', () => {
    render(<ReportViewer {...base} />);
    fireEvent.click(screen.getByRole('button', { name: '제목 수정' }));
    fireEvent.keyDown(screen.getByDisplayValue('Graph RAG survey'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: '제목 수정' })).toHaveFocus();
    expect(base.onRenameBookmark).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = screen.getByDisplayValue('Graph RAG survey');
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(base.onRenameBookmark).toHaveBeenCalledWith('Renamed');
    expect(screen.getByRole('button', { name: '제목 수정' })).toHaveFocus();
  });

  it('folds the paper list from the keyboard and names its regions in Korean', () => {
    const withPapers = { ...detail, papers: [{ title: 'Paper A', authors: ['A'], year: 2024 }] };
    render(<ReportViewer {...base} bookmarkDetail={withPapers} />);
    expect(screen.getByRole('region', { name: '리서치 리포트' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '메모와 하이라이트' })).toBeInTheDocument();
    const header = screen.getByRole('button', { name: /논문 \(1\)|Papers \(1\)/ });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(header, { key: 'Enter' });
    expect(base.setPapersCollapsed).toHaveBeenCalledWith(false);
  });

  it('requires a preview with private fields off, invalidates it on changes and confirms only that revision', async () => {
    const publish = vi.fn().mockResolvedValue(true);
    vi.mocked(previewShare).mockResolvedValue({
      revision: 'abc', content: { title: 'Graph RAG survey', created_at: '', report_markdown: '공유될 결과', papers: [], num_papers: 0 },
    });
    render(<ReportViewer {...base} onCreateShare={publish} />);
    fireEvent.click(screen.getByRole('button', { name: '공유' }));
    expect(screen.getByRole('dialog', { name: '리포트 공유' })).toBeInTheDocument();
    expect(screen.getByLabelText('개인 연구 메모')).not.toBeChecked();
    expect(screen.getByLabelText('하이라이트')).not.toBeChecked();
    expect(screen.getByLabelText('하이라이트 메모')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '공개 화면 미리보기' }));
    expect(await screen.findByText('공유될 결과')).toBeVisible();
    expect(publish).not.toHaveBeenCalled();
    expect(previewShare).toHaveBeenCalledWith('bm_1', expect.objectContaining({
      mode: 'snapshot', include_notes: false, include_highlights: false, include_highlight_memos: false,
    }));
    fireEvent.click(screen.getByRole('button', { name: '설정 변경' }));
    expect(screen.queryByRole('button', { name: '링크 만들기' })).toBeNull();
    fireEvent.click(screen.getByLabelText('하이라이트'));
    fireEvent.click(screen.getByLabelText('하이라이트 메모'));
    fireEvent.click(screen.getByRole('button', { name: '공개 화면 미리보기' }));
    fireEvent.click(await screen.findByRole('button', { name: '링크 만들기' }));
    await waitFor(() => expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      include_highlight_memos: true, include_notes: false, preview_revision: 'abc',
    })));
  });

  it('keeps an active link visible when revocation fails', async () => {
    render(<ReportViewer {...base} shareInfo={share} onRevokeShare={vi.fn().mockRejectedValue(new Error('offline'))} />);
    fireEvent.click(screen.getByRole('button', { name: '해제' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('해제');
    expect(screen.getByRole('button', { name: '복사' })).toBeEnabled();
  });

  it('does not claim a copy that did not happen', async () => {
    setClipboard(undefined);
    render(<ReportViewer {...base} shareInfo={share} />);
    fireEvent.click(screen.getByRole('button', { name: '복사' }));
    expect(await screen.findByRole('button', { name: '복사 실패' })).toBeInTheDocument();
  });

  it('reports a rejected clipboard write, and a successful one', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined);
    setClipboard(writeText);
    // The label resets on a two-second timer; fake the clock before it is set
    // so the reset can be stepped instead of waited out.
    vi.useFakeTimers();
    try {
      render(<ReportViewer {...base} shareInfo={share} />);
      fireEvent.click(screen.getByRole('button', { name: '복사' }));
      await act(async () => {});
      expect(screen.getByRole('button', { name: '복사 실패' })).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(2000); });
      expect(screen.getByRole('button', { name: '복사' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '복사' }));
      await act(async () => {});
      expect(screen.getByRole('button', { name: '복사됨!' })).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/share/tok123`);
    } finally {
      vi.useRealTimers();
    }
  });
});
