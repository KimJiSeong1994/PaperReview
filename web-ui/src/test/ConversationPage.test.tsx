import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import { GraphResearchProvider } from '../components/GraphResearch';
import ConversationPage from '../components/conversation/ConversationPage';
import { fetchConversation, stopTurn, streamTurn, type TurnStreamHandlers } from '../api/conversations';
import { getDocumentPage } from '../api/documents';
import { getReviewReport, getReviewStatus } from '../api/client';
import type { Paper } from '../types';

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

vi.mock('../api/documents', () => ({ getDocumentPage: vi.fn(), fetchMyDocuments: vi.fn().mockResolvedValue([]) }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, setShowLoginModal: vi.fn(), logout: vi.fn() }),
}));
vi.mock('../api/conversations', () => ({
  fetchConversation: vi.fn(),
  streamTurn: vi.fn(),
  stopTurn: vi.fn(),
  createConversation: vi.fn(),
  renameConversation: vi.fn(async (_id: string, title: string) => ({ title })),
  fetchMyConversations: vi.fn().mockResolvedValue([
    { id: 'conv-1', title: '그래프 RAG', updated_at: new Date().toISOString(), turn_count: 1, last_intent: null },
  ]),
}));
// ReviewBlock polls through api/client, the 리뷰 tab reads api/review: one set of fakes for both.
const reviewApi = vi.hoisted(() => ({
  getReviewStatus: vi.fn(),
  getReviewReport: vi.fn(),
  getVerificationDetail: vi.fn().mockResolvedValue(null),
  generatePoster: vi.fn(),
  generatePosterDirect: vi.fn(),
  downloadPosterPdf: vi.fn(),
}));
vi.mock('../api/client', () => reviewApi);
vi.mock('../api/review', async () => {
  const actual = await vi.importActual<typeof import('../api/review')>('../api/review');
  return { ...reviewApi, classifyPosterResponse: actual.classifyPosterResponse, classifyPosterError: actual.classifyPosterError };
});
vi.mock('../components/mypage/PaperViewerPanel', () => ({
  default: ({ bookmarkDetail, highlights }: { bookmarkDetail: { papers: { title: string; pdf_url?: string }[] }; highlights?: unknown[] }) => (
    <div data-testid="pdf-viewer">
      {bookmarkDetail.papers[0].title}|{bookmarkDetail.papers[0].pdf_url}|{highlights ? highlights.length : 'none'}
    </div>
  ),
}));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn().mockResolvedValue({ sessions: [], total: 0 }) }));
vi.mock('../api/curriculum', () => ({ fetchCurricula: vi.fn().mockResolvedValue({ curricula: [] }) }));

const papers: Paper[] = [
  { doc_id: 'd1', result_key: 'k1', title: 'GraphRAG Survey', authors: [], year: 2025, source: 'arxiv' },
  { doc_id: 'd2', result_key: 'k2', title: 'HippoRAG', authors: [], year: 2024, source: 'openalex' },
];

// The artifact opens by itself only where it is a third column (≥1101px).
const setViewport = (wide: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: wide && query === '(min-width: 1101px)', media: query,
}));

let live: TurnStreamHandlers | null = null;

function renderPage(state: unknown = { run: true }) {
  function StateProbe() {
    return <div data-testid="navigation-state">{JSON.stringify(useLocation().state)}</div>;
  }
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/c/conv-1', state }]}>
      <Routes>
        <Route path="/c/:id" element={<><ConversationPage id="conv-1" /><StateProbe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ConversationPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    setViewport(true);
    storage.clear();
    sessionStorage.clear();
    live = null;
    vi.mocked(streamTurn).mockReset().mockImplementation(async (_id, _message, handlers) => { live = handlers; });
    vi.mocked(fetchConversation).mockReset().mockResolvedValue({
      id: 'conv-1',
      title: '그래프 RAG',
      created_at: '2026-10-31T00:00:00Z',
      updated_at: '2026-10-31T00:00:00Z',
      turns: [{
        id: 'u1', seq: 1, role: 'user', content: '그래프 RAG', blocks: [], intent: null, status: 'done',
        created_at: '2026-10-31T00:00:00Z',
      }],
    });
  });

  it('shows the inspected extent and opens the cited partial page only on request', async () => {
    const base = { intent: null, status: 'done' as const, created_at: '' };
    vi.mocked(getDocumentPage).mockResolvedValue({ page: 3, page_count: 9, text: '인용한 쪽의 원문' });
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '원고', created_at: '', updated_at: '',
      turns: [
        { ...base, id: 'u1', seq: 1, role: 'user', content: '결과는?', blocks: [] },
        { ...base, id: 'a1', seq: 2, role: 'assistant', content: '인용 [P3].',
          blocks: [{ type: 'document_ref', id: 'doc-1', title: '논문 원고', page_count: 9, read_pages: 2, partial_page: 3 }] },
      ],
    });
    renderPage(null);
    expect(await screen.findByText(/9쪽 중 3쪽 일부까지 검토/)).toBeVisible();
    expect(getDocumentPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'PDF 3쪽' }));
    expect(await screen.findByText('인용한 쪽의 원문')).toBeVisible();
    expect(getDocumentPage).toHaveBeenCalledWith('doc-1', 3, expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('button', { name: '인용 페이지 닫기' }));
    expect(screen.queryByText('인용한 쪽의 원문')).toBeNull();
  });

  it('restores rejected comparison ranks when the same PDF remains pinned', async () => {
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [{ id: 'a1', role: 'assistant', seq: 2, content: '자료 [1]', intent: 'search', status: 'done', created_at: '',
        blocks: [{ type: 'search_results', query: 'q', total: 2, query_hash: 'h', papers, degraded: [], partial: false }] }],
    });
    renderPage({ libraryDraft: '1번과 비교', researchRef: {
      kind: 'document', id: 'doc-1', title: 'PDF 연구', paper_indices: [1], search_seq: 2,
    } });
    const box = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    await screen.findByRole('button', { name: '1번 비교에서 제외' });
    fireEvent.keyDown(box, { key: 'Enter' });
    act(() => {
      live!.onSourceRejected?.();
      live!.onError('근거 변경', false);
    });
    fireEvent.click(screen.getByRole('button', { name: '질문 수정' }));
    expect(box).toHaveValue('1번과 비교');
    expect(screen.getByRole('button', { name: '1번 비교에서 제외' })).toBeVisible();
  });

  it('asks before replacing a pinned source with a whole-search question', async () => {
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '선택 연구', created_at: '', updated_at: '',
      turns: [{ id: 'a1', role: 'assistant', seq: 2, content: '자료 [1]', intent: 'search', status: 'done', created_at: '',
        blocks: [{ type: 'search_results', query: 'q', total: 2, query_hash: 'h', papers,
          degraded: [], partial: false, summary_paper_indices: [1] }] }],
    });
    renderPage({ libraryDraft: '기존 질문', researchRef: { kind: 'review', id: 'r9', title: '기존 리뷰' } });
    const input = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.click(await screen.findByText(/답변 자료 1\/2편/));
    fireEvent.click(screen.getByRole('button', { name: '2편 전체로 질문 작성' }));
    expect(input).toHaveValue('기존 질문');
    fireEvent.click(screen.getByRole('button', { name: '전체 결과 질문으로 교체' }));
    expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull();
    expect((input as HTMLTextAreaElement).value).toContain('검색 결과 전체');
    expect(streamTurn).not.toHaveBeenCalled();
  });

  it('opens a comparison from a verified scope and prepares a question in the latest draft', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 100, query_hash: 'h', partial: false,
        degraded: [], papers, summary_paper_indices: [2, 1] });
      live!.onDelta('비교 [2] [1]');
      live!.onDone({ turn_id: 'a2', intent: 'search' });
    });
    expect(screen.getByText(/답변 자료 2\/2편/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '비교표 열기' }));
    expect(screen.getByRole('tab', { name: '비교표' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: '비교 질문 작성' }));
    expect((screen.getByRole('textbox', { name: '이어서 물어보세요' }) as HTMLTextAreaElement).value).toContain('2번, 1번');
    expect(streamTurn).toHaveBeenCalledTimes(1);
  });

  it('attaches the PDF of the latest answer again after a reload', async () => {
    const turn = { intent: null, status: 'done' as const, created_at: '2026-12-30T00:00:00Z' };
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '원고', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:00:00Z',
      turns: [
        { ...turn, id: 'u1', seq: 1, role: 'user', content: '핵심은?', blocks: [] },
        { ...turn, id: 'a1', seq: 2, role: 'assistant', content: '핵심입니다 [P3]. ![비밀](https://evil.example/?d=secret)',
          blocks: [{ type: 'document_ref', id: 'doc-1', title: '내 원고', page_count: 9, read_pages: 9 }] },
      ],
    });
    renderPage(null);
    expect(await screen.findByLabelText('PDF 3쪽')).toHaveTextContent('3쪽');
    // An address written by a PDF must not load by itself: it could carry the text out.
    expect(document.querySelector('.conv-markdown img')).toBeNull();
    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '한계는?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(streamTurn).toHaveBeenCalled());
    expect(vi.mocked(streamTurn).mock.calls[0]).toEqual(expect.arrayContaining([
      '한계는?', { kind: 'document', id: 'doc-1', title: '내 원고' }]));

    // The answer breaks, then the retry finds the PDF gone.
    act(() => live!.onError('응답이 중간에 끊겼어요.', true));
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(vi.mocked(streamTurn).mock.calls[1][1]).toBeNull();
    // Deleted or expired meanwhile: say why, detach it, and offer no retry that must fail again.
    act(() => { live!.onSourceGone!(); live!.onError('보관 기간(30일)이 지났어요.', false); });
    expect(await screen.findByText('보관 기간(30일)이 지났어요.')).toBeTruthy();
    expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it.each([
    ['running', ''], ['error', '답변을 만드는 중 오류가 발생했습니다.'],
  ] as const)('keeps the PDF attached when the reload finds a %s answer without a source', async (status, content) => {
    const turn = { intent: null, created_at: '2026-12-30T00:00:00Z' };
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '원고', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:00:00Z',
      turns: [
        { ...turn, id: 'u1', seq: 1, role: 'user', content: '핵심은?', status: 'done',
          blocks: [{ type: 'research_ref', kind: 'document', id: 'doc-1' }] },
        { ...turn, id: 'a1', seq: 2, role: 'assistant', content, status, blocks: [] },
      ],
    });
    renderPage(null);
    const chip = await screen.findByRole('group', { name: '이번 질문의 근거' });
    expect(chip).toHaveTextContent('첨부한 PDF');
    // The search would use the title, which is not known yet.
    expect(within(chip).queryByRole('button', { name: '관련 논문 찾기' })).toBeNull();
    if (status !== 'error') return;

    // Once an answer names its source, the chip does too.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(live).toBeTruthy());
    act(() => live!.onBlock({ type: 'document_ref', id: 'doc-1', title: '내 원고', page_count: 9, read_pages: 9 }));
    expect(chip).toHaveTextContent('내 원고');
    expect(within(chip).getByRole('button', { name: '관련 논문 찾기' })).toBeTruthy();
  });

  it('detaches a deleted PDF when a plain retry after a reload finds it gone', async () => {
    const turn = { intent: null, created_at: '2026-12-30T00:00:00Z' };
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '원고', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:00:00Z',
      turns: [
        { ...turn, id: 'u1', seq: 1, role: 'user', content: '핵심은?', status: 'done',
          blocks: [{ type: 'research_ref', kind: 'document', id: 'doc-1' }] },
        { ...turn, id: 'a1', seq: 2, role: 'assistant', content: '', status: 'error', blocks: [] },
      ],
    });
    renderPage(null);
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(live).toBeTruthy());
    act(() => { live!.onSourceGone!(); live!.onError('보관 기간(30일)이 지났어요.', false); });
    expect(await screen.findByText('보관 기간(30일)이 지났어요.')).toBeTruthy();
    expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull();
  });

  it('does not attach a PDF again once the reader took it off during the answer', async () => {
    const turn = { intent: null, created_at: '2026-12-30T00:00:00Z' };
    vi.mocked(fetchConversation).mockResolvedValue({
      id: 'conv-1', title: '원고', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:00:00Z',
      turns: [{ ...turn, id: 'u1', seq: 1, role: 'user', content: '핵심은?', status: 'done',
        blocks: [{ type: 'research_ref', kind: 'document', id: 'doc-1' }] }],
    });
    renderPage();
    await waitFor(() => expect(live).toBeTruthy());
    fireEvent.click(await screen.findByRole('button', { name: '참조 자료 해제' }));
    act(() => live!.onBlock({ type: 'document_ref', id: 'doc-1', title: '내 원고', page_count: 9, read_pages: 9 }));
    expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull();
  });

  it('opens an R1 citation against the selected review rather than the first search hit', async () => {
    vi.mocked(getReviewReport).mockResolvedValue({
      session_id: 'r7', report_markdown: '# 근거 원문', num_papers: 1, created_at: '',
    });
    renderPage();
    await waitFor(() => expect(live).toBeTruthy());
    act(() => {
      live!.onBlock({ type: 'review_ref', session_id: 'r7', title: '선택한 리뷰' });
      live!.onDelta('첫 실험은 표본이 작습니다 [R1].');
      live!.onDone({ turn_id: 'a1', intent: 'answer_from_review' });
    });
    fireEvent.click(screen.getByRole('button', { name: '근거 리뷰 R1: 선택한 리뷰' }));
    await waitFor(() => expect(getReviewReport).toHaveBeenCalledWith('r7'));
  });

  it('keeps a name the user chose while the answer was still being written', async () => {
    renderPage();
    await waitFor(() => expect(live).toBeTruthy());
    fireEvent.click(await screen.findByRole('button', { name: '대화 이름 변경·삭제' }));
    fireEvent.change(screen.getByLabelText('대화 이름'), { target: { value: '내 이름' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('대화 이름을 바꿨습니다.')).toBeInTheDocument();
    act(() => { live!.onDone({ turn_id: 'a1', intent: 'chat', title: '라우터 제목' }); });
    expect(screen.queryByText('라우터 제목')).toBeNull();
    expect(screen.getAllByText('내 이름').length).toBeGreaterThan(0);
  });

  it('binds a library selection to the edited turn and preserves it on a rejected send', async () => {
    renderPage({ libraryDraft: '고른 자료', researchRef: { kind: 'bookmark', id: 'bk4', title: '같은 제목' } });
    const input = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('같은 제목');
    fireEvent.change(input, { target: { value: '수정한 질문' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const calls = vi.mocked(streamTurn).mock.calls;
    expect(calls[0][1]).toBe('수정한 질문');
    expect(calls[0][4]).toMatchObject({ kind: 'bookmark', id: 'bk4' });
    act(() => { live!.onError('잠시 후 다시 시도', false); });
    fireEvent.click(screen.getByRole('button', { name: /다시 시도/ }));
    expect(calls[1][4]).toMatchObject({ id: 'bk4' });
  });

  it('recovers a rejected source for editing and refreshes without resending it', async () => {
    renderPage({ libraryDraft: '비교할 근거', researchRef: { kind: 'review', id: 'r4', title: '기존 리뷰' } });
    const input = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => {
      live!.onSourceRejected?.();
      live!.onError('선택한 자료를 다시 확인해 주세요.', false);
    });
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.change(input, { target: { value: '새 질문' } });
    fireEvent.click(screen.getByRole('button', { name: '질문 수정' }));
    expect(input).toHaveValue('새 질문');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '질문 수정' }));
    expect(input).toHaveValue('비교할 근거');
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('기존 리뷰');
    await waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(2));
    expect(streamTurn).toHaveBeenCalledTimes(1);
  });

  it('keeps the chosen project while clearing the one-shot draft', async () => {
    renderPage({ projectId: 'p2', libraryDraft: '이 자료의 한계는?' });
    await waitFor(() => expect(screen.getByTestId('navigation-state')).toHaveTextContent('{"projectId":"p2"}'));
    expect(screen.getByRole('textbox', { name: '이어서 물어보세요' })).toHaveValue('이 자료의 한계는?');
  });

  it('detaches a suggested source before the user submits', async () => {
    renderPage({ libraryDraft: '자료 질문', researchRef: { kind: 'review', id: 'r4', title: '고른 리뷰' } });
    const input = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.click(screen.getByRole('button', { name: '참조 자료 해제' }));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(vi.mocked(streamTurn).mock.calls[0][4]).toBeUndefined();
  });

  it('opens a My Research follow-up as an editable one-shot draft without sending it', async () => {
    setViewport(false);
    renderPage({ libraryDraft: '이 리뷰에서 빠진 조건을 근거와 함께 정리해 줘.' });

    const box = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    expect(box).toHaveValue('이 리뷰에서 빠진 조건을 근거와 함께 정리해 줘.');
    expect(box).not.toBeDisabled();
    expect(streamTurn).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('navigation-state')).toHaveTextContent('null'));

    fireEvent.change(box, { target: { value: '사용자가 수정한 후속 질문' } });
    expect(box).toHaveValue('사용자가 수정한 후속 질문');
  });

  it('preserves an existing conversation draft instead of replacing it with a library suggestion', async () => {
    sessionStorage.setItem(`jh.composerDraft:reply:guest:${window.location.pathname}`, '이미 작성하던 질문');
    renderPage({ libraryDraft: '라이브러리가 제안한 질문' });

    expect(await screen.findByRole('textbox', { name: '이어서 물어보세요' })).toHaveValue('이미 작성하던 질문');
    expect(streamTurn).not.toHaveBeenCalled();
  });

  it('keeps a linked review sheet closed on mobile while its follow-up draft is editable', async () => {
    setViewport(false);
    renderPage({
      libraryDraft: '리뷰 결과를 바탕으로 다음 실험 조건을 정리해 줘.',
      openReview: 'rev-bm',
      openReviewTitle: 'GraphRAG 서베이',
    });

    expect(await screen.findByRole('textbox', { name: '이어서 물어보세요' }))
      .toHaveValue('리뷰 결과를 바탕으로 다음 실험 조건을 정리해 줘.');
    expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();
    expect(streamTurn).not.toHaveBeenCalled();
  });

  it('prioritizes a linked review over the graph restored with the conversation', async () => {
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        { id: 'u', seq: 1, role: 'user', content: '그래프 RAG', blocks: [], intent: null, status: 'done', created_at: '' },
        { id: 'a', seq: 2, role: 'assistant', content: '근거 [1]', intent: 'search', status: 'done', created_at: '',
          blocks: [
            { type: 'search_results', query: 'q', total: 2, query_hash: 'h', partial: false, degraded: [], papers },
            { type: 'graph', query_hash: 'h', graph: { nodes: [], edges: [] } },
          ] },
      ],
    });
    vi.mocked(getReviewReport).mockResolvedValue({
      session_id: 'rev-bm', report_markdown: '리뷰 결과', num_papers: 1, created_at: '',
    });
    reviewApi.getVerificationDetail.mockResolvedValue({ claims: [] });
    renderPage({ libraryDraft: '근거를 다시 확인해 줘', openReview: 'rev-bm', openReviewTitle: '리뷰' });
    await screen.findByRole('heading', { name: '그래프 RAG' });
    expect(screen.getByRole('tab', { name: '리뷰' })).toHaveAttribute('aria-selected', 'true');
    expect(streamTurn).not.toHaveBeenCalled();
  });

  it('checks one new public search once across streamed updates and never replays a saved turn', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { capabilities: ['graph_agentic', 'graph_followup'] } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {
      reason: 'weak', stop_reason: 'no_progress', needs_external: true, steps: [], additions: [], evidence: [],
    } });
    const block = {
      type: 'search_results' as const, query: 'graph models', total: 2, query_hash: 'graph-test', partial: false,
      degraded: [], allow_graph_followup: true, papers, year_start: 2020,
    };
    const view = (run: boolean) => render(<MemoryRouter initialEntries={[{ pathname: '/c/conv-1', state: { run } }]}>
      <GraphResearchProvider active><ConversationPage id="conv-1" /></GraphResearchProvider>
    </MemoryRouter>);
    try {
      const active = view(true);
      await waitFor(() => expect(live).toBeTruthy());
      act(() => live!.onBlock(block));
      expect(await screen.findByText('색인에서 추가 근거를 찾지 못했습니다.')).toBeVisible();
      act(() => {
        live!.onDelta('첫 논문 [1]');
        live!.onDone({ turn_id: 'a2', intent: 'search' });
      });
      expect(screen.getByText('색인에서 추가 근거를 찾지 못했습니다.')).toBeVisible();
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0][0]).toBe('/api/search/graph-followup');
      expect(post.mock.calls[0][1]).toMatchObject({ query: 'graph models', year_start: 2020 });
      expect(JSON.stringify(post.mock.calls[0][1])).not.toContain('그래프 RAG');
      active.unmount();
      vi.mocked(fetchConversation).mockResolvedValueOnce({
        id: 'conv-1', title: '저장된 대화', created_at: '', updated_at: '',
        turns: [{ id: 'a2', seq: 2, role: 'assistant', content: '자료', blocks: [block], intent: 'search',
          status: 'done', created_at: '' }],
      });
      view(false);
      await screen.findByRole('region', { name: '검색 결과 2편' });
      expect(screen.queryByText('초록과 인용 관계 확인 중')).toBeNull();
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      get.mockRestore();
      post.mockRestore();
    }
  });

  it('runs the pending turn, streams status, results, graph and answer into the thread and artifact', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: '그래프 RAG' })).toBeTruthy();
    expect(streamTurn).toHaveBeenCalledWith('conv-1', null, expect.any(Object), expect.any(AbortSignal));

    act(() => live!.onStatus({ status: '출처 6곳에서 검색하는 중…', stage: 'search' }));
    expect(screen.getByRole('status').textContent).toContain('출처 6곳에서 검색하는 중…');

    act(() => live!.onBlock({
      type: 'search_results', query: '그래프 RAG', total: 2, query_hash: 'h1', partial: false, degraded: [], papers,
    }));
    expect(screen.getByRole('region', { name: '검색 결과 2편' })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();

    act(() => live!.onBlock({ type: 'graph', query_hash: 'h1', graph: { nodes: [], edges: [] } }));
    expect(screen.getByRole('complementary', { name: '연구 자료' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: '논문 관계 그래프' })).toBeTruthy();

    act(() => {
      live!.onDelta('두 편을 찾았어요. 특히 ');
      live!.onDelta('HippoRAG [2] 가 눈에 띕니다.');
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });
    expect(screen.getByText('출처 2곳 · 2편 · 그래프')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '참고 논문 2: HippoRAG 2024, HippoRAG' }));
    expect(within(screen.getByRole('tabpanel', { name: /답변 근거/ })).getByRole('heading', { name: 'HippoRAG' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '연구 자료' }));
    expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();
  });

  it('opens the full list from the inline block and sends a follow-up into the same conversation', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 2, query_hash: 'h1', partial: false, degraded: [], papers });
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });

    fireEvent.click(screen.getByRole('button', { name: '전체 2편 보기 →' }));
    const artifact = screen.getByRole('complementary', { name: '연구 자료' });
    expect(within(artifact).getByRole('tab', { name: /전체 목록\s*2/ }).getAttribute('aria-selected')).toBe('true');

    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '둘의 차이는?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(streamTurn).toHaveBeenLastCalledWith('conv-1', '둘의 차이는?', expect.any(Object), expect.any(AbortSignal));
    expect(screen.getByText('둘의 차이는?')).toBeTruthy();
    expect((box as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByRole('button', { name: '중단' })).toBeTruthy();
  });

  it('runs a follow-up exactly once, with no bare re-run after it', async () => {
    render(
      <StrictMode>
        <MemoryRouter initialEntries={[{ pathname: '/c/conv-1', state: { run: true } }]}>
          <Routes>
            <Route path="/c/:id" element={<ConversationPage id="conv-1" />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onDelta('첫 답변');
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });

    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '1번과 2번의 결론 차이는?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await act(async () => {
      live!.onDelta('차이는 이렇습니다.');
      live!.onDone({ turn_id: 'a2', intent: 'answer' });
    });

    const calls = vi.mocked(streamTurn).mock.calls.map(([, message]) => message);
    expect(calls).toEqual([null, '1번과 2번의 결론 차이는?']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByText('집현전')).toHaveLength(2);
  });

  it('does not re-run a saved conversation and shows a retry on a failed turn', async () => {
    renderPage(null);
    await screen.findByRole('heading', { name: '그래프 RAG' });
    expect(streamTurn).not.toHaveBeenCalled();

    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '다시' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    act(() => live!.onError('검색에 실패했어요', true));
    expect(screen.getByRole('alert').textContent).toContain('검색에 실패했어요');

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(streamTurn).toHaveBeenLastCalledWith('conv-1', null, expect.any(Object), expect.any(AbortSignal));
    // The retried answer replaces the failed one; the question is not repeated.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByText('다시')).toHaveLength(1);
  });

  it('offers a retry on an errored turn restored from the server', async () => {
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        { id: 'u1', seq: 1, role: 'user', content: '그래프 RAG', blocks: [], intent: null, status: 'done', created_at: '' },
        { id: 'a1', seq: 2, role: 'assistant', content: '', blocks: [], intent: null, status: 'error', created_at: '' },
      ],
    });
    renderPage(null);
    expect((await screen.findByRole('alert')).textContent).toContain('답변을 만들지 못했어요.');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(streamTurn).toHaveBeenCalledWith('conv-1', null, expect.any(Object), expect.any(AbortSignal));
  });

  it('keeps the artifact usable when a finished search has no graph', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 2, query_hash: 'h1', partial: false, degraded: [], papers });
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });
    expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '연구 자료' }));
    expect(screen.getByText('이 검색은 관계 그래프를 만들지 못했어요.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '목록에서 보기 →' }));
    expect(screen.getByRole('tab', { name: /전체 목록\s*2/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('re-sends a follow-up the server never stored, without repeating it in the thread', async () => {
    renderPage(null);
    await screen.findByRole('heading', { name: '그래프 RAG' });
    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '결론 차이는?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    act(() => live!.onError('요청이 너무 잦아요. 잠시 후 다시 시도해 주세요.', false));

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(vi.mocked(streamTurn).mock.calls.map(([, message]) => message)).toEqual(['결론 차이는?', '결론 차이는?']);
    expect(screen.getAllByText('결론 차이는?')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('checks an interrupted stream once and recovers the saved answer without another POST', async () => {
    renderPage();
    await waitFor(() => expect(live).toBeTruthy());
    act(() => {
      live!.onAccepted!('a2', 2);
      live!.onDelta('부분 답변');
      live!.onInterrupted!();
      live!.onError('연결이 끊어졌어요.', true);
    });
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        { id: 'u1', seq: 1, role: 'user', content: '그래프 RAG', blocks: [], intent: null, status: 'done', created_at: '' },
        { id: 'a2', seq: 2, role: 'assistant', content: '이미 저장된 답변', blocks: [], intent: null, status: 'done', created_at: '' },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 상태 확인' }));
    expect(await screen.findByText('이미 저장된 답변')).toBeTruthy();
    expect(streamTurn).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a question when a different tab sent the same words about another source', async () => {
    renderPage({ libraryDraft: '요약해 줘', researchRef: { kind: 'bookmark', id: 'saved-a', title: '첫 자료' } });
    const input = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => {
      live!.onInterrupted?.();
      live!.onError('연결 종료', true);
    });
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [{ id: 'other', seq: 2, role: 'user', content: '요약해 줘', intent: null, status: 'done',
        blocks: [{ type: 'research_ref', kind: 'bookmark', id: 'saved-b' }], created_at: '' }],
    });
    fireEvent.click(screen.getByRole('button', { name: '답변 상태 확인' }));
    fireEvent.click(await screen.findByRole('button', { name: '질문 수정' }));
    expect(input).toHaveValue('요약해 줘');
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('첫 자료');
    expect(streamTurn).toHaveBeenCalledTimes(1);
  });

  it('restores an expired account’s question and selected source without posting it automatically', async () => {
    storage.set('username', 'alice');
    const ref = { kind: 'review', id: 'r4', title: '관련 리뷰' };
    renderPage({ libraryDraft: '자료 질문', researchRef: ref });
    const box = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.keyDown(box, { key: 'Enter' });
    storage.delete('username');
    act(() => {
      live!.onAuthExpired!();
      live!.onError('로그인 만료', false);
    });
    const key = `jh.composerDraft:reply:alice:${window.location.pathname}`;
    expect(sessionStorage.getItem(key)).toBe('자료 질문');
    expect(JSON.parse(sessionStorage.getItem(key + ':source')!)).toEqual(ref);
    expect(streamTurn).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(key.replace('alice', 'guest'))).toBeNull();
  });

  it('waits for a turn id before stopping and never claims success on a failed cancellation', async () => {
    renderPage();
    await waitFor(() => expect(live).toBeTruthy());
    vi.mocked(stopTurn).mockClear().mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: '중단' }));
    expect(stopTurn).not.toHaveBeenCalled();
    expect(screen.queryByText('중단됨')).toBeNull();
    act(() => live!.onAccepted!('a-2', 2));
    expect(await screen.findByRole('alert')).toHaveTextContent('중단 여부를 확인하지 못했어요');
    expect(screen.queryByText('중단됨')).toBeNull();
    expect(stopTurn).toHaveBeenCalledWith('conv-1', 'a-2');
  });

  it('keeps the composer usable after 중단', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    vi.mocked(stopTurn).mockResolvedValueOnce({ ok: true });
    act(() => {
      live!.onAccepted!('assistant-2', 2);
      live!.onDelta('부분 답변');
    });
    fireEvent.click(screen.getByRole('button', { name: '중단' }));
    expect(await screen.findByText('중단됨')).toBeTruthy();
    expect(stopTurn).toHaveBeenCalledWith('conv-1', 'assistant-2');
    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '다른 질문' } });
    expect(screen.getByRole('button', { name: '보내기' })).not.toBeDisabled();
  });

  it('renders restored cancelled and failed turns without a stale retry', async () => {
    const turn = (seq: number, role: 'user' | 'assistant', content: string, status: 'done' | 'error') => ({
      id: `t${seq}`, seq, role, content, blocks: [], intent: null, status, created_at: '',
    });
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        turn(1, 'user', '첫 질문', 'done'),
        turn(2, 'assistant', '중단됨', 'error'),
        turn(3, 'user', '둘째 질문', 'done'),
        turn(4, 'assistant', '', 'error'),
        turn(5, 'user', '셋째 질문', 'done'),
        turn(6, 'assistant', '답했어요.', 'done'),
      ],
    });
    renderPage(null);
    expect(await screen.findByText('중단됨')).toBeTruthy();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('답변을 만들지 못했어요.');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('offers a comparison draft for real links and updates its reading context with the next answer', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    const results = [...papers,
      { doc_id: 'k3', title: 'Latency and Cost of Retrieval', authors: [] },
      { doc_id: 'k4', title: 'Clinical cases', authors: [] },
    ];
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 4, query_hash: 'h', partial: false, degraded: [], papers: results });
      live!.onBlock({ type: 'graph', query_hash: 'h', graph: {
        nodes: results.map((p, i) => ({ id: 'k' + (i + 1), title: p.title, x: i, y: i })),
        edges: [
          { source: 'k1', target: 'k2', weight: .8 },
          { source: 'k1', target: 'k3', weight: .1 },
          { source: 'k1', target: 'k4', weight: .4 },
        ],
      } });
      live!.onDelta('시작 [1]');
    });
    expect(screen.queryByText('비교 질문 쓰기')).toBeNull();
    act(() => live!.onDone({ turn_id: 'a', intent: 'search' }));
    const first = screen.getByRole('button', { name: /^참고 논문 1:/ });
    fireEvent.click(first);
    const showGraph = () => fireEvent.click(screen.getByRole('tab', { name: '관계 그래프' }));
    showGraph();
    const guide = () => screen.getByRole('region', { name: '함께 읽을 논문' });
    const options = () => [...guide().querySelectorAll('.reading-branch')].map(el => el.getAttribute('data-rank'));
    expect(options()).toEqual(['2', '4']);
    const draft = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(draft, { target: { value: '비용이 궁금해' } });
    fireEvent.keyDown(draft, { key: 'Enter' });
    act(() => {
      live!.onDelta('3번과 4번 [3][4]');
      live!.onDone({ turn_id: 'b', intent: 'answer' });
    });
    expect(options()).toEqual(['3', '4']);
    expect(guide()).toHaveTextContent('어디에서 비용이 들까?');
    fireEvent.change(draft, { target: { value: '기존 초안' } });
    fireEvent.click(within(guide()).getAllByText('비교 질문 쓰기')[0]);
    expect(draft).toHaveValue('기존 초안 1번과 3번 논문을 비교해줘. 어디에서 비용이 들까?');
    expect(streamTurn).toHaveBeenCalledTimes(2);
    fireEvent.click(first);
    showGraph();
    expect(options()).toEqual(['2', '4']);
  });


  it('keys results by turn, so the same query asked again cites and opens the newer results', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 1, query_hash: 'same', partial: false, degraded: [], papers: [papers[0]] });
      live!.onBlock({ type: 'graph', query_hash: 'same', graph: { nodes: [], edges: [] } });
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });
    fireEvent.click(screen.getByRole('button', { name: '연구 자료' }));
    expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();

    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '같은 검색 다시' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 1, query_hash: 'same', partial: false, degraded: [], papers: [papers[1]] });
      live!.onBlock({ type: 'graph', query_hash: 'same', graph: { nodes: [], edges: [] } });
      live!.onDelta('다시 찾은 결과 [1]');
      live!.onDone({ turn_id: 'a2', intent: 'search' });
    });
    expect(screen.getByRole('complementary', { name: '연구 자료' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '참고 논문 1: HippoRAG 2024, HippoRAG' }));
    expect(within(await screen.findByRole('tabpanel', { name: /답변 근거/ })).getByRole('heading', { name: 'HippoRAG' })).toBeVisible();
  });

  it('keeps numbers tied to the latest search while inspecting a citation from an older one', async () => {
    renderPage();
    const box = await screen.findByRole('textbox', { name: '이어서 물어보세요' });
    await screen.findByRole('heading', { name: '그래프 RAG' });
    expect(screen.queryByText('논문 번호 기준')).toBeNull();
    const finish = (id: string, query: string, paper: Paper) => act(() => {
      live!.onBlock({ type: 'search_results', query, total: 1, query_hash: 'same', partial: false, degraded: [], papers: [paper] });
      live!.onBlock({ type: 'graph', query_hash: 'same', graph: {
        nodes: [{ id: paper.result_key!, title: paper.title, x: 0, y: 0 }], edges: [],
      } });
      live!.onDelta('결과 [1]');
      live!.onDone({ turn_id: id, intent: 'search' });
    });
    finish('first', '첫 검색', papers[0]);
    const firstMarker = screen.getByRole('button', { name: /^참고 논문 1: GraphRAG/ });
    fireEvent.click(firstMarker);
    fireEvent.change(box, { target: { value: '다시 찾아줘' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    finish('second', '다음 검색', papers[1]);
    fireEvent.click(firstMarker);
    const context = screen.getByRole('button', { name: /논문 번호 기준.*다음 검색.*1편/ });
    expect(screen.getByText('이전 검색 결과')).toBeVisible();
    expect(screen.getByRole('tabpanel', { name: /답변 근거/ })).toHaveTextContent('GraphRAG Survey');
    expect(screen.queryByRole('button', { name: '질문에 1번 넣기' })).toBeNull();
    fireEvent.click(context);
    const list = screen.getByRole('list', { name: '검색된 논문' });
    expect(list).toHaveTextContent('HippoRAG');
    expect(list).not.toHaveTextContent('GraphRAG Survey');
    expect(screen.queryByText('이전 검색 결과')).toBeNull();
  });

  it('lets readers add a rank beyond the preview without sending or clearing the draft', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    const results = Array.from({ length: 12 }, (_, i) => ({
      doc_id: String(i), title: `Study ${i + 1}`, authors: ['Ji Kim'], year: 2025, source: 'arxiv',
    }));
    act(() => {
      live!.onBlock({ type: 'search_results', query: '비교', year_start: 2023, year_end: 2025, total: 12, query_hash: 'h', partial: true,
        degraded: ['source_incomplete'], papers: results });
      live!.onDelta('두 연구를 비교합니다 [1][12].');
      live!.onDone({ turn_id: 'a', intent: 'search' });
    });
    expect(screen.getByText('일부 출처 미응답')).toBeVisible();
    expect(screen.getByRole('button', { name: /논문 번호 기준.*2023–2025년 · 비교.*12편/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /상위 5편/ }));
    expect(screen.getByRole('button', { name: /1번 Study 1 Ji Kim/ })).toBeVisible();
    const draft = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(draft, { target: { value: '1번과' } });
    fireEvent.click(screen.getByRole('button', { name: /^참고 논문 12:/ }));
    const detail = screen.getByRole('tabpanel', { name: /답변 근거/ });
    expect(within(detail).getByRole('heading', { name: 'Study 12' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '질문에 12번 넣기' }));
    expect(draft).toHaveValue('1번과 12번 ');
    expect(draft).toHaveAccessibleDescription(/1번 Study 1.*12번 Study 12/);
    fireEvent.change(draft, { target: { value: '2024년 13번 논문' } });
    expect(draft).toHaveAccessibleDescription(/13번 최근 검색에 없는 번호/);
    fireEvent.change(draft, { target: { value: '2024년 논문만 보여줘' } });
    expect(draft).not.toHaveAttribute('aria-describedby');
    expect(streamTurn).toHaveBeenCalledTimes(1);
  });

  it('returns from PDF to the source paper and supports keyboard tab changes', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: '검색', total: 2, query_hash: 'x', partial: false, degraded: [], papers });
      live!.onDelta('답변 [2]');
      live!.onDone({ turn_id: 'a', intent: 'search' });
    });
    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: 'PDF 열어줘' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    act(() => {
      live!.onBlock({ type: 'paper_pdf', paper_title: 'HippoRAG', authors: [], paper_key: 'k2', paper_index: 2,
        pdf_url: null, proxy_url: null, viewer_url: '/paper-viewer' });
      live!.onDone({ turn_id: 'b', intent: 'pdf' });
    });
    expect(screen.getByRole('tab', { name: 'PDF', selected: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^참고 논문 2:/ }));
    const evidence = screen.getByRole('tab', { name: /답변 근거/, selected: true });
    expect(screen.getByRole('tabpanel', { name: /답변 근거/ })).toHaveTextContent('HippoRAG');
    fireEvent.keyDown(evidence, { key: 'ArrowRight' });
    const list = screen.getByRole('tab', { name: /전체 목록/, selected: true });
    expect(list).toHaveFocus();
    fireEvent.keyDown(list, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'PDF', selected: true })).toHaveFocus();
  });

  it('keeps live status under the lead, then puts the final answer before the result list', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onDelta('GraphRAG 논문을 찾아볼게요.');
      live!.onStatus({ status: '출처 6곳에서 검색하는 중…', stage: 'search' });
      live!.onBlock({ type: 'search_results', query: 'q', total: 2, query_hash: 'h1', partial: false, degraded: [], papers });
    });
    const lead = screen.getByText('GraphRAG 논문을 찾아볼게요.');
    const status = screen.getByRole('status');
    const results = screen.getByRole('region', { name: '검색 결과 2편' });
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(lead, status)).toBe(true);
    expect(follows(status, results)).toBe(true);

    act(() => {
      live!.onDelta('\n\n두 편이 핵심이에요.');
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });
    expect(follows(screen.getByText('두 편이 핵심이에요.'), results)).toBe(true);
    expect(follows(screen.getByText('GraphRAG 논문을 찾아볼게요.'), results)).toBe(true);
  });

  it('splits a saved search turn at its first paragraph', async () => {
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        { id: 'u1', seq: 1, role: 'user', content: '그래프 RAG', blocks: [], intent: null, status: 'done', created_at: '' },
        {
          id: 'a1', seq: 2, role: 'assistant', content: '찾아볼게요.\n\n요약입니다.', intent: 'search', status: 'done', created_at: '',
          blocks: [{ type: 'search_results', query: 'q', total: 2, query_hash: 'h1', partial: false, degraded: [], papers }],
        },
      ],
    });
    renderPage(null);
    const results = await screen.findByRole('region', { name: '검색 결과 2편' });
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByText('찾아볼게요.'), results)).toBe(true);
    expect(follows(screen.getByText('요약입니다.'), results)).toBe(true);
  });

  it('streams a chat turn with no status line, and applies the new title in place', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    // Waiting indicator from send until the first event.
    expect(screen.getByRole('status').textContent).toContain('생각하는 중…');
    act(() => live!.onDelta('안녕하세요! 어떤 주제가 궁금하세요?'));
    expect(screen.queryByRole('status')).toBeNull();

    act(() => live!.onDone({ turn_id: 'a1', intent: 'chat', title: '인사와 주제 고르기' }));
    expect(screen.getByRole('heading', { name: '인사와 주제 고르기' })).toBeTruthy();
    expect(screen.queryByText(/출처 \d+곳/)).toBeNull();
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    expect(await within(nav).findByRole('link', { name: /인사와 주제 고르기/ })).toBeTruthy();
    // A later turn sends title null: the title stays.
    const box = screen.getByRole('textbox', { name: '이어서 물어보세요' });
    fireEvent.change(box, { target: { value: '고마워요' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    act(() => {
      live!.onDelta('천만에요.');
      live!.onDone({ turn_id: 'a2', intent: 'chat', latency_ms: 5, title: null });
    });
    expect(screen.getByRole('heading', { name: '인사와 주제 고르기' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '이어서 물어보세요' }).getAttribute('placeholder'))
      .toBe('이어서 물어보세요');
  });

  it('ignores a block type it does not know', async () => {
    vi.mocked(fetchConversation).mockResolvedValueOnce({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        { id: 'u1', seq: 1, role: 'user', content: '질문', blocks: [], intent: null, status: 'done', created_at: '' },
        {
          id: 'a1', seq: 2, role: 'assistant', content: '답했어요.', intent: 'answer', status: 'done', created_at: '',
          blocks: [{ type: 'future_widget', payload: 1 } as unknown as never],
        },
      ],
    });
    renderPage(null);
    expect(await screen.findByText('답했어요.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('deep review turns', () => {
    const reviewConversation = () => ({
      id: 'conv-1', title: '그래프 RAG', created_at: '', updated_at: '',
      turns: [
        { id: 'u1', seq: 1, role: 'user' as const, content: '2번 리뷰해줘', blocks: [], intent: null, status: 'done' as const, created_at: '' },
        {
          id: 'a1', seq: 2, role: 'assistant' as const, content: 'HippoRAG 심층 리뷰를 시작했어요.\n\n끝나면 알려드릴게요.',
          intent: 'review', status: 'done' as const, created_at: '',
          blocks: [{ type: 'review_started' as const, session_id: 'rev-1', paper_index: 2, paper_title: 'HippoRAG', paper_key: 'k2' }],
        },
      ],
    });
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    beforeEach(() => {
      vi.useFakeTimers();
      vi.mocked(getReviewStatus).mockReset();
      vi.mocked(getReviewReport).mockReset();
      reviewApi.getVerificationDetail.mockReset().mockResolvedValue({ session_id: 'rev-1', claims: [], cross_references: [], consensus: [] });
      vi.mocked(fetchConversation).mockResolvedValueOnce(reviewConversation());
    });
    afterEach(() => vi.useRealTimers());

    it('resumes polling a running review when the conversation is reloaded', async () => {
      vi.mocked(getReviewStatus).mockResolvedValue({ session_id: 'rev-1', status: 'processing', progress: '검증 2/3', report_available: false });
      renderPage(null);
      await tick(0); // resolve the conversation fetch
      expect(screen.getByText('심층 리뷰 시작')).toBeTruthy();
      await tick(2000);
      await tick(2000);
      expect(getReviewStatus).toHaveBeenCalledTimes(2);
      expect(getReviewStatus).toHaveBeenCalledWith('rev-1');
      expect(screen.getByRole('region', { name: '심층 리뷰: HippoRAG' }).textContent).toContain('검증 2/3');
      expect(screen.queryByText(/출처 \d+곳/)).toBeNull();
    });

    it('opens the report in the 리뷰 tab', async () => {
      reviewApi.getVerificationDetail.mockResolvedValue({
        session_id: 'rev-1', cross_references: [], consensus: [],
        claims: Array.from({ length: 10 }, (_, i) => ({
          id: String(i), text: '원문 근거 ' + i, source_paper_id: 'p1',
          claim_type: i < 8 ? 'factual' : 'interpretive',
          verification_status: i < 6 ? 'verified' : i === 6 ? 'partially_verified' : 'unverified',
          verification_method: 'verbatim', evidence: '원문 근거 ' + i,
          evidence_source: { paper_id: 'p1', scope: 'full_text' },
        })),
      });
      vi.mocked(getReviewStatus).mockResolvedValue({ session_id: 'rev-1', status: 'completed', report_available: true });
      vi.mocked(getReviewReport).mockResolvedValue({
        session_id: 'rev-1', report_markdown: '## 핵심 기여\n\n그래프 기반 기억.', num_papers: 1, created_at: '',
        verification_stats: {
          total_claims: 10, verifiable_claims: 8, verified: 6, partially_verified: 1, unverified: 1, contradicted: 0, verification_rate: 0.7,
        } as never,
      });
      renderPage(null);
      await tick(0); // resolve the conversation fetch
      await tick(2000);
      fireEvent.click(screen.getByRole('button', { name: '리포트 보기 →' }));

      const artifact = screen.getByRole('complementary', { name: '연구 자료' });
      expect(within(artifact).getByRole('tab', { name: '리뷰' }).getAttribute('aria-selected')).toBe('true');
      await tick(0); // the 리뷰 tab loads the session's report on open
      expect(within(artifact).getByRole('heading', { name: '핵심 기여' })).toBeTruthy();
      expect(within(artifact).getByText(/완전 확인 75%/)).toBeTruthy();
    });
  });

  describe('PDF tool blocks', () => {
    const paper = {
      paper_index: 2, paper_title: 'HippoRAG', paper_key: 'k2', pdf_url: 'https://arxiv.org/pdf/2405.14831',
      proxy_url: '/api/pdf/proxy?url=x', viewer_url: '/paper-viewer?title=HippoRAG', authors: ['B. Gutiérrez'], year: 2024,
    };

    it('opens the artifact on the PDF tab when a paper_pdf block arrives, and PdfBlock returns to it', async () => {
      renderPage();
      await screen.findByRole('heading', { name: '그래프 RAG' });
      act(() => {
        live!.onDelta('HippoRAG PDF를 열었어요.');
        live!.onBlock({ type: 'paper_pdf', ...paper });
        live!.onDone({ turn_id: 'a1', intent: 'pdf' });
      });
      const artifact = screen.getByRole('complementary', { name: '연구 자료' });
      expect(within(artifact).getByRole('tab', { name: 'PDF' }).getAttribute('aria-selected')).toBe('true');
      expect((await within(artifact).findByTestId('pdf-viewer')).textContent).toBe('HippoRAG|https://arxiv.org/pdf/2405.14831|none');
      expect(within(artifact).getByRole('link', { name: /새 창에서 열기/ }).getAttribute('href')).toBe('/paper-viewer?title=HippoRAG');
      expect(screen.getByText('PDF 열기', { selector: '.conv-status' })).toBeVisible();

      fireEvent.click(within(artifact).getByRole('tab', { name: '관계 그래프' }));
      fireEvent.click(screen.getByRole('button', { name: 'PDF 열기 →' }));
      expect(within(artifact).getByRole('tab', { name: 'PDF' }).getAttribute('aria-selected')).toBe('true');
    });

    it('lists highlights with Korean category chips; a click opens the PDF tab with them overlaid', async () => {
      renderPage();
      await screen.findByRole('heading', { name: '그래프 RAG' });
      act(() => {
        live!.onBlock({
          type: 'pdf_highlights', ...paper,
          highlights: [
            { id: 'h1', text: 'graph memory improves recall', color: '', memo: '', created_at: '', category: 'finding' },
            { id: 'h2', text: 'only English corpora', color: '', memo: '', created_at: '', category: 'limitation' },
            { id: 'h3', text: 'an odd one', color: '', memo: '', created_at: '', category: 'mystery' },
          ],
        });
        live!.onDone({ turn_id: 'a1', intent: 'pdf' });
      });
      const block = screen.getByRole('region', { name: '하이라이트: HippoRAG' });
      expect(within(block).getByText('핵심 발견')).toBeTruthy();
      expect(within(block).getByText('한계')).toBeTruthy();
      expect(within(block).getByText('하이라이트')).toBeTruthy();
      expect(screen.getByText('하이라이트 3개', { selector: 'p' })).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: '연구 자료' }));
      expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();
      fireEvent.click(within(block).getByRole('button', { name: /only English corpora/ }));
      const artifact = screen.getByRole('complementary', { name: '연구 자료' });
      expect(within(artifact).getByRole('tab', { name: 'PDF' }).getAttribute('aria-selected')).toBe('true');
      expect((await within(artifact).findByTestId('pdf-viewer')).textContent).toBe('HippoRAG|https://arxiv.org/pdf/2405.14831|3');
    });
  });

  describe('bookmark-grounded answers', () => {
    it('shows the 근거 북마크 strip above the answer, links [B1] to its chip, and summarises the turn', async () => {
      renderPage();
      await screen.findByRole('heading', { name: '그래프 RAG' });
      act(() => {
        live!.onBlock({
          type: 'bookmark_refs',
          bookmarks: [
            { id: 'bm_1', title: 'GraphRAG 서베이', query: 'graphrag', num_papers: 5, has_report: true, url: '/mypage?bookmark=bm_1' },
            { id: 'bm_2', title: '장기 기억', query: 'memory', num_papers: 3, has_report: false, url: '/mypage?bookmark=bm_2' },
          ],
        });
        live!.onDelta('두 북마크 모두 그래프 기반 검색을 다뤄요 [B1].');
        live!.onDone({ turn_id: 'a1', intent: 'answer_from_bookmarks' });
      });
      const strip = screen.getByRole('navigation', { name: '근거 북마크' });
      const first = within(strip).getByRole('link', { name: /GraphRAG 서베이/ });
      expect(first.getAttribute('href')).toBe('/mypage?bookmark=bm_1');
      expect(first.textContent).toContain('5편 · 리포트');
      expect(within(strip).getByRole('link', { name: /장기 기억/ }).textContent).not.toContain('리포트');
      const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows(strip, screen.getByText(/두 북마크 모두/))).toBe(true);
      expect(screen.getByText('북마크 2개 근거')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: '근거 북마크 B1: GraphRAG 서베이' }));
      expect(document.activeElement).toBe(first);
      expect(screen.queryByRole('complementary', { name: '연구 자료' })).toBeNull();
    });

    it('tags a paper block that came from a bookmark', async () => {
      renderPage();
      await screen.findByRole('heading', { name: '그래프 RAG' });
      act(() => {
        live!.onBlock({
          type: 'paper_pdf', paper_index: 1, paper_title: 'HippoRAG', paper_key: 'k', pdf_url: null, proxy_url: null,
          viewer_url: '/paper-viewer?title=HippoRAG', authors: [], year: 2024, source: 'bookmark', bookmark_id: 'bm_1',
        });
        live!.onDone({ turn_id: 'a1', intent: 'pdf' });
      });
      expect(within(screen.getByRole('region', { name: 'PDF: HippoRAG' })).getByText('북마크')).toBeTruthy();
    });
  });

  it('opens a bookmark\'s review in the 리뷰 tab from 리뷰 보기 on its chip', async () => {
    reviewApi.getReviewReport.mockReset().mockResolvedValue({
      session_id: 'rev-bm', report_markdown: '## 북마크 리뷰 본문', num_papers: 3, created_at: '',
    });
    reviewApi.getVerificationDetail.mockReset().mockResolvedValue({ session_id: 'rev-bm', claims: [], cross_references: [], consensus: [] });
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({
        type: 'bookmark_refs',
        bookmarks: [
          { id: 'bm_1', title: 'GraphRAG 서베이', query: 'q', num_papers: 3, has_report: true, url: '/mypage?bookmark=bm_1', session_id: 'rev-bm' },
          { id: 'bm_2', title: '리뷰 없는 북마크', query: 'q', num_papers: 1, has_report: false, url: '/mypage?bookmark=bm_2', session_id: null },
        ],
      });
      live!.onDelta('답변 [B1]');
      live!.onDone({ turn_id: 'a1', intent: 'answer_from_bookmarks' });
    });
    expect(screen.getAllByRole('button', { name: /리뷰 보기/ })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'GraphRAG 서베이 리뷰 보기' }));
    const artifact = screen.getByRole('complementary', { name: '연구 자료' });
    expect(within(artifact).getByRole('tab', { name: '리뷰' }).getAttribute('aria-selected')).toBe('true');
    expect(await within(artifact).findByRole('heading', { name: '북마크 리뷰 본문' })).toBeTruthy();
    expect(reviewApi.getReviewReport).toHaveBeenCalledWith('rev-bm');
  });

  it('opens the 리뷰 tab at once when MyPage hands over a review session', async () => {
    reviewApi.getReviewReport.mockReset().mockResolvedValue({
      session_id: 'rev-bm', report_markdown: '## 넘겨받은 리뷰', num_papers: 2, created_at: '',
    });
    reviewApi.getVerificationDetail.mockReset().mockResolvedValue({ session_id: 'rev-bm', claims: [], cross_references: [], consensus: [] });
    renderPage({ run: true, openReview: 'rev-bm', openReviewTitle: 'GraphRAG 서베이' });
    const artifact = await screen.findByRole('complementary', { name: '연구 자료' });
    expect(within(artifact).getByRole('tab', { name: '리뷰' }).getAttribute('aria-selected')).toBe('true');
    expect(within(artifact).getByText('GraphRAG 서베이')).toBeTruthy();
    expect(await within(artifact).findByRole('heading', { name: '넘겨받은 리뷰' })).toBeTruthy();
    expect(streamTurn).toHaveBeenCalledWith('conv-1', null, expect.any(Object), expect.any(AbortSignal));
  });

  it('reads a vanished handed-over session as 확인 불가', async () => {
    reviewApi.getReviewReport.mockReset().mockRejectedValue({ response: { status: 404 } });
    renderPage({ run: true, openReview: 'rev-gone', openReviewTitle: '오래된 북마크' });
    const artifact = await screen.findByRole('complementary', { name: '연구 자료' });
    expect((await within(artifact).findByText(/리뷰 세션을 더 이상 찾을 수 없어요/))).toBeTruthy();
  });

  describe('citations', () => {
    const eight: Paper[] = Array.from({ length: 8 }, (_, i) => ({
      doc_id: `d${i + 1}`, result_key: `k${i + 1}`, title: `Paper number ${i + 1} on graph memory`,
      authors: i === 2 ? ['Jiseong Han', 'Minji Lee', 'Sora Park', 'Doyun Kim'] : i === 6 ? ['이민지'] : [`Author${i + 1} Surname${i + 1}`],
      year: 2020 + i, source: 'arxiv', pdf_url: i === 2 ? 'https://arxiv.org/pdf/3' : undefined, url: i === 6 ? 'https://example.org/7' : undefined,
    }));

    const answer = async (text: string) => {
      renderPage();
      await screen.findByRole('heading', { name: '그래프 RAG' });
      act(() => {
        live!.onBlock({ type: 'search_results', query: 'q', total: 8, query_hash: 'h8', partial: false, degraded: [], papers: eight });
        live!.onDelta(text);
        live!.onDone({ turn_id: 'a1', intent: 'search' });
      });
    };

    it('marks citations with superscript numbers, resolves past the top 5, and lists cited papers by number', async () => {
      await answer('기억 그래프가 핵심이에요 [7]. 비교하면 [3][7][8] 순으로 정리됩니다.');

      // [7] lies beyond the inline top 5 and still resolves.
      const seven = screen.getAllByRole('button', { name: '참고 논문 7: 이민지 2026, Paper number 7 on graph memory' });
      expect(seven).toHaveLength(2);
      expect(seven[0].textContent).toBe('7');
      expect(seven[0].hasAttribute('title')).toBe(false);
      const group = screen.getByRole('button', { name: /^참고 논문 3: Han 2022/ }).closest('.conv-cite-group')!;
      expect(group.tagName).toBe('SUP');
      expect(group.textContent).toBe('3,7,8');

      const refs = screen.getByRole('region', { name: '참고 논문' });
      expect(within(refs).getByRole('heading').textContent).toContain('참고 논문');
      expect(within(refs).getByRole('heading').textContent).toContain('3');
      const items = within(refs).getAllByRole('listitem');
      expect(items.map(item => item.querySelector('.conv-ref-n')!.textContent)).toEqual(['3번', '7번', '8번']);
      expect(items[0].textContent).toContain('Paper number 3 on graph memory');
      expect(items[0].querySelector('.conv-ref-meta')!.textContent).toContain('Jiseong Han, Minji Lee, Sora Park et al. · 2022 · arxiv');
      expect(refs.querySelector('.conv-ref-label')).toBeNull();
      expect(within(items[0]).getByRole('link').getAttribute('href')).toBe('https://arxiv.org/pdf/3');
      expect(within(items[1]).getByRole('link').getAttribute('href')).toBe('https://example.org/7');
      expect(within(items[2]).queryByRole('link')).toBeNull();
      expect(within(refs).queryByText(/Paper number 1 on/)).toBeNull();

      fireEvent.click(within(items[2]).getByRole('button', { name: 'Paper number 8 on graph memory' }));
      // No graph block in this turn: the artifact opens with the selected paper's detail.
      const artifact = screen.getByRole('complementary', { name: '연구 자료' });
      expect(within(artifact).getAllByText('Paper number 8 on graph memory').length).toBeGreaterThan(0);
    });

    it('shows no 참고 논문 list when the answer cites nothing', async () => {
      await answer('8편을 찾았어요.');
      expect(screen.queryByRole('region', { name: '참고 논문' })).toBeNull();
    });

    it('opens the popover on focus, describes the marker with it, and closes on Escape', async () => {
      await answer('핵심은 [3] 입니다.');
      const marker = screen.getByRole('button', { name: /^참고 논문 3:/ });
      act(() => { marker.focus(); });
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip.textContent).toContain('Paper number 3 on graph memory');
      expect(tooltip.textContent).toContain('Jiseong Han, Minji Lee et al. · 2022 · arxiv');
      expect(tooltip.textContent).toContain('연구 자료에서 논문 보기');
      expect(marker.getAttribute('aria-describedby')).toBe('conv-cite-peek');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('tooltip')).toBeNull();
      expect(document.activeElement).toBe(marker);
    });

    it('opens the popover 120ms after a mouse enters, closes it on leave, and never for touch', async () => {
      await answer('핵심은 [3] 입니다.');
      vi.useFakeTimers();
      try {
        const marker = screen.getByRole('button', { name: /^참고 논문 3:/ });
        fireEvent.pointerEnter(marker, { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(100); });
        expect(screen.queryByRole('tooltip')).toBeNull();
        act(() => { vi.advanceTimersByTime(20); });
        expect(screen.getByRole('tooltip')).toBeTruthy();
        fireEvent.pointerLeave(marker, { pointerType: 'mouse' });
        expect(screen.queryByRole('tooltip')).toBeNull();

        fireEvent.pointerEnter(marker, { pointerType: 'touch' });
        act(() => { vi.advanceTimersByTime(500); });
        expect(screen.queryByRole('tooltip')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('renders a number with no result as plain text, without a list row', async () => {
      await answer('없는 번호 [9] 와 있는 번호 [2].');
      const group = screen.getAllByText('9').find(node => node.classList.contains('conv-cite'))!;
      expect(group.tagName).toBe('SPAN');
      expect(group.classList.contains('is-missing')).toBe(true);
      expect(screen.queryByRole('button', { name: /^참고 논문 9/ })).toBeNull();
      const rows = within(screen.getByRole('region', { name: '참고 논문' })).getAllByRole('listitem');
      expect(rows.map(row => row.querySelector('.conv-ref-n')!.textContent)).toEqual(['2번']);
    });

    it('marks bookmark citations as B1 and focuses the strip chip', async () => {
      renderPage();
      await screen.findByRole('heading', { name: '그래프 RAG' });
      act(() => {
        live!.onBlock({
          type: 'bookmark_refs',
          bookmarks: [{ id: 'bm_1', title: '그래프 기반 장기 기억 연구 모음과 정리 노트', query: 'q', num_papers: 2, has_report: true, url: '/mypage?bookmark=bm_1' }],
        });
        live!.onDelta('북마크를 보면 [B1] 이렇습니다.');
        live!.onDone({ turn_id: 'a1', intent: 'answer_from_bookmarks' });
      });
      const marker = screen.getByRole('button', { name: '근거 북마크 B1: 그래프 기반 장기 기억 연구 모음과 정리 노트' });
      expect(marker.textContent).toBe('B1');
      act(() => { marker.focus(); });
      expect(screen.getByRole('tooltip').textContent).toContain('북마크 · 2편 · 리포트');
      fireEvent.click(marker);
      expect(document.activeElement?.id).toMatch(/^bookmark-ref-\d+-1$/);
    });
  });

  it('gives the assistant the hero face as its avatar, with its role, from the first waiting moment', async () => {
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    // Waiting: no event has arrived yet, and the mascot is already there.
    expect(screen.getByRole('status').textContent).toContain('생각하는 중…');
    const turn = screen.getByRole('status').closest('.conv-turn')!;
    const picture = turn.querySelector('picture.mascot-face')!;
    expect(picture.querySelector('source')!.getAttribute('type')).toBe('image/webp');
    expect(picture.querySelector('source')!.getAttribute('srcset')).toBe('/jiphyeonjeon-face.webp 1x, /jiphyeonjeon-face@2x.webp 2x');
    const img = picture.querySelector('img')!;
    expect(img.getAttribute('srcset')).toContain('/jiphyeonjeon-face@2x.png 2x');
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('width')).toBe('32');
    // Answers keep Korean words whole across lines.
    expect(getComputedStyle(turn.closest('.conv-thread')!).wordBreak).toBe('keep-all');
    expect(within(turn as HTMLElement).getByText('집현전')).toBeTruthy();
    expect(within(turn as HTMLElement).getByText('논문 연구 도우미')).toBeTruthy();
    expect(turn.querySelector('img[src="/Jiphyeonjeon_llama.webp"]')).toBeNull();
  });

  it('uses the same sidebar layout: history scrolls, the account footer stays outside it', async () => {
    renderPage(null);
    await screen.findByRole('heading', { name: '그래프 RAG' });
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    const scroll = nav.querySelector('.home-sidebar-scroll')!;
    expect(await within(scroll as HTMLElement).findByRole('link', { name: /그래프 RAG/ })).toBeTruthy();
    expect(nav.lastElementChild!.className).toBe('home-account');
    expect(scroll.contains(nav.querySelector('.home-account'))).toBe(false);
  });

  it('keeps the artifact closed on a narrow screen when results arrive, until 연구 자료 is tapped', async () => {
    setViewport(false);
    renderPage();
    await screen.findByRole('heading', { name: '그래프 RAG' });
    act(() => {
      live!.onBlock({ type: 'search_results', query: 'q', total: 2, query_hash: 'h1', partial: false, degraded: [], papers });
      live!.onBlock({ type: 'graph', query_hash: 'h1', graph: { nodes: [], edges: [] } });
      live!.onDone({ turn_id: 'a1', intent: 'search' });
    });
    expect(screen.getByRole('region', { name: '검색 결과 2편' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: '연구 자료' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '연구 자료' }));
    expect(screen.getByRole('dialog', { name: '연구 자료' })).toBeTruthy();
  });

  it('shows a load error with a way back', async () => {
    vi.mocked(fetchConversation).mockReset().mockRejectedValue({ response: { status: 404 } });
    renderPage(null);
    expect((await screen.findByRole('alert')).textContent).toContain('대화를 찾을 수 없어요');
    expect(screen.getByRole('button', { name: '홈으로' })).toBeTruthy();
  });
});
