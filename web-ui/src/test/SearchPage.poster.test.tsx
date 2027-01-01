import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import SearchPage from '../components/SearchPage';
import {
  downloadPosterPdf,
  fetchBatchReferences,
  generatePoster,
  getGraphData,
  saveBookmark,
  searchPapers,
  startDeepReview,
} from '../api/client';
import { api } from '../api/base';
import { useDeepReview } from '../hooks/useDeepReview';

// The home composer (first screen) or the results-page search bar.
const SEARCH_BOX = /^(논문 검색|궁금한 주제나 질문을 편하게 적어 주세요)$/;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../api/client', async () => {
  const reviewApi = await vi.importActual<typeof import('../api/review')>('../api/review');
  return {
    classifyPosterError: reviewApi.classifyPosterError,
    classifyPosterResponse: reviewApi.classifyPosterResponse,
    // This suite drives the results page: a failed conversation create falls back to direct search.
    createConversation: vi.fn().mockRejectedValue(new Error('conversations unavailable')),
    downloadPosterPdf: vi.fn(),
    fetchBatchReferences: vi.fn(),
    generatePoster: vi.fn(),
    generatePosterDirect: vi.fn(),
    getGraphData: vi.fn(),
    saveBookmark: vi.fn(),
    searchPapers: vi.fn(),
    startDeepReview: vi.fn(),
    trackSearchClick: vi.fn(),
  };
});

const reviewMocks = vi.hoisted(() => ({ startReview: vi.fn(), resetReview: vi.fn() }));
vi.mock('../hooks/useDeepReview', () => ({ useDeepReview: vi.fn() }));
const authState = vi.hoisted(() => ({ isAuthenticated: true, setShowLoginModal: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../analytics/events', () => ({
  trackBookmarkSave: vi.fn(),
  trackDeepReviewComplete: vi.fn(),
  trackDeepReviewFail: vi.fn(),
  trackDeepReviewStart: vi.fn(),
  trackPaperSelect: vi.fn(),
  trackPosterGenerateComplete: vi.fn(),
  trackPosterGenerateFail: vi.fn(),
  trackPosterGenerateStart: vi.fn(),
  trackReportDownload: vi.fn(),
  trackSearchEvent: vi.fn(),
}));

async function submitSearch(query: string) {
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText(SEARCH_BOX), { target: { value: query } });
    fireEvent.click(screen.getByRole('button', { name: '논문 검색' }));
  });
}

async function renderSearched() {
  vi.mocked(searchPapers).mockResolvedValue({
    results: {
      arxiv: [{
        doc_id: 'paper-1',
        title: 'Poster Paper',
        authors: ['A. Researcher'],
        year: 2026,
        abstract: 'abstract',
      }],
    },
    total: 1,
  });

  const view = render(
    <MemoryRouter initialEntries={['/']}>
      <SearchPage />
    </MemoryRouter>,
  );
  await submitSearch('poster accessibility');
  await waitFor(() => expect(getGraphData).toHaveBeenCalledTimes(1));
  return view;
}

/** Drops authentication the way logout() does: state flips, SearchPage stays mounted. */
async function deauthenticate(rerender: (ui: ReactElement) => void) {
  authState.isAuthenticated = false;
  await act(async () => {
    rerender(
      <MemoryRouter initialEntries={['/']}>
        <SearchPage />
      </MemoryRouter>,
    );
  });
}

/** The next user signs in on the same mounted page; search needs that now. */
async function reauthenticate(rerender: (ui: ReactElement) => void) {
  authState.isAuthenticated = true;
  await act(async () => {
    rerender(
      <MemoryRouter initialEntries={['/']}>
        <SearchPage />
      </MemoryRouter>,
    );
  });
}

async function selectFirstPaper() {
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: /리뷰 선택/ }));
  });
}

/** Select a paper and run Deep Research, so the report panel is on screen. */
async function startReview() {
  vi.mocked(startDeepReview).mockResolvedValue({ session_id: 'review-session-1' } as never);
  await selectFirstPaper();
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /tools/i }));
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /deep research/i }));
  });
}

/** Search, then open the poster through the tools menu — the trigger the menu hands focus back to. */
async function openPoster() {
  const view = await renderSearched();

  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /tools/i }));
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /generate poster/i }));
  });
  await screen.findByTitle('Poster Preview');
  return view;
}

describe('Poster modal accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.isAuthenticated = true;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(useDeepReview).mockReturnValue({
      reviewSessionId: 'review-session-1',
      reviewStatus: 'completed',
      reviewProgress: '',
      reviewReport: 'review report markdown',
      verificationStats: null,
      startReview: reviewMocks.startReview,
      resetReview: reviewMocks.resetReview,
    } as never);
    vi.mocked(getGraphData).mockResolvedValue({ nodes: [], edges: [] });
    vi.mocked(fetchBatchReferences).mockResolvedValue({ references: [] });
    vi.mocked(generatePoster).mockResolvedValue({
      success: true,
      session_id: 'review-session-1',
      poster_status: 'succeeded',
      poster_html: '<html>poster</html>',
      poster_path: '/poster.html',
    });
  });

  it('names the dialog and its close button, and focuses into the dialog when it opens', async () => {
    await openPoster();

    const dialog = screen.getByRole('dialog', { name: 'Conference Poster' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(document.activeElement).toBe(dialog);
    // The × glyph alone announces nothing.
    expect(screen.getByRole('button', { name: 'Close poster' })).toBeInTheDocument();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    await openPoster();

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /tools/i }));
  });

  it('returns focus to the trigger when closed with the close button', async () => {
    await openPoster();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close poster' }));
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /tools/i }));
  });
});

// The response HTML is the only copy: nothing persists it server-side, so a
// discarded poster costs another run of up to POSTER_TIMEOUT_SECONDS (240s).
describe('Poster survives closing the modal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.isAuthenticated = true;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(useDeepReview).mockReturnValue({
      reviewSessionId: 'review-session-1',
      reviewStatus: 'completed',
      reviewProgress: '',
      reviewReport: 'review report markdown',
      verificationStats: null,
      startReview: reviewMocks.startReview,
      resetReview: reviewMocks.resetReview,
    } as never);
    vi.mocked(getGraphData).mockResolvedValue({ nodes: [], edges: [] });
    vi.mocked(fetchBatchReferences).mockResolvedValue({ references: [] });
    vi.mocked(generatePoster).mockResolvedValue({
      success: true,
      session_id: 'review-session-1',
      poster_status: 'succeeded',
      poster_html: '<html>poster</html>',
      poster_path: '/poster.html',
    });
  });

  it.each([
    ['the close button', () => fireEvent.click(screen.getByRole('button', { name: 'Close poster' }))],
    ['the overlay', () => fireEvent.click(document.querySelector('.poster-modal-overlay') as HTMLElement)],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('reopens the same poster after closing with %s', async (_label, close) => {
    await openPoster();

    await act(async () => {
      close();
    });
    expect(screen.queryByTitle('Poster Preview')).not.toBeInTheDocument();

    // Reopening must not pay for a second run.
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /tools/i }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View Poster' }));
    });

    expect(await screen.findByTitle('Poster Preview')).toHaveAttribute(
      'srcdoc',
      '<html>poster</html>',
    );
    expect(generatePoster).toHaveBeenCalledTimes(1);
  });

  it('still returns focus to the trigger when a reopened poster is closed', async () => {
    await openPoster();
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /tools/i }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View Poster' }));
    });
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Conference Poster' }));

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /tools/i }));
  });

  it('drops the poster on logout so the next user cannot reopen it', async () => {
    // logout() never unmounts a SearchPage already sitting on '/', so a poster
    // that now outlives its modal would otherwise still be one click away for
    // whoever logs in next on this device.
    const { rerender } = await openPoster();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close poster' }));
    });

    await deauthenticate(rerender);

    expect(screen.queryByRole('button', { name: /tools/i })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Poster Preview')).not.toBeInTheDocument();
    await reauthenticate(rerender);
    await submitSearch('fresh search after logout');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /tools/i }));
    });
    expect(screen.queryByRole('button', { name: 'View Poster' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Generate Poster' })).toBeInTheDocument();
    expect(screen.queryByTitle('Poster Preview')).not.toBeInTheDocument();
  });

  it('drops the review report on logout, leaving no download button behind', async () => {
    const { rerender } = await renderSearched();
    await startReview();

    // Present first, so its absence below means something.
    expect(screen.getByText('Deep Research Report')).toBeInTheDocument();
    expect(screen.getByTitle('Download as Markdown')).toBeInTheDocument();

    await deauthenticate(rerender);

    expect(screen.queryByText('Deep Research Report')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Download as Markdown')).not.toBeInTheDocument();
    // The panel is gone because showReport was cleared; the report text itself
    // is dropped by the hook's own reset, which SearchPage must ask for.
    expect(reviewMocks.resetReview).toHaveBeenCalled();
  });

  it.each(['review', 'bookmark'])('opens login after %s authorization expires', async action => {
    await renderSearched();
    const reason = { response: { status: 401 }, message: 'private status' };
    if (action === 'review') vi.mocked(startDeepReview).mockRejectedValueOnce(reason);
    await startReview();
    if (action === 'bookmark') {
      vi.mocked(saveBookmark).mockRejectedValueOnce(reason);
      await act(async () => { fireEvent.click(screen.getByTitle('Save as Bookmark')); });
    }
    expect(authState.setShowLoginModal).toHaveBeenCalledWith(true);
    expect(screen.queryByText(/private status/)).toBeNull();
  });

  it.each(['review', 'bookmark'])('does not disclose %s exception payloads', async action => {
    await renderSearched();
    const error = new Error('private server trace');
    if (action === 'review') vi.mocked(startDeepReview).mockRejectedValueOnce(error);
    await startReview();
    if (action === 'bookmark') {
      vi.mocked(saveBookmark).mockRejectedValueOnce(error);
      await act(async () => { fireEvent.click(screen.getByTitle('Save as Bookmark')); });
    }
    expect(screen.queryByText(/private server trace/)).toBeNull();
    expect(screen.getByText(action === 'review' ? /리뷰를 시작하지 못했습니다/ : /북마크를 저장하지 못했습니다/)).toBeVisible();
  });

  it('clears the review selection on logout', async () => {
    const { rerender } = await renderSearched();
    await selectFirstPaper();
    expect(screen.getByRole('checkbox', { name: /리뷰 선택/ })).toBeChecked();

    await deauthenticate(rerender);

    expect(screen.queryByRole('checkbox', { name: /리뷰 선택/ })).not.toBeInTheDocument();
    await reauthenticate(rerender);
    await submitSearch('fresh search after logout');
    expect(screen.getByRole('checkbox', { name: /리뷰 선택/ })).not.toBeChecked();
  });
});

// The poster HTML the browser holds is the only copy, so the PDF export posts
// it back rather than naming a server-side session.
describe('Poster PDF download', () => {
  let clickSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    authState.isAuthenticated = true;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(useDeepReview).mockReturnValue({
      reviewSessionId: 'review-session-1',
      reviewStatus: 'completed',
      reviewProgress: '',
      reviewReport: 'review report markdown',
      verificationStats: null,
      startReview: reviewMocks.startReview,
      resetReview: reviewMocks.resetReview,
    } as never);
    vi.mocked(getGraphData).mockResolvedValue({ nodes: [], edges: [] });
    vi.mocked(fetchBatchReferences).mockResolvedValue({ references: [] });
    vi.mocked(generatePoster).mockResolvedValue({
      success: true,
      session_id: 'review-session-1',
      poster_status: 'succeeded',
      poster_html: '<html>poster</html>',
      poster_path: '/poster.html',
    });
    // jsdom ships no object-URL support; the download path needs both.
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:poster'),
      revokeObjectURL: vi.fn(),
    }));
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    clickSpy.mockRestore();
  });

  it('posts the poster HTML and downloads under the server-supplied filename', async () => {
    vi.mocked(downloadPosterPdf).mockResolvedValue({
      blob: new Blob(['%PDF'], { type: 'application/pdf' }),
      filename: 'poster-abc123def456.pdf',
    });
    await openPoster();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    });

    expect(downloadPosterPdf).toHaveBeenCalledWith('<html>poster</html>', expect.any(AbortSignal));
    const anchor = clickSpy.mock.instances[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('poster-abc123def456.pdf');
  });

  it('disables the button while rendering, so a second click costs nothing', async () => {
    // PDF rendering runs Chromium and can take tens of seconds.
    vi.mocked(downloadPosterPdf).mockReturnValue(new Promise(() => {}));
    await openPoster();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    });

    const busy = screen.getByRole('button', { name: 'Generating PDF...' });
    expect(busy).toBeDisabled();
    await act(async () => {
      fireEvent.click(busy);
    });
    expect(downloadPosterPdf).toHaveBeenCalledTimes(1);
  });

  it('tells the user not to retry when the server cannot render PDFs at all', async () => {
    vi.mocked(downloadPosterPdf).mockRejectedValue({
      response: {
        status: 503,
        data: {
          detail: {
            error_code: 'poster_pdf_unavailable',
            retryable: false,
            message: 'PDF export is unavailable: the Chromium runtime is not installed',
          },
        },
      },
    });
    await openPoster();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    });

    const alert = await screen.findByText(/PDF 내보내기를 지원하지 않는 서버입니다/);
    expect(alert).toHaveTextContent('다시 시도해도 결과는 같으니');
    // Re-enabled, but nothing about the copy invites another click.
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
  });

  it('does not deliver an in-flight PDF to whoever logs in next', async () => {
    // The reset block on de-auth drops the poster, but the PDF request it
    // already started would otherwise land as a download on the next user's
    // device — the one thing the reset exists to prevent.
    let settle: (value: { blob: Blob; filename: string }) => void = () => {};
    const captured: (AbortSignal | undefined)[] = [];
    vi.mocked(downloadPosterPdf).mockImplementation((_html, signal) => {
      captured.push(signal);
      return new Promise((resolve) => { settle = resolve; });
    });
    const { rerender } = await openPoster();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    });
    expect(screen.getByRole('button', { name: 'Generating PDF...' })).toBeDisabled();

    await deauthenticate(rerender);
    expect(captured[0]?.aborted).toBe(true);

    // The request the browser had already sent still comes back.
    await act(async () => {
      settle({ blob: new Blob(['%PDF'], { type: 'application/pdf' }), filename: 'poster-userA.pdf' });
    });

    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('invites a retry when the failure is transient', async () => {
    vi.mocked(downloadPosterPdf).mockRejectedValue({
      response: {
        status: 500,
        data: { detail: { error_code: 'poster_pdf_render_failed', retryable: true, message: 'render crashed' } },
      },
    });
    await openPoster();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    });

    expect(await screen.findByText(/잠시 후 다시 시도해 주세요/)).toBeInTheDocument();
  });
});

// responseType 'blob' delivers the error envelope as a Blob too, which would
// otherwise reach classifyPosterError as an unreadable object.
describe('downloadPosterPdf transport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the filename out of Content-Disposition', async () => {
    const review = await vi.importActual<typeof import('../api/review')>('../api/review');
    vi.spyOn(api, 'post').mockResolvedValue({
      data: new Blob(['%PDF'], { type: 'application/pdf' }),
      headers: { 'content-disposition': 'attachment; filename="poster-abc123def456.pdf"' },
    });

    await expect(review.downloadPosterPdf('<html>poster</html>')).resolves.toMatchObject({
      filename: 'poster-abc123def456.pdf',
    });
  });

  it('falls back to poster.pdf when the header is missing', async () => {
    const review = await vi.importActual<typeof import('../api/review')>('../api/review');
    vi.spyOn(api, 'post').mockResolvedValue({
      data: new Blob(['%PDF'], { type: 'application/pdf' }),
      headers: {},
    });

    await expect(review.downloadPosterPdf('<html>poster</html>')).resolves.toMatchObject({
      filename: 'poster.pdf',
    });
  });

  it('parses a blob error body back into the envelope classifyPosterError expects', async () => {
    const review = await vi.importActual<typeof import('../api/review')>('../api/review');
    vi.spyOn(api, 'post').mockRejectedValue({
      message: 'Request failed with status code 503',
      response: {
        status: 503,
        data: new Blob([JSON.stringify({
          detail: {
            error_code: 'poster_pdf_unavailable',
            retryable: false,
            message: 'PDF export is unavailable',
          },
        })]),
      },
    });

    const err = await review.downloadPosterPdf('<html>poster</html>').catch((e) => e);

    expect(review.classifyPosterError(err)).toMatchObject({
      errorCode: 'poster_pdf_unavailable',
      retryable: false,
      error: 'PDF export is unavailable',
    });
  });
});
