import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminOverviewTab from '../components/AdminOverviewTab';
import AdminSystemTab from '../components/AdminSystemTab';
import { CONVERSATIONS, EMPTY_CONVERSATIONS } from './fixtures/adminConversations';
import { GROWTH } from './fixtures/adminGrowth';
import { OVERVIEW } from './fixtures/adminOverview';
import { fetchAdminConversationStats, fetchAdminGrowthStats, fetchAdminLlmUsage, fetchAdminOverview, fetchAdminDiagnostics, fetchModelEvaluations } from '../api/client';

vi.mock('../api/client', () => ({
  fetchAdminGrowthStats: vi.fn(), fetchAdminOverview: vi.fn(), fetchAdminDiagnostics: vi.fn(),
  fetchAdminConversationStats: vi.fn(), fetchAdminLlmUsage: vi.fn(), fetchModelEvaluations: vi.fn(),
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
});
