import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminContentTab from '../components/AdminContentTab';
import { fetchAdminContent, getAdminDashboard } from '../api/client';

vi.mock('../api/client', () => ({ fetchAdminContent: vi.fn(), getAdminDashboard: vi.fn() }));
const summary = {
  window: { start_date: '2026-12-01', end_date: '2026-12-07' }, measured: true, issues: { blog: 0, course: 0, sample: 1 },
  items: [
    { kind: 'sample', slug: 'sample-one', title: '샘플 대화 제목', count: 3, views: 4, clicks: 2, published: true },
    { kind: 'review', slug: 'review', title: '검색 연구', views: 6, published: true },
    { kind: 'blog', slug: 'draft', title: '작성 중인 글', views: null, published: false },
    { kind: 'course', slug: 'course', title: '기본 강의', views: null, published: true },
  ],
};
const open = () => render(<MemoryRouter><AdminContentTab days={7} onDays={vi.fn()} /></MemoryRouter>);
beforeEach(() => vi.clearAllMocks());
describe('AdminContentTab', () => {
  it('keeps published links, flags unreadable samples, and separates private drafts', async () => {
    vi.mocked(fetchAdminContent).mockResolvedValue({ data: summary } as unknown as Awaited<ReturnType<typeof fetchAdminContent>>);
    open();
    expect(await screen.findByRole('link', { name: /샘플 대화 제목/ })).toHaveAttribute('href', '/samples/sample-one');
    expect(screen.getByText('이어서 묻기 2회')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('샘플 대화 1건');
    expect(screen.getByText('작성 중인 글').closest('a')).toBeNull();
    expect(screen.getByRole('link', { name: /기본 강의/ })).toHaveAttribute('href', '/curriculum?course=course');
    expect(getAdminDashboard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /논문 리뷰 1/ }));
    expect(screen.getByRole('link', { name: /검색 연구/ })).toHaveAttribute('href', '/blog/review');
    expect(screen.queryByText('작성 중인 글')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '다른 제목' } });
    expect(screen.getByText('조건에 맞는 콘텐츠가 없습니다.')).toBeInTheDocument();
  });

  it('keeps an empty inventory separate from a damaged one', async () => {
    vi.mocked(fetchAdminContent).mockResolvedValue({ data: { ...summary, items: [], issues: { blog: 0, course: 0, sample: 0 } } } as unknown as Awaited<ReturnType<typeof fetchAdminContent>>);
    open();
    expect(await screen.findByText('등록된 콘텐츠가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
