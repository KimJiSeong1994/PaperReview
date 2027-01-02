import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBookmarks } from '../api/bookmarks';
import { getReviewReport, getReviewStatus, fetchCurricula, fetchCurriculumProgress, getSharedCurriculum, saveBookmark, startDeepReview, updateCurriculumProgress } from '../api/client';
import CurriculumPage from '../components/CurriculumPage';
import SharedCurriculumView from '../components/SharedCurriculumView';
import type { CurriculumCourse } from '../components/curriculum/types';

const course: CurriculumCourse = {
  id: 'course-ID', name: '그래프 연구', university: '집현전', instructor: '', difficulty: 'beginner',
  prerequisites: [], description: '기초부터 응용까지', total_modules: 2, total_papers: 2, url: '',
  modules: [1, 2].map(week => ({
    week, id: 'm' + week, title: '수업 ' + week, description: '설명', topics: [{
      id: 't' + week, title: '주제', papers: [{
        id: 'p' + week, title: '연구 ' + week, authors: ['Kim'], venue: 'Venue', year: 2025,
        category: 'required', context: '읽기 안내',
      }],
    }],
  })),
};

vi.mock('../components/home/HomeSidebar', () => ({ default: () => null }));
vi.mock('../api/bookmarks', () => ({ getBookmarks: vi.fn() }));
vi.mock('../api/client', () => ({
  fetchCurricula: vi.fn(),
  getSharedCurriculum: vi.fn(),
  fetchCurriculumDetail: vi.fn(async () => course),
  fetchCurriculumProgress: vi.fn(async () => ({ read_papers: [] })),
  updateCurriculumProgress: vi.fn(async () => ({})),
  startDeepReview: vi.fn(async () => ({ session_id: 'session-1' })),
  getReviewStatus: vi.fn(async () => ({ status: 'completed' })),
  getReviewReport: vi.fn(async () => ({ report_markdown: '# 연구' })),
  saveBookmark: vi.fn(),
}));

function Location() {
  const location = useLocation();
  return <output data-testid="position">{location.pathname + location.search}</output>;
}
function workspace(path = '/curriculum') {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/curriculum" element={<CurriculumPage />} />
    <Route path="/share/curriculum/:token" element={<SharedCurriculumView />} />
    <Route path="/mypage" element={<p>저장한 내 연구</p>} />
  </Routes><Location /></MemoryRouter>);
}

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  localStorage.setItem('username', 'reader');
  localStorage.setItem('access_token', 'test');
  vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [] });
  vi.mocked(fetchCurricula).mockResolvedValue({ curricula: [course] });
  vi.mocked(getSharedCurriculum).mockResolvedValue({ summary: course, course });
  vi.mocked(saveBookmark).mockResolvedValue({ id: 'saved/one' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('curriculum workspace', () => {
  it('restores a lesson and paper per account and respects a more specific lesson link', async () => {
    const first = workspace('/curriculum?course=course-ID');
    fireEvent.click(await screen.findByRole('button', { name: /^2주차 수업 2/ }));
    fireEvent.click(await screen.findByRole('button', { name: '연구 2 열기' }));
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    expect(screen.getByRole('heading', { name: '연구 2' }).closest('.curriculum-course')).toHaveAttribute('data-paper', 'open');
    first.unmount();
    const again = workspace();
    // The resume panel leads to the first unread paper; the course's own row to where the reader left it.
    await waitFor(() => expect(screen.getByRole('link', { name: '이어서 학습 · 그래프 연구' }))
      .toHaveAttribute('href', '/curriculum?course=course-ID&module=m1&paper=p1'));
    fireEvent.click(screen.getByRole('link', { name: '그래프 연구' }));
    await screen.findByRole('heading', { name: '연구 2' });
    await waitFor(() => expect(screen.getByTestId('position')).toHaveTextContent('/curriculum?course=course-ID&module=m2&paper=p2'));
    again.unmount();
    const resumed = workspace();
    const resume = await screen.findByRole('link', { name: '이어서 학습 · 그래프 연구' });
    await waitFor(() => expect(resume).toHaveAttribute('href', '/curriculum?course=course-ID&module=m1&paper=p1'));
    fireEvent.click(resume);
    await screen.findByRole('heading', { name: '연구 1' });
    expect(screen.getByTestId('position').textContent).toBe('/curriculum?course=course-ID&module=m1&paper=p1');
    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    await waitFor(() => expect(screen.getByTestId('position').textContent).toBe('/curriculum?course=course-ID&module=m1'));
    expect(screen.getByRole('heading', { name: '수업 1' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '연구 1' })).toBeNull();
    resumed.unmount();
    const explicit = workspace('/curriculum?course=course-ID&module=m1&paper=p2');
    await screen.findByRole('heading', { name: '수업 1' });
    expect(screen.queryByRole('heading', { name: '연구 2' })).toBeNull();
    await waitFor(() => expect(screen.getByTestId('position').textContent).toBe('/curriculum?course=course-ID&module=m1'));
    explicit.unmount();
    localStorage.setItem('username', 'other');
    workspace();
    await screen.findByRole('link', { name: /그래프 연구/ });
    expect(screen.queryByRole('link', { name: /이어서 학습/ })).toBeNull();
    expect(screen.getByTestId('position').textContent).toBe('/curriculum');
  });

  it('marks the last paper of a week and goes on to the next week', async () => {
    workspace('/curriculum?course=course-ID');
    fireEvent.click(await screen.findByRole('button', { name: '연구 1 열기' }));
    expect(screen.getByText('1주차 · 1/1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '읽음으로 표시' }));
    expect(updateCurriculumProgress).toHaveBeenCalledExactlyOnceWith('course-ID', 'p1', true);
    fireEvent.click(within(screen.getByRole('navigation', { name: '논문 이동' })).getByRole('button', { name: '2주차로 이동' }));
    expect(screen.getByTestId('position').textContent).toBe('/curriculum?course=course-ID&module=m2');
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('does not show a different reader’s saved progress when the server is offline', async () => {
    const first = workspace('/curriculum?course=course-ID');
    const read = await screen.findByRole('checkbox', { name: '연구 1 읽음 표시' });
    fireEvent.click(read);
    expect(read).toHaveAttribute('aria-checked', 'true');
    expect(updateCurriculumProgress).toHaveBeenCalledOnce();
    first.unmount();
    localStorage.setItem('username', 'second');
    vi.mocked(fetchCurriculumProgress).mockRejectedValueOnce(new Error('offline'));
    workspace('/curriculum?course=course-ID');
    expect(await screen.findByRole('checkbox', { name: '연구 1 읽음 표시' })).toHaveAttribute('aria-checked', 'false');
  });

  it('hydrates existing reviews by authenticated curriculum identity in a new tab', async () => {
    vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [
      { id: 'wrong', session_id: 's0', curriculum_origin: { course: 'other', module: 'm1', paper: 'p1' } },
      { id: 'exact', session_id: 's1', created_at: '2026-12-11', curriculum_origin: { course: 'course-ID', module: 'm1', paper: 'p1' } },
      { id: 'older', session_id: 's2', created_at: '2026-11-01', curriculum_origin: { course: 'course-ID', module: 'm1', paper: 'p1' } },
    ] });
    workspace('/curriculum?course=course-ID&module=m1&paper=p1');
    expect(await screen.findByRole('link', { name: /분석 완료/ })).toHaveAttribute('href', '/mypage?bookmark=exact');
    expect(getBookmarks).toHaveBeenCalledWith(expect.any(AbortSignal), true);
    expect(startDeepReview).not.toHaveBeenCalled();
  });

  it('retries a completed report fetch directly without reanalyzing or repolling', async () => {
    vi.mocked(getReviewReport).mockRejectedValueOnce(new Error('offline'));
    workspace('/curriculum?course=course-ID&module=m1&paper=p1');
    const analyze = await screen.findByRole('button', { name: '심층 분석 후 저장' });
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(analyze); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    vi.useRealTimers();
    expect(screen.queryByRole('button', { name: '분석 다시 시도' })).toBeNull();
    expect(saveBookmark).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '리포트 다시 불러오기' }));
    expect(await screen.findByRole('link', { name: /분석 완료/ })).toBeInTheDocument();
    expect(startDeepReview).toHaveBeenCalledOnce();
    expect(getReviewStatus).toHaveBeenCalledOnce();
    expect(getReviewReport).toHaveBeenCalledTimes(2);
    expect(saveBookmark).toHaveBeenCalledOnce();
  });

  it('keeps a saved paper review across visits, links the exact result and only reruns after confirmation', async () => {
    const first = workspace('/curriculum?course=course-ID&module=m1&paper=p1');
    const analyze = await screen.findByRole('button', { name: '심층 분석 후 저장' });
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(analyze); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    vi.useRealTimers();
    expect(saveBookmark).toHaveBeenCalledOnce();
    fireEvent.click(within(screen.getByRole('link', { name: '저장한 리뷰 열기 →' }).parentElement!).getByRole('button', { name: '닫기' }));
    fireEvent.click(screen.getByRole('link', { name: /분석 완료/ }));
    expect(screen.getByTestId('position').textContent).toBe('/mypage?bookmark=saved%2Fone');
    expect(startDeepReview).toHaveBeenCalledOnce();
    first.unmount();
    vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [
      { id: 'saved/one', session_id: 'session-1', curriculum_origin: { course: 'course-ID', module: 'm1', paper: 'p1' } },
    ] });
    workspace('/curriculum?course=course-ID');
    const rerun = await screen.findByRole('button', { name: '다시 분석' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(rerun);
    expect(startDeepReview).toHaveBeenCalledOnce();
    fireEvent.click(rerun);
    await waitFor(() => expect(startDeepReview).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('links only an accessible course and preserves the keyboard-selected shared week', async () => {
    const user = userEvent.setup();
    workspace('/share/curriculum/token');
    await screen.findByRole('link', { name: /내 커리큘럼에서 열기/ });
    const lesson = screen.getByRole('button', { name: /2주차/ });
    lesson.focus();
    await user.keyboard('{Enter}');
    expect(lesson).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: /내 커리큘럼에서 열기/ })).toHaveAttribute('href', '/curriculum?course=course-ID&module=m2');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('does not treat a matching title as access to the shared course', async () => {
    vi.mocked(fetchCurricula).mockResolvedValueOnce({ curricula: [{ ...course, id: 'another-course' }] });
    workspace('/share/curriculum/token');
    await screen.findByText(/학습 진도는 저장되지 않습니다/);
    expect(screen.queryByRole('link', { name: /내 커리큘럼에서 열기/ })).toBeNull();
  });

  it('leaves public access read-only and never requests the private list', async () => {
    localStorage.removeItem('access_token');
    workspace('/share/curriculum/token');
    await screen.findByText(/학습 진도는 저장되지 않습니다/);
    expect(fetchCurricula).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: /내 커리큘럼에서 열기/ })).toBeNull();
  });

  it('explains an expired link without ever checking ownership', async () => {
    vi.mocked(getSharedCurriculum).mockRejectedValueOnce({ response: { status: 410 } });
    workspace('/share/curriculum/expired');
    await screen.findByRole('heading', { name: '공유 기간이 끝났습니다' });
    expect(fetchCurricula).not.toHaveBeenCalled();
  });
});
