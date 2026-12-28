import { api } from './base';

export interface ReviewSessionSummary {
  session_id: string;
  status: string;
  mode?: 'fast' | 'full' | null;
  report_available?: boolean;
  progress: string | null;
  num_papers: number;
  created_at: string;
  title: string | null;
}

export interface ReviewSessionListResponse {
  sessions: ReviewSessionSummary[];
  total: number;
}

/** The caller's own deep-review sessions, newest first. */
export const fetchMyReviewSessions = async (
  limit = 5,
  signal?: AbortSignal,
  offset = 0,
): Promise<ReviewSessionListResponse> => {
  const response = await api.get<ReviewSessionListResponse>('/api/me/review-sessions', {
    params: { limit, ...(offset && { offset }) },
    signal,
  });
  return response.data;
};
