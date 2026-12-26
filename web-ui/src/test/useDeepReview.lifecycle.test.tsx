import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDeepReview } from '../hooks/useDeepReview';
import { getReviewReport, getReviewStatus } from '../api/client';

vi.mock('../api/client', () => ({ getReviewStatus: vi.fn(), getReviewReport: vi.fn() }));

afterEach(() => vi.useRealTimers());

describe('useDeepReview callback lifecycle', () => {
  it('uses the latest completion callback without restarting the polling cycle', async () => {
    vi.useFakeTimers();
    vi.mocked(getReviewStatus).mockResolvedValue({
      session_id: 'review-1', status: 'completed', report_available: true,
    });
    vi.mocked(getReviewReport).mockResolvedValue({
      session_id: 'review-1', report_markdown: 'report', num_papers: 1, created_at: '',
    });
    const first = vi.fn();
    const latest = vi.fn();
    const { result, rerender } = renderHook(
      ({ onCompleted }) => useDeepReview({ onCompleted }),
      { initialProps: { onCompleted: first } },
    );
    act(() => result.current.startReview('review-1'));
    rerender({ onCompleted: latest });

    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith('review-1', 'report', undefined);
    expect(getReviewStatus).toHaveBeenCalledTimes(1);
  });
});
