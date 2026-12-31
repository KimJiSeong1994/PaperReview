import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminVisitsReport from '../components/AdminVisitsReport';
import { fetchSearchGrowth, importSearchPages, type SearchGrowth } from '../api/client';

vi.mock('../api/client', async importActual => ({
  ...await importActual<typeof import('../api/client')>(),
  fetchSearchGrowth: vi.fn(), importSearchPages: vi.fn(),
}));

const report: SearchGrowth = {
  window: { start: '2026-12-04', end: '2026-12-31', days: 28 },
  links: [], first_read: null, ga4_state: 'never_run', logs: null,
  sources: {
    google: { impressions: 1000, clicks: 7, position: 5.5, start: '2026-12-02', end: '2026-12-29',
      imported_at: '2026-12-30T08:00Z', urls: 1, delta: 3, stale: false },
    google_ai: null, bing_ai: { start: '2026-11-01', end: '2026-11-28',
      imported_at: '2026-11-29T08:00Z', urls: 1, delta: null, stale: true, citations: 0 }, naver: null,
  },
  articles: [
    { slug: 'gqa', title: 'GQA', pilot: false, published: '2026-11-01',
      reading: { easy: { reads: 25, clicks: 7, starts: 3 } },
      sources: { google: { pages: [{ mode: 'easy', impressions: 1000, clicks: 7, position: 5.5 }] } } },
    { slug: 'hipporag', title: 'HippoRAG', pilot: true, published: '2026-11-01', reading: {}, sources: {} },
  ],
  opportunities: [{ slug: 'gqa', mode: 'easy', reason: 'low_ctr', clicks: 7, impressions: 1000 }],
};

function mount() {
  render(<MemoryRouter initialEntries={['/admin?tab=growth#search']}>
    <AdminVisitsReport days={28} onDays={vi.fn()} />
  </MemoryRouter>);
}

describe('search growth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchSearchGrowth).mockResolvedValue({ data: report } as never);
  });

  it('distinguishes missing data from observed zeros and filters by article and reading mode', async () => {
    mount();
    const table = within(await screen.findByRole('table'));
    expect(screen.getByRole('button', { name: '검색 성과' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('0')).toBeVisible();
    expect(screen.getByText(/갱신 필요/)).toBeVisible();
    expect(screen.getAllByText('28일 보고서 미등록')).toHaveLength(2);
    expect(table.getByText('12.0%')).toBeVisible();
    expect(table.getByText('0.7%')).toBeVisible();
    fireEvent.change(screen.getByLabelText('읽기 방식'), { target: { value: 'deep' } });
    expect(table.queryByText('12.0%')).toBeNull();
    expect(table.getByText('GQA')).toHaveAttribute('href', '/blog/gqa?view=deep');
    fireEvent.click(screen.getByLabelText('GraphRAG 실험 5편만'));
    expect(table.queryByText('GQA')).toBeNull();
    fireEvent.change(screen.getByLabelText('논문 검색'), { target: { value: 'oops' } });
    expect(screen.getByText(/조건에 맞는 리뷰가 없습니다/)).toBeVisible();
  });

  it('only replaces a report after its preview has been accepted', async () => {
    mount();
    fireEvent.click(await screen.findByText('검색 보고서 가져오기'));
    const file = { size: 24, text: async () => 'page,clicks,impressions\n/blog/gqa,3,15' };
    fireEvent.change(screen.getByLabelText('집계 종료일'), { target: { value: '2026-01-31' } });
    fireEvent.change(screen.getByLabelText('CSV 파일'), { target: { files: [file] } });
    const receipt = { count: 1, skipped: 0, replaces: true, saved: false, start: '2026-01-04', end: '2026-01-31' };
    vi.mocked(importSearchPages).mockResolvedValueOnce({ data: receipt } as never)
      .mockResolvedValueOnce({ data: { ...receipt, saved: true } } as never);
    fireEvent.click(screen.getByText('파일 확인'));
    const save = await screen.findByText('같은 기간 교체');
    expect(importSearchPages).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ preview: true }));
    fireEvent.click(save);
    expect(await screen.findByText(/보고서를 저장했습니다/)).toBeVisible();
    expect(importSearchPages).toHaveBeenLastCalledWith(expect.objectContaining({ preview: false }));
  });
});
