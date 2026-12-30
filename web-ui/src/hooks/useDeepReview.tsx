import { useState, useEffect, useCallback, useRef } from 'react';
import { getReviewStatus, getReviewReport } from '../api/client';
import type { VerificationStats } from '../api/client';

type DeepReviewStatus = 'idle' | 'processing' | 'completed' | 'failed';

interface UseDeepReviewOptions {
  /** Called when the review completes. Receives session ID, report markdown, and verification stats. */
  onCompleted?: (sessionId: string, reportMarkdown: string, verificationStats?: VerificationStats) => void;
  /** Called when the review fails. */
  onFailed?: (error: string) => void;
  /** Auto-reset delay in ms after completed/failed. 0 = no auto-reset. */
  autoResetDelay?: number;
  /**
   * Called when a status poll fails with an HTTP status. Return true to stop
   * polling (e.g. 404: the session is gone). Without it, polling continues.
   */
  onStatusError?: (status: number) => boolean;
}

export function useDeepReview(options: UseDeepReviewOptions = {}) {
  const { onCompleted, onFailed, onStatusError, autoResetDelay = 0 } = options;

  const [reviewSessionId, setReviewSessionId] = useState<string | null>(null);
  const [reviewStatus, setReviewStatus] = useState<DeepReviewStatus>('idle');
  const [reviewProgress, setReviewProgress] = useState('');
  const [reviewReport, setReviewReport] = useState<string | null>(null);
  const [verificationStats, setVerificationStats] = useState<VerificationStats | null>(null);

  // Stable refs for callbacks to avoid re-creating the effect
  const onCompletedRef = useRef(onCompleted);
  const onFailedRef = useRef(onFailed);
  const onStatusErrorRef = useRef(onStatusError);
  useEffect(() => {
    onCompletedRef.current = onCompleted;
    onFailedRef.current = onFailed;
    onStatusErrorRef.current = onStatusError;
  }, [onCompleted, onFailed, onStatusError]);

  const startReview = useCallback((sessionId: string) => {
    setReviewSessionId(sessionId);
    setReviewStatus('processing');
    setReviewProgress('Starting deep research...');
    setReviewReport(null);
    setVerificationStats(null);
  }, []);

  const resetReview = useCallback(() => {
    setReviewSessionId(null);
    setReviewStatus('idle');
    setReviewProgress('');
    setReviewReport(null);
    setVerificationStats(null);
  }, []);

  useEffect(() => {
    if (!autoResetDelay || (reviewStatus !== 'completed' && reviewStatus !== 'failed')) return;
    const timer = setTimeout(resetReview, autoResetDelay);
    return () => clearTimeout(timer);
  }, [autoResetDelay, resetReview, reviewStatus]);

  // Poll review status
  useEffect(() => {
    if (!reviewSessionId || reviewStatus !== 'processing') return;

    let disposed = false;
    const startTime = Date.now();
    let timerRef: ReturnType<typeof setTimeout>;

    const poll = async () => {
      try {
        const status = await getReviewStatus(reviewSessionId);
        if (disposed) return;
        setReviewProgress(status.progress || 'Analyzing papers...');

        if (status.status === 'completed') {
          try {
            const report = await getReviewReport(reviewSessionId);
            if (disposed) return;
            const stats = report.verification_stats || status.verification_stats || null;
            setReviewReport(report.report_markdown);
            setVerificationStats(stats);
            setReviewStatus('completed');
            onCompletedRef.current?.(reviewSessionId, report.report_markdown, stats ?? undefined);
          } catch (err) {
            if (disposed) return;
            console.error('Failed to fetch review report:', err);
            setReviewStatus('failed');
            setReviewProgress('Analysis done but failed to fetch report');
            onFailedRef.current?.('Failed to fetch report');
          }
          return; // stop polling
        } else if (['failed', 'error', 'interrupted', 'cancelled'].includes(status.status)) {
          const errorMsg = status.error || 'Analysis failed';
          setReviewStatus('failed');
          setReviewProgress(errorMsg);
          onFailedRef.current?.(errorMsg);
          return; // stop polling
        }
      } catch (error) {
        if (disposed) return;
        const httpStatus = (error as { response?: { status?: number } })?.response?.status;
        if (httpStatus !== undefined && onStatusErrorRef.current?.(httpStatus)) return; // stop polling
        console.error('Status poll error:', error);
      }

      // Adaptive interval: fast at start, progressively slower for long-running reviews
      const elapsed = Date.now() - startTime;
      let nextInterval: number;
      if (elapsed < 30000) {
        nextInterval = 2000;    // First 30s: every 2s
      } else if (elapsed < 120000) {
        nextInterval = 5000;    // 30s-2min: every 5s
      } else {
        nextInterval = 10000;   // After 2min: every 10s
      }

      timerRef = setTimeout(poll, nextInterval);
    };

    timerRef = setTimeout(poll, 2000);

    return () => { disposed = true; clearTimeout(timerRef); };
  }, [reviewSessionId, reviewStatus]);

  return {
    reviewSessionId,
    reviewStatus,
    reviewProgress,
    reviewReport,
    verificationStats,
    startReview,
    resetReview,
  };
}
