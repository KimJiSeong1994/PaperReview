import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminOverviewTab from '../components/AdminOverviewTab';
import AdminSystemTab from '../components/AdminSystemTab';
import { CONVERSATIONS, EMPTY_CONVERSATIONS } from './fixtures/adminConversations';
import { GROWTH } from './fixtures/adminGrowth';
import { OVERVIEW } from './fixtures/adminOverview';
import { fetchAdminSearchRuns, fetchAdminConversationStats, fetchAdminGrowthStats, fetchAdminLlmUsage, fetchAdminOverview, fetchAdminDiagnostics, fetchModelEvaluations } from '../api/client';

vi.mock('../api/client', () => ({
  fetchAdminGrowthStats: vi.fn(), fetchAdminOverview: vi.fn(), fetchAdminDiagnostics: vi.fn(),
  fetchAdminConversationStats: vi.fn(), fetchAdminLlmUsage: vi.fn(), fetchModelEvaluations: vi.fn(),
  fetchAdminSearchRuns: vi.fn(),
}));
vi.mock('../PlotlyChart', () => ({ default: () => <div /> }));

const reply = <T,>(data: T) => ({ data });
const usage = {
  available: true,
  totals: { calls: 7, prompt_tokens: 100, completion_tokens: 20, cached_tokens: 30 },
  by_model: [{ model: 'test-model', calls: 7, prompt_tokens: 100, completion_tokens: 20, cached_tokens: 30, estimated_usd: null }],
  by_stage: [], daily: [], coverage: { unrecorded_stages: [] }, ledger: { first_at: '', last_at: '', malformed_lines: 0 },
};
const dashboard = () => render(<MemoryRouter><AdminOverviewTab days={7} onDays={vi.fn()} /></MemoryRouter>);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchAdminOverview).mockResolvedValue(reply(OVERVIEW) as Awaited<ReturnType<typeof fetchAdminOverview>>);
  vi.mocked(fetchAdminGrowthStats).mockResolvedValue(reply(GROWTH) as Awaited<ReturnType<typeof fetchAdminGrowthStats>>);
  vi.mocked(fetchAdminConversationStats).mockResolvedValue(reply(CONVERSATIONS) as Awaited<ReturnType<typeof fetchAdminConversationStats>>);
  vi.mocked(fetchAdminLlmUsage).mockResolvedValue(reply(usage) as unknown as Awaited<ReturnType<typeof fetchAdminLlmUsage>>);
  vi.mocked(fetchAdminDiagnostics).mockResolvedValue(reply({
    counts: { conversations: 17 }, files: {}, account_ready: true, revision: 'a'.repeat(40),
  }) as unknown as Awaited<ReturnType<typeof fetchAdminDiagnostics>>);
});
describe('operations overview', () => {
  it('distinguishes response completion from review completion and links to the relevant sections', async () => {
    dashboard();
    const summary = within(await screen.findByRole('region', { name: '연구 운영 요약' }));
    expect(await summary.findByRole('link', { name: /활성 연구자.*42명/ })).toHaveAttribute('href', '/admin?tab=growth');
    expect(summary.getByRole('link', { name: /대화 응답 완료율/ })).toHaveTextContent('95.2%');
    expect(summary.getByRole('link', { name: /딥리뷰 완료율/ })).toHaveTextContent('100.0%');
    expect(summary.getByRole('link', { name: /결과 미확인 리뷰/ })).toHaveAttribute('href', '/admin?tab=conversations#review-quality');
    expect(summary.getByRole('link', { name: /근거 연결 확인 필요/ })).toHaveAttribute('href', '/admin?tab=conversations#answer-quality');
    expect(summary.getByRole('link', { name: /모델 사용 토큰/ })).toHaveTextContent('120');
    expect(screen.getByRole('link', { name: /방문 상세 보기/ })).toHaveAttribute('href', '/admin?tab=growth#visits');
  });

  it('inspects the actual daily counts by keyboard and changes series without refetching', async () => {
    dashboard();
    const plot = await screen.findByRole('slider', { name: '날짜별 메시지' });
    expect(plot).toHaveAttribute('aria-valuenow', '90');
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(plot).toHaveAttribute('aria-valuenow', '89');
    expect(plot).toHaveAttribute('aria-valuetext', '11.07 · 42건');
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(plot).toHaveAttribute('aria-valuenow', '1');
    fireEvent.keyDown(plot, { key: 'End' });
    expect(plot).toHaveAttribute('aria-valuetext', '11.08 · 63건 · 집계 중');
    fireEvent.keyDown(plot, { key: 'Escape' });
    expect(screen.queryByText('11.08 · 63건 · 집계 중')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '실패·중단' }));
    expect(plot).toHaveAccessibleName('날짜별 실패·중단');
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(plot).toHaveAttribute('aria-valuetext', '11.07 · 5건');
    fireEvent.click(screen.getByRole('button', { name: '활성 계정' }));
    expect(plot).toHaveAttribute('aria-valuetext', '11.08 · 4명 · 집계 중');
    expect(fetchAdminConversationStats).toHaveBeenCalledOnce();
  });

  it('does not report a perfect or zero rate without any finished responses', async () => {
    vi.mocked(fetchAdminConversationStats).mockResolvedValue(reply(EMPTY_CONVERSATIONS) as Awaited<ReturnType<typeof fetchAdminConversationStats>>);
    vi.mocked(fetchAdminLlmUsage).mockRejectedValueOnce(new Error('ledger offline'));
    dashboard();
    expect(await screen.findByRole('alert')).toHaveTextContent('ledger offline');
    expect(screen.getByRole('link', { name: /대화 응답 완료율/ })).toHaveTextContent('—');
    expect(screen.getByRole('link', { name: /딥리뷰 완료율/ })).toHaveTextContent('—');
    expect(screen.getByText('1,248')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('120')).toBeTruthy();
    expect(fetchAdminConversationStats).toHaveBeenCalledOnce();
  });

  it('shows a price gap, an unmeasured evaluation and the installed revision in their own views', async () => {
    vi.mocked(fetchModelEvaluations).mockResolvedValue({ data: { runs: [], excluded: 0 } } as unknown as Awaited<ReturnType<typeof fetchModelEvaluations>>);
    render(<MemoryRouter initialEntries={['/admin?tab=system']}><AdminSystemTab days={7} onDays={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('단가 미설정')).toBeTruthy();
    expect(fetchModelEvaluations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: '모델 평가' }));
    expect(await screen.findByText('등록된 실제 모델 평가 결과가 없습니다.')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: '진단·배포' }));
    expect(await screen.findByText(/aaaaaaaa/)).toHaveAttribute('href', 'https://github.com/KimJiSeong1994/PaperReview/commit/' + 'a'.repeat(40));
    expect(fetchAdminLlmUsage).toHaveBeenCalledOnce();
  });

  const searchView = (runs: unknown) => {
    vi.mocked(fetchAdminSearchRuns).mockResolvedValue(reply(runs) as Awaited<ReturnType<typeof fetchAdminSearchRuns>>);
    render(<MemoryRouter initialEntries={['/admin?tab=system#search']}><AdminSystemTab days={7} onDays={vi.fn()} /></MemoryRouter>);
  };
  const clicks = { impressions: 0, ctr_at_1: 0, ctr_at_5: 0, mrr_at_10: 0 };

  it('shows how often searches read, confirmed and placed what the query names', async () => {
    searchView({
      available: true, malformed_lines: 0, outcomes: { ok: 40, failed: 2, busy: 5 }, channels: { web: 30, conversation: 12 },
      searches: { total: 40, cached: 10, empty: 1, degraded: 3, source_missing: 30 }, elapsed_ms: { p50: 10300, p95: 21000 },
      reading: { run: 30, failed: 3 },
      lookup: { run: 16, failed: 4, titles: 20, confirmed: 15, authors: 0, authors_found: 0, pinned: 14, led: 14 },
      problems: [{ marker: 'connected_papers:error', searches: 30 }, { marker: 'arxiv:partial_timeout', searches: 2 }, { marker: 'search_named_mode:provider_error', searches: 3 }],
      clicks: { named: { ...clicks, impressions: 8, ctr_at_1: 0.5, mrr_at_10: 0.625 }, other: clicks },
    });
    const row = async (name: RegExp) => within(await screen.findByRole('row', { name }));
    expect((await row(/^검색 의도 해석/)).getByText('90.0%')).toBeTruthy();
    expect((await row(/^제안한 논문의 실재 확인/)).getByText('75.0%')).toBeTruthy();
    expect((await row(/^확인한 논문의 상위 배치/)).getByText('100.0%')).toBeTruthy();
    expect((await row(/^지목한 저자의 논문 확보/)).getByText('—')).toBeTruthy(); // nobody named an author: not 0%
    expect((await row(/^확인한 논문을 앞에 둔 검색/)).getByText('0.625')).toBeTruthy();
    expect((await row(/^그 외 검색/)).getAllByText('—')).toHaveLength(3);
    expect((await row(/^논문·저자 확인 실패/)).getByText('search_named_mode:provider_error')).toBeTruthy();
    expect((await row(/^Connected Papers 응답 없음/)).getByText('30')).toBeTruthy();
    expect((await row(/^arXiv 일부만 응답/)).getByText('2')).toBeTruthy();
    const summary = within(screen.getByRole('group', { name: '검색 실행 지표' }));
    expect(summary.getByText('7')).toBeTruthy(); // crashed or turned away
    expect(summary.getByText(/혼잡으로 거절 5/)).toBeTruthy();
    expect(summary.getByText('10.0%')).toBeTruthy(); // 3 of the 30 that were not cached, apart from a source that is always down
  });

  it('says nothing is recorded yet instead of showing zeros', async () => {
    searchView({ available: false, clicks: null });
    expect(await screen.findByText(/아직 검색 실행 기록이 없습니다/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
