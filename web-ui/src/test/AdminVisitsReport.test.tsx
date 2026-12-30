import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminVisitsReport from '../components/AdminVisitsReport';
import { fetchAdminVisitsReport, fetchSampleConversations, resolveEstimatedAnswerFetches } from '../api/client';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  // Public sample list, joined by slug for titles; empty unless a test sets it.
  return { ...actual, fetchAdminGrowthStats: vi.fn(() => new Promise(() => {})), fetchAdminVisitsReport: vi.fn(), fetchSampleConversations: vi.fn(() => Promise.resolve([])) };
});

vi.mock('../PlotlyChart', () => ({
  default: () => <div data-testid="plot" />,
}));

const REPORT = {
  window: { days: 28, start: '2026-06-17', end: '2026-07-14', timezone: 'Asia/Seoul' },
  measurement: {
    population: 'consented_browser_events' as const,
    session_definition: 'browser_tab_lifetime' as const,
    first_event_at: '2026-06-17T00:00:00Z',
    last_event_at: '2026-07-14T02:00:00Z',
    history_days: 28,
    observed_days: 2,
    event_count: 95,
  },
  traffic: {
    totals: {
      visitors: 12,
      sessions: 30,
      page_views: 88,
      signed_in_users: 2,
      returning_visitors: 4,
      new_visitors: 8,
      avg_daily_visitors: 0.4,
      engaged_sessions: 18,
      engaged_rate: 0.6,
      bounce_rate: 0.4,
      pages_per_session: 2.9,
    },
    daily: [
      { date: '2026-07-13', visitors: 3, sessions: 5, page_views: 20 },
      { date: '2026-07-14', visitors: 4, sessions: 6, page_views: 22 },
    ],
  },
  timing: { hour_of_day: Array(24).fill(0), day_of_week: Array(7).fill(0), peak_hour: null, peak_day_of_week: null },
  top_pages: [{ path: '/blog', page_views: 40, visitors: 9 }],
  landing: [{ path: '/blog', sessions: 10, engaged_rate: 0.2 }],
  acquisition: { utm_sources: [] },
  product_events: { search: 3, paper_select: 4, deep_review_start: 2, deep_review_complete: 1, deep_review_fail: 1, bookmark_save: 5, report_download: 1, poster_generate_start: 1, poster_generate_complete: 1, poster_generate_fail: 1, login: 2, conversation_start: 6 },
  funnels: [
    {
      id: 'search_to_review',
      label: '검색 → 딥리뷰 완료',
      steps: [
        { event: 'search', count: 40, rate: 1.0, drop_off: 0 },
        { event: 'deep_review_start', count: 15, rate: 0.375, drop_off: 25 },
        { event: 'deep_review_complete', count: 10, rate: 0.25, drop_off: 5 },
      ],
      overall_conversion: 0.25,
    },
  ],
  samples: [] as { slug: string; page_views: number; card_views: number; cta_clicks: number }[],
  deep_review_outcome: { started: 5, completed: 2, failed: 1, abandoned: 2 },
  ga4: {
    available: false,
    state: 'pending' as const,
    last_run: {
      sync_finished_at: '2026-07-13T19:52:30Z',
      status: 'failed',
      error: 'NotFound: 404 Not found: Dataset x',
    },
    channels: [],
  },
  ai: {
    available: true,
    bots: [
      {
        bot: 'GPTBot',
        hits: 7,
        ok: 6,
        errors: 1,
        verification_available: true,
        verified_hits: 5,
        unverified_hits: 2,
        content_ok: 4,
        content_errors: 0,
        discovery_errors: 1,
        suspected_scan_hits: 2,
        suspected_scan_errors: 1,
        redirects: 1,
      },
      {
        bot: 'ClaudeBot',
        hits: 3,
        ok: 2,
        errors: 1,
        verification_available: false,
        verified_hits: 0,
        unverified_hits: 3,
        content_ok: 0,
        content_errors: 0,
        discovery_errors: 0,
        suspected_scan_hits: 1,
        suspected_scan_errors: 1,
        redirects: 0,
      },
    ],
    verified_indexing_hits: 4,
    verified_content_errors: 0,
    discovery_errors: 1,
    suspected_scan_hits: 3,
    suspected_scan_errors: 2,
    unverified_hits: 5,
    citation_clicks: 2,
    citation_paths: [{ path: '/blog/post-a', hits: 2 }],
    ai_referral_hits: 1,
    ai_referral_sources: [{ source: 'chatgpt.com', hits: 1 }],
    crawled_pages: [{ path: '/blog/deepwalk', hits: 7 }],
    channels: [{ channel: 'Google', hits: 34 }],
    log_window: {
      requested_days: 28,
      observed_days: 15,
      first_at: '2026-06-30T00:00:00Z',
      last_at: '2026-07-14T02:00:00Z',
    },
    verification_failures: ['Amazonbot'],
  },
};

const renderReport = (hash = '#visits') => render(
  <MemoryRouter initialEntries={[`/admin?tab=growth${hash}`]}>
    <AdminVisitsReport days={28} onDays={vi.fn()} />
  </MemoryRouter>,
);

describe('AdminVisitsReport', () => {
  it('uses canonical nullish precedence and distinguishes missing from observed zero', () => {
    expect(resolveEstimatedAnswerFetches({ estimated_answer_fetches: 0, citation_clicks: 5 })).toEqual({
      value: 0,
      mismatch: true,
    });
    expect(resolveEstimatedAnswerFetches({ citation_clicks: 5 })).toEqual({ value: 5, mismatch: false });
    expect(resolveEstimatedAnswerFetches({ estimated_answer_fetches: 0 })).toEqual({ value: 0, mismatch: false });
    expect(resolveEstimatedAnswerFetches({})).toEqual({ value: undefined, mismatch: false });
    expect(resolveEstimatedAnswerFetches({ available: false, estimated_answer_fetches: 7, citation_clicks: 7 })).toEqual({
      value: undefined,
      mismatch: false,
    });
  });

  it('keeps the canonical value on mismatch and reports a development diagnostic', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(fetchAdminVisitsReport).mockResolvedValue({
      data: { ...REPORT, ai: { ...REPORT.ai, estimated_answer_fetches: 0, citation_clicks: 5 } },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    renderReport('#external');
    await screen.findByRole('heading', { name: '외부 유입·AI' });
    expect(screen.getAllByText('0').length).toBeGreaterThan(0);
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('estimated_answer_fetches'),
      { canonical: 0, legacy: 5 },
    );
    warning.mockRestore();
  });

  it('renders an absent fetch metric as unavailable rather than observed zero', async () => {
    const withoutLegacy = { ...REPORT.ai, citation_clicks: undefined };
    vi.mocked(fetchAdminVisitsReport).mockResolvedValue({
      data: { ...REPORT, ai: withoutLegacy },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    renderReport('#external');
    await screen.findByRole('heading', { name: '외부 유입·AI' });
    expect(screen.getAllByText('확인 불가').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('AI 답변용 문서 요청 (추정)').closest('.admin-stat-card')).toHaveTextContent('확인 불가');
  });

  it('keeps a missing referral unknown while preserving an observed zero', async () => {
    vi.mocked(fetchAdminVisitsReport).mockResolvedValueOnce({
      data: {
        ...REPORT,
        ai: { ...REPORT.ai, ai_referral_hits: undefined },
      },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    const missing = renderReport('#external');
    await screen.findByRole('heading', { name: '외부 유입·AI' });
    expect(screen.getByText('AI 클릭 유입').closest('.admin-stat-card')).toHaveTextContent('확인 불가');
    missing.unmount();

    vi.mocked(fetchAdminVisitsReport).mockResolvedValueOnce({
      data: {
        ...REPORT,
        ai: { ...REPORT.ai, ai_referral_hits: 0 },
      },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    renderReport('#external');
    await screen.findByRole('heading', { name: '외부 유입·AI' });
    expect(screen.getByText('AI 클릭 유입').closest('.admin-stat-card')).toHaveTextContent('0');
  });

  it('prefers canonical fetch paths and preserves the nginx unavailable state', async () => {
    vi.mocked(fetchAdminVisitsReport).mockResolvedValueOnce({
      data: {
        ...REPORT,
        ai: {
          ...REPORT.ai,
          estimated_answer_fetch_paths: [{ path: '/blog/canonical-path', hits: 3 }],
          citation_paths: [{ path: '/blog/legacy-path', hits: 9 }],
        },
      },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    const first = renderReport('#external');
    expect(await screen.findByText('/blog/canonical-path')).toBeInTheDocument();
    expect(screen.queryByText('/blog/legacy-path')).not.toBeInTheDocument();
    first.unmount();

    vi.mocked(fetchAdminVisitsReport).mockResolvedValueOnce({
      data: {
        ...REPORT,
        ai: {
          available: false,
          reason: 'PermissionError',
          estimated_answer_fetches: 7,
          citation_clicks: 7,
          ai_referral_hits: 2,
        },
      },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    renderReport('#external');
    expect(await screen.findByText(/nginx 로그를 읽을 수 없어/)).toHaveTextContent('PermissionError');
    expect(screen.queryByText(/답변용 문서 요청 7번/)).not.toBeInTheDocument();
  });

  it('keeps measurements in context, with more precise definitions expandable', async () => {
    vi.mocked(fetchAdminVisitsReport).mockResolvedValue({
      data: REPORT,
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);

    renderReport('#visits');

    await waitFor(() => expect(fetchAdminVisitsReport).toHaveBeenCalledWith(28, expect.any(AbortSignal)));
    expect(await screen.findByRole('heading', { name: '방문·이용' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(await screen.findByText('방문 추이')).toBeInTheDocument();
    expect(screen.getByText('방문자', { selector: '.admin-stat-label' }).closest('.admin-stat-card')).toHaveTextContent('12');
    expect(screen.getByText('세션', { selector: '.admin-stat-label' }).closest('.admin-stat-card')).toHaveTextContent('30');
    expect(screen.getByText('참여율', { selector: '.admin-stat-label' }).closest('.admin-stat-card')).toHaveTextContent('60%참여 세션 18건');
    expect(screen.getByText('측정 범위와 집계 기준').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText(/분석에 동의한 브라우저의 자체 수집 기록/)).toBeInTheDocument();
    expect(screen.getAllByText(/동의 표본/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/이벤트가 기록된 날짜는 2일/)).toHaveTextContent('수집 공백');
    expect(screen.getAllByText(/30분 비활동 기준 세션이 아닙니다/).length).toBeGreaterThan(0);
    expect(screen.getByText('독자층')).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument(); // new visitors tile
    expect(screen.getByText('즉시 이탈 많음')).toBeInTheDocument();
    expect(screen.queryByText('구 검색 페이지 (/?q=)')).not.toBeInTheDocument();
    expect(screen.queryByText('GPTBot')).not.toBeInTheDocument();
  }, 20_000);

  it('shows the sample funnel and a per-sample table joined to public titles, zero rows included', async () => {
    vi.mocked(fetchSampleConversations).mockResolvedValue([
      { id: 's1', slug: 'graphrag-vs-rag', title: 'GraphRAG 비교', question: 'q', asof: '2026-10-25', turn_count: 2 },
      { id: 's2', slug: 'memory-papers', title: '장기 기억 논문', question: 'q', asof: '2026-10-25', turn_count: 2 },
    ]);
    vi.mocked(fetchAdminVisitsReport).mockResolvedValue({
      data: {
        ...REPORT,
        funnels: [
          ...REPORT.funnels,
          {
            id: 'sample_to_conversation',
            label: '샘플 → CTA → 첫 대화',
            steps: [
              { event: 'sample_view', count: 20, rate: 1, drop_off: 0 },
              { event: 'sample_cta_click', count: 5, rate: 0.25, drop_off: 15 },
              { event: 'conversation_start', count: 2, rate: 0.1, drop_off: 3 },
            ],
            overall_conversion: 0.1,
          },
        ],
        samples: [{ slug: 'graphrag-vs-rag', page_views: 40, card_views: 25, cta_clicks: 6 }],
      },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);

    renderReport('#research');

    expect(await screen.findByText('샘플 → 대화')).toBeInTheDocument();
    expect(screen.getByText(/전환 단계에는 홈 기본 노출도 포함합니다/)).toBeInTheDocument();
    expect(screen.getByText('연구 단계별 전환')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByText('방문 추이')).not.toBeInTheDocument();
    // The funnel is one inline line: count per step, rate from step 2 on.
    const funnel = screen.getByLabelText('샘플 → CTA → 첫 대화');
    expect(funnel).toHaveTextContent('샘플 노출 (홈 기본 포함) 20→이어서 묻기 클릭 525%→대화 생성 210%');
    // Funnel step 1 includes the home default; the table counts card clicks and page opens only.
    expect(screen.getByText('샘플 노출 (홈 기본 포함)')).toBeInTheDocument();
    expect(screen.getByText('샘플 조회 · 카드 클릭+페이지')).toBeInTheDocument();
    expect(screen.getByText('이어서 묻기 클릭')).toBeInTheDocument();
    expect(screen.getAllByText('대화 생성').length).toBeGreaterThan(0);
    expect(screen.queryByText('구 검색 페이지 (/?q=)')).not.toBeInTheDocument();

    const seen = (await screen.findByText('GraphRAG 비교')).closest('tr') as HTMLElement;
    // CTA rate = cta / sample_view (6 / 25); page views are the same visits seen by the router, not added.
    expect(within(seen).getAllByRole('cell').map((c) => c.textContent)).toEqual(['GraphRAG 비교', '40', '25', '6', '24%']);
    const unseen = screen.getByText('장기 기억 논문').closest('tr') as HTMLElement;
    expect(within(unseen).getAllByRole('cell').map((c) => c.textContent)).toEqual(['장기 기억 논문', '0', '0', '0', '—']);
  });

  it('shows missing conversion denominators as unknown on the legacy visit route and research view', async () => {
    vi.mocked(fetchAdminVisitsReport).mockResolvedValue({
      data: { ...REPORT,
        traffic: { ...REPORT.traffic, totals: { ...REPORT.traffic.totals, sessions: 0, engaged_sessions: 0 } },
        funnels: [{ ...REPORT.funnels[0], steps: REPORT.funnels[0].steps.map(step => ({ ...step, count: 0, rate: 0 })) }],
      },
    } as unknown as Awaited<ReturnType<typeof fetchAdminVisitsReport>>);
    render(<MemoryRouter initialEntries={['/admin?tab=visits']}>
      <AdminVisitsReport days={28} onDays={vi.fn()} />
    </MemoryRouter>);
    expect(screen.getByRole('button', { name: '방문·이용' })).toHaveAttribute('aria-pressed', 'true');
    expect((await screen.findByText('참여율', { selector: '.admin-stat-label' })).closest('.admin-stat-card')).toHaveTextContent('—');
    fireEvent.click(screen.getByRole('button', { name: '연구 전환' }));
    const funnel = await screen.findByRole('list', { name: '검색 → 딥리뷰 완료 단계별 전환' });
    expect(within(funnel).getAllByText('—')).toHaveLength(3);
    expect(within(funnel).queryByText('0%')).not.toBeInTheDocument();
    expect(screen.queryByText('방문 추이')).not.toBeInTheDocument();
  });

  it('surfaces the API error state', async () => {
    vi.mocked(fetchAdminVisitsReport).mockRejectedValue(new Error('boom'));
    renderReport('#visits');
    expect(await screen.findByText(/boom/)).toBeInTheDocument();
  });
});
