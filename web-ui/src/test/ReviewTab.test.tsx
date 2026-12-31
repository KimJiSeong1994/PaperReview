import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePosterPreview } from '../components/conversation/usePosterPreview';
import ReviewTab from '../components/conversation/ReviewTab';
import {
  downloadPosterPdf, generatePoster, generatePosterDirect, getReviewReport, getReviewStatus,
  getVerificationDetail, retryDeepReview,
} from '../api/review';

vi.mock('../api/review', async () => {
  const actual = await vi.importActual<typeof import('../api/review')>('../api/review');
  return {
    classifyPosterResponse: actual.classifyPosterResponse,
    classifyPosterError: actual.classifyPosterError,
    getReviewReport: vi.fn(),
    getReviewStatus: vi.fn(),
    getVerificationDetail: vi.fn(),
    retryDeepReview: vi.fn(),
    generatePoster: vi.fn(),
    generatePosterDirect: vi.fn(),
    downloadPosterPdf: vi.fn(),
  };
});

const report = {
  session_id: 'rev-1', report_markdown: '## 핵심 기여\n\n그래프 기반 기억.', num_papers: 1, created_at: '',
  verification_stats: {
    total_claims: 3, verifiable_claims: 3, verified: 1, partially_verified: 1, unverified: 0, contradicted: 1,
    verification_rate: 2 / 3, verified_rate: 1 / 3, verification_methods: { model: 1, similarity_fallback: 1, unverified: 1 },
  },
  papers: [
    { doc_id: 'other', title: 'HippoRAG source', authors: [], year: 2024, doi: '10.1234/SOURCE', pdf_url: 'https://example.org/p.pdf' },
    { doc_id: 'other-2', title: 'OpenAlex source', authors: [], year: 2025, openalex_id: 'W123', url: 'https://example.org/openalex' },
  ],
};

describe('ReviewTab', () => {
  beforeEach(() => {
    vi.mocked(getReviewReport).mockReset().mockResolvedValue(report as never);
    vi.mocked(getReviewStatus).mockReset();
    vi.mocked(retryDeepReview).mockReset();
    vi.mocked(getVerificationDetail).mockReset().mockResolvedValue({
      session_id: 'rev-1', cross_references: [], consensus: [],
      claims: [
        { id: 'c1', text: '기억 그래프가 회상을 높인다', verification_status: 'verified', verification_method: 'verbatim', evidence: '기억 그래프가 회상을 높인다.', source_paper_id: 'doi:10.1234/source', evidence_source: { paper_id: 'doi:10.1234/source', scope: 'full_text', section: 'Results' } },
        { id: 'c2', text: '모든 언어에 일반화된다', verification_method: 'similarity_fallback', evidence_source: { paper_id: 'provider:openalex:w123', section: 'Methods' }, evidences: [{ text: 'Only English corpora were used.', verification_status: 'contradicted' }] },
        { id: 'c3', text: '학습 비용이 낮다' },
      ],
    });
    vi.mocked(generatePoster).mockReset();
    vi.mocked(generatePosterDirect).mockReset();
    vi.mocked(downloadPosterPdf).mockReset();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('separates direct review reading and verification and retries only failed evidence', async () => {
    vi.mocked(getVerificationDetail).mockRejectedValueOnce(new Error('offline'));
    render(<ReviewTab standalone sessionId="rev-1" title="딥리뷰" />);
    expect(await screen.findByRole('heading', { name: 'HippoRAG source' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '핵심 기여' })).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: '포스터 생성' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '검증 근거' }));
    fireEvent.click(await screen.findByRole('button', { name: '검증 다시 불러오기' }));
    expect(await screen.findByRole('table')).toBeVisible();
    expect(getReviewReport).toHaveBeenCalledTimes(1);
    expect(getVerificationDetail).toHaveBeenCalledTimes(2);
    expect(generatePoster).not.toHaveBeenCalled();
  });

  it('keeps an in-flight preview across a tab switch but isolates other reviews and accounts', async () => {
    let username = 'alice';
    vi.stubGlobal('localStorage', { getItem: () => username });
    let finish!: () => void;
    vi.mocked(generatePoster).mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ status: 'succeeded', poster_html: '<div>Private</div>' } as never);
    })).mockResolvedValue({ status: 'succeeded', poster_html: '<div>Other</div>' } as never);
    function Panel({ open, session = 'rev-1' }: { open: boolean; session?: string }) {
      const preview = usePosterPreview(session);
      return open ? <ReviewTab key={session} sessionId={session} title="Paper" posterPreview={preview} /> : null;
    }
    const { rerender } = render(<Panel open />);
    fireEvent.click(await screen.findByRole('button', { name: '포스터 생성' }));
    rerender(<Panel open={false} />);
    await act(async () => { finish(); });
    rerender(<Panel open />);
    expect(await screen.findByTitle('Paper 포스터 미리보기')).toHaveAttribute('srcdoc', '<div>Private</div>');
    expect(generatePoster).toHaveBeenCalledTimes(1);
    username = 'bob';
    rerender(<Panel open />);
    expect(screen.queryByTitle('Paper 포스터 미리보기')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '포스터 생성' }));
    expect(await screen.findByTitle('Paper 포스터 미리보기')).toHaveAttribute('srcdoc', '<div>Other</div>');
    rerender(<Panel open session="rev-2" />);
    expect(await screen.findByRole('button', { name: '포스터 생성' })).toBeEnabled();
    expect(screen.queryByTitle('Paper 포스터 미리보기')).toBeNull();
  });

  it('shows the report with its summary line, then the claims with Korean status and evidence', async () => {
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    expect(await screen.findByRole('heading', { name: '핵심 기여' })).toBeTruthy();
    expect(await screen.findByText(/완전 확인 33%/)).toBeTruthy();
    expect(screen.getByText(/유사도 기반 보조 판정 1건/)).toBeTruthy();
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))).toEqual([
      ['기억 그래프가 회상을 높인다', '확인원문 문장 일치', '기억 그래프가 회상을 높인다.HippoRAG source · Results원문 열기 ↗'],
      ['모든 언어에 일반화된다', '반박유사도 기반 보조 판정', 'Only English corpora were used.OpenAlex source · Methods원문 열기 ↗'],
      ['학습 비용이 낮다', '—', '—'],
    ]);
    expect(getVerificationDetail).toHaveBeenCalledWith('rev-1');
    expect(screen.getAllByRole('link', { name: '원문 열기 ↗' })).toHaveLength(2);
  });

  it('withholds a historical verification rate if evidence is missing', async () => {
    vi.mocked(getVerificationDetail).mockResolvedValue({
      session_id: 'rev-1', claims: [], cross_references: [], consensus: [],
    });
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    expect(await screen.findByText('검증한 주장이 없어요.')).toBeTruthy();
    expect(screen.queryByText(/완전 확인 33%/)).toBeNull();
  });

  it('shows the cell coordinates and does not endorse a legacy number match', async () => {
    vi.mocked(getVerificationDetail).mockResolvedValue({
      session_id: 'rev-1', cross_references: [], consensus: [],
      claims: [
        { id: 'new', text: 'A Recall 88%', verification_status: 'verified', verification_method: 'table_cell',
          source_paper_id: 'p1', evidence: 'A | Recall | 88%',
          evidence_source: { paper_id: 'p1', scope: 'full_text', page: 3, table: 'Table 2', row: 'A', column: 'Recall',
            value: '88%', conditions: { model: '8B', dataset: 'NQ' } } },
        { id: 'old', text: 'B Recall 88%', verification_status: 'verified', verification_method: 'exact_match' },
      ],
    });
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    expect(await screen.findByText('p1 · 3쪽 · Table 2 · A · Recall')).toBeTruthy();
    expect(screen.getByText('표의 행·열 대조')).toBeTruthy();
    expect(screen.getByText('조건부 확인')).toBeTruthy();
    expect(screen.getByText('데이터셋 NQ · 모델 8B')).toBeTruthy();
    expect(screen.getByText('미확인')).toBeTruthy();
    expect(screen.queryByText(/완전 확인 33%/)).toBeNull();
  });

  it('generates the poster, previews it sandboxed, and downloads it as PDF', async () => {
    vi.mocked(generatePoster).mockResolvedValue({ status: 'succeeded', poster_html: '<h1>Poster</h1>' } as never);
    vi.mocked(downloadPosterPdf).mockResolvedValue({ blob: new Blob(['%PDF']), filename: 'hipporag.pdf' });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    await screen.findByRole('heading', { name: '핵심 기여' });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '포스터 생성' })); });
    expect(generatePoster).toHaveBeenCalledWith('rev-1');
    const frame = screen.getByTitle('HippoRAG 포스터 미리보기');
    expect(frame.getAttribute('srcdoc')).toBe('<h1>Poster</h1>');
    expect(frame.getAttribute('sandbox')).toBe('');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF 내려받기' })); });
    expect(downloadPosterPdf).toHaveBeenCalledWith('<h1>Poster</h1>');
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('falls back to the report-based poster when the session poster is unavailable', async () => {
    vi.mocked(generatePoster).mockRejectedValue({ response: { status: 404, data: { detail: { error_code: 'poster_session_unavailable' } } } });
    vi.mocked(generatePosterDirect).mockResolvedValue({ status: 'succeeded', poster_html: '<h1>Direct</h1>' } as never);
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    await screen.findByRole('heading', { name: '핵심 기여' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '포스터 생성' })); });
    expect(generatePosterDirect).toHaveBeenCalledWith(report.report_markdown, 1);
    expect(screen.getByTitle('HippoRAG 포스터 미리보기').getAttribute('srcdoc')).toBe('<h1>Direct</h1>');
  });

  it('explains that a fast review has no claim verification, without a summary line', async () => {
    vi.mocked(getReviewReport).mockResolvedValue({ ...report, verification_stats: undefined } as never);
    vi.mocked(getVerificationDetail).mockResolvedValue({
      session_id: 'rev-1', claims: [], cross_references: [], consensus: [], verification_stats: null,
    });
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    expect(await screen.findByText(/빠른 리뷰에는 주장 검증 단계가 없어요/)).toBeTruthy();
    expect(screen.getByText(/정밀 리뷰 해줘/)).toBeTruthy();
    expect(screen.queryByText(/근거 확인/)).toBeNull();
    expect(screen.queryByText('검증한 주장이 없어요.')).toBeNull();
  });

  it('keeps the plain empty text for a review that verified and found no claims', async () => {
    const stats = { total_claims: 0, verifiable_claims: 0, verified: 0, partially_verified: 0, unverified: 0, contradicted: 0, verification_rate: 0 };
    vi.mocked(getReviewReport).mockResolvedValue({ ...report, verification_stats: stats } as never);
    vi.mocked(getVerificationDetail).mockResolvedValue({
      session_id: 'rev-1', claims: [], cross_references: [], consensus: [], verification_stats: stats,
    });
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    expect(await screen.findByText('검증한 주장이 없어요.')).toBeTruthy();
    expect(screen.queryByText(/빠른 리뷰에는/)).toBeNull();
  });

  it('does not call a full review fast when no claim file was produced', async () => {
    vi.mocked(getReviewReport).mockResolvedValue({ ...report, mode: 'full', verification_stats: undefined } as never);
    vi.mocked(getVerificationDetail).mockResolvedValue({
      session_id: 'rev-1', claims: [], cross_references: [], consensus: [], verification_stats: null,
    });
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    expect(await screen.findByText('검증한 주장이 없어요.')).toBeTruthy();
    expect(screen.queryByText(/빠른 리뷰에는/)).toBeNull();
  });

  it('reads a vanished session as 확인 불가', async () => {
    vi.mocked(getReviewReport).mockRejectedValue({ response: { status: 404 } });
    render(<ReviewTab sessionId="gone" title="HippoRAG" />);
    expect((await screen.findByRole('status')).textContent).toContain('리뷰 세션을 더 이상 찾을 수 없어요.');
    expect(getVerificationDetail).not.toHaveBeenCalled();
  });

  it('polls an in-progress review and replaces the pending state with the report', async () => {
    vi.useFakeTimers();
    vi.mocked(getReviewReport)
      .mockRejectedValueOnce({ response: { status: 400 } })
      .mockResolvedValueOnce(report as never);
    vi.mocked(getReviewStatus).mockResolvedValue({
      session_id: 'rev-1', status: 'processing', progress: '원문 대조 중', report_available: false,
    });
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByRole('status')).toHaveTextContent('원문 대조 중');
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByRole('heading', { name: '핵심 기여' })).toBeTruthy();
    expect(getReviewReport).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('labels failure accurately and starts a replacement only after an explicit click', async () => {
    vi.mocked(getReviewReport).mockRejectedValue({ response: { status: 400 } });
    vi.mocked(getReviewStatus).mockResolvedValue({
      session_id: 'rev-1', status: 'failed', error: 'private provider error', report_available: false,
    });
    vi.mocked(retryDeepReview).mockResolvedValue({ session_id: 'replacement' });
    const replacement = vi.fn();
    render(<ReviewTab sessionId="rev-1" title="HippoRAG" onReplacement={replacement} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('리뷰가 실패했습니다.');
    expect(screen.queryByText(/private provider error/)).toBeNull();
    expect(retryDeepReview).not.toHaveBeenCalled();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '같은 논문으로 새 리뷰 시작' })); });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('AI 사용량'));
    expect(retryDeepReview).toHaveBeenCalledWith('rev-1');
    expect(replacement).toHaveBeenCalledWith('replacement');
  });
});
