import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getReviewReport, getReviewStatus, saveBookmark, startDeepReview } from '../api/client';
import { useCurriculum } from '../hooks/useCurriculum';

vi.mock('../api/client', () => {
  const p1 = { id: 'p1', title: '측정', doi: '10.01/one', year: 2023 };
  const p2 = { id: 'p2', title: '대조군', doi: '10.01/two', year: 2024 };
  return {
    fetchCurricula: vi.fn().mockResolvedValue({ curricula: [] }),
    fetchCurriculumDetail: vi.fn(async (id: string) => ({
      id, name: '측정 과정', modules: [{ id: 'm', title: '평가 조건', topics: [{ papers: [p1] }, { papers: [p1, p2] }] }],
    })),
    startDeepReview: vi.fn().mockResolvedValue({ session_id: 'session1' }),
    getReviewStatus: vi.fn().mockResolvedValue({ status: 'completed' }),
    getReviewReport: vi.fn().mockResolvedValue({ report_markdown: '# 결과' }),
    saveBookmark: vi.fn(),
  };
});
const wrapper = ({ children }: PropsWithChildren) => <MemoryRouter>{children}</MemoryRouter>;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('curriculum review handoff', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); vi.stubGlobal('localStorage', { getItem: () => null }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('retains the original course, reviews each id once and retries only the failed save', async () => {
    vi.mocked(saveBookmark).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ id: 'b1' });
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => { await result.current.handleSelectCourse('origin'); });
    await act(async () => { await result.current.handleDeepReviewModule('m'); });
    expect(startDeepReview).toHaveBeenCalledWith(expect.objectContaining({ paper_ids: ['p1', 'p2'] }));
    expect(result.current.getModuleProgress('m')).toEqual({ read: 0, total: 2 });
    await act(async () => { await result.current.handleSelectCourse('elsewhere'); });
    await tick(2000);
    expect(result.current.saveNotice?.status).toBe('failed');
    expect(result.current.reviewFor(null)).toMatchObject({ blocked: true, savedId: undefined, saveStatus: undefined });
    await act(async () => { await result.current.handleDeepReviewModule('m'); });
    expect(startDeepReview).toHaveBeenCalledOnce();
    expect(saveBookmark).toHaveBeenCalledWith(expect.objectContaining({
      session_id: 'session1', curriculum_origin: { course: 'origin', module: 'm' },
      papers: [expect.objectContaining({ doi: '10.01/one' }), expect.objectContaining({ doi: '10.01/two' })],
      report_markdown: '# 결과',
    }));
    await act(async () => { await result.current.saveReport(); });
    expect(result.current.saveNotice).toEqual({ status: 'saved', id: 'b1' });
    expect(startDeepReview).toHaveBeenCalledOnce();
    expect(saveBookmark).toHaveBeenCalledTimes(2);
    expect(vi.mocked(saveBookmark).mock.calls[0]).toEqual(vi.mocked(saveBookmark).mock.calls[1]);
    expect(result.current.reviewFor(null).savedId).toBeUndefined();
    await act(async () => { await result.current.handleSelectCourse('origin'); });
    act(() => result.current.dismissReview());
    expect(result.current.reviewFor(null).savedId).toBe('b1');
    expect(result.current.reviewFor('p1').savedId).toBeUndefined();
    await act(async () => { await result.current.handleDeepReviewModule('m'); });
    expect(startDeepReview).toHaveBeenCalledOnce();
    await act(async () => { await result.current.handleDeepReviewModule('m', true); });
    expect(startDeepReview).toHaveBeenCalledTimes(2);
  });

  it('stops polling interrupted jobs without starting or saving a second analysis', async () => {
    vi.mocked(getReviewStatus).mockResolvedValueOnce({
      status: 'interrupted', session_id: 'session1', report_available: false,
    });
    const { result } = renderHook(() => useCurriculum(), { wrapper });
    await act(async () => { await result.current.handleSelectCourse('origin'); });
    await act(async () => { await result.current.handleDeepReviewModule('m'); });
    await tick(12000);
    expect(getReviewStatus).toHaveBeenCalledOnce();
    expect(getReviewReport).not.toHaveBeenCalled();
    expect(saveBookmark).not.toHaveBeenCalled();
    expect(result.current.saveNotice?.status).toBe('startError');
  });
});
