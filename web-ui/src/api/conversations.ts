import { preferredFast } from '../utils/searchPreference';
import { api, API_BASE_URL } from './base';
import type { Conversation, ConversationSummary, ResearchRef, SearchResultsBlock, TurnBlock } from '../types';

export interface CreatedConversation {
  id: string;
  title: string;
  turn_id: string;
}

export interface TurnStatusEvent {
  status: string;
  stage?: 'analyze' | 'search' | 'graph' | 'answer' | string;
}

export interface TurnDoneEvent {
  turn_id: string;
  intent: string | null;
  latency_ms?: number;
  /** The conversation's new title when this turn changed it; null when unchanged. */
  title?: string | null;
}

export interface TurnStreamHandlers {
  onAccepted?: (turnId: string, seq: number) => void;
  onStopped?: () => void;
  onAuthExpired?: () => void;
  onSourceRejected?: () => void;
  /** Transport loss or a duplicate run must be reconciled against the server before retry. */
  onInterrupted?: () => void;
  onStatus: (event: TurnStatusEvent) => void;
  onBlock: (block: TurnBlock) => void;
  onFit?: (event: Pick<SearchResultsBlock, 'query_hash' | 'summary_paper_indices' | 'fit_requirements' | 'fit_verdicts'>) => void;
  onDelta: (text: string) => void;
  onDone: (event: TurnDoneEvent) => void;
  onSourceGone?: () => void;
  /** False when the server has not confirmed receipt. A lost response can still be saved. */
  onError: (message: string, saved: boolean) => void;
}

// Never infer a selection from the title. Only the server resolves the owned id.
function turnBody(message: string | null, reference?: ResearchRef) {
  if (message === null) return {};
  if (!reference) return { message };
  const { kind, id, search_seq, paper_indices } = reference;
  return { message, research_ref: {
    kind, id,
    ...(reference.search && { search: true }),
    ...(search_seq !== undefined && { search_seq }),
    ...(paper_indices !== undefined && { paper_indices }),
  } };
}

export const createConversation = async (message: string, reference?: ResearchRef): Promise<CreatedConversation> => {
  const response = await api.post<CreatedConversation>('/api/conversations', turnBody(message, reference));
  return response.data;
};

export const fetchMyConversations = async (
  limit = 20,
  signal?: AbortSignal,
  includeLinks = false,
  offset = 0,
): Promise<ConversationSummary[]> => {
  const response = await api.get<ConversationSummary[]>('/api/me/conversations', { params: { limit, ...(includeLinks && { include_links: true }), ...(offset && { offset }) }, signal });
  return Array.isArray(response.data) ? response.data : [];
};

export const fetchConversation = async (id: string, signal?: AbortSignal): Promise<Conversation> => {
  const response = await api.get<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, { signal });
  return response.data;
};

export const renameConversation = async (id: string, title: string): Promise<{ title: string }> => {
  const response = await api.patch<{ title: string }>(`/api/conversations/${encodeURIComponent(id)}`, { title });
  return response.data;
};

export const deleteConversation = async (id: string): Promise<void> => {
  await api.delete(`/api/conversations/${encodeURIComponent(id)}`);
};

export const archiveConversation = async (id: string): Promise<{ ok: boolean }> => {
  const response = await api.post<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}/archive`);
  return response.data;
};

export const stopTurn = async (id: string, turnId: string): Promise<{ ok: boolean }> => {
  const response = await api.post<{ ok: boolean }>(
    `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/stop`,
  );
  return response.data;
};

const HTTP_ERROR: Record<number, string> = {
  400: '지금은 이 요청을 처리할 수 없어요. 잠시 후 다시 시도해 주세요.',
  401: '로그인이 만료됐어요. 다시 로그인해 주세요.',
  404: '대화를 찾을 수 없어요.',
  409: '자료 상태가 변경됐어요. 근거를 다시 확인해 주세요.',
  422: '질문과 선택한 자료를 다시 확인해 주세요.',
  429: '요청이 너무 잦아요. 잠시 후 다시 시도해 주세요.',
};

/**
 * Runs (or continues) the assistant turn and streams its events.
 * Exactly one of onDone/onError/onStopped fires, unless the caller aborts — then none.
 * `message: null` runs the pending user turn (the one createConversation saved),
 * or re-runs the last turn whose answer ended in `error`.
 */
export const streamTurn = async (
  id: string,
  message: string | null,
  handlers: TurnStreamHandlers,
  signal?: AbortSignal,
  reference?: ResearchRef,
): Promise<void> => {
  let finished = false;
  const finish = (fire: () => void) => {
    if (finished || signal?.aborted) return;
    finished = true;
    fire();
  };
  const fail = (text: string, saved = true, interrupted = false) => finish(() => {
    if (interrupted) handlers.onInterrupted?.();
    handlers.onError(text, saved);
  });

  const token = localStorage.getItem('access_token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/conversations/${encodeURIComponent(id)}/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...turnBody(message, reference),
        ...(preferredFast() && { fast_mode: true }),
      }),
      signal,
    });
  } catch {
    fail('서버에 연결하지 못했어요. 질문이 저장됐는지 확인해 주세요.', false, true);
    return;
  }

  if (signal?.aborted) return;
  if (!response.ok) {
    if (response.status === 401 && localStorage.getItem('access_token') === token) {
      handlers.onAuthExpired?.();
      localStorage.removeItem('access_token');
      localStorage.removeItem('username');
      localStorage.removeItem('user_role');
      window.dispatchEvent(new Event('auth:logout'));
    }
    // FastAPI explains 400s (already answered, turn still running) and lost sources in `detail`;
    // a bare retry runs with the source its question was saved with, so it can lose one too.
    const detail = [400, 403, 404, 409, 410, 422].includes(response.status)
      ? await response.json().then(
        (body: { detail?: unknown }) => (typeof body?.detail === 'string' ? body.detail : null),
        () => null,
      )
      : null;
    if (response.status === 404) handlers.onSourceGone?.();
    if (reference && [403, 404, 409, 410, 422].includes(response.status)) handlers.onSourceRejected?.();
    const interrupted = (response.status === 400 && message === null) || response.status >= 500;
    fail(detail || HTTP_ERROR[response.status] || `응답을 받지 못했어요 (HTTP ${response.status}).`, false, interrupted);
    return;
  }

  const reader = response.body?.getReader();
  if (!reader) {
    fail('응답 본문이 비어 있어요. 저장된 답변을 확인해 주세요.', true, true);
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';
  const handleLine = (line: string) => {
    if (finished || signal?.aborted) return;
    if (line.startsWith(': turn ')) {
      const [, , seq, turnId] = line.trim().split(/\s+/);
      if (turnId && Number.isSafeInteger(Number(seq)) && Number(seq) > 0) handlers.onAccepted?.(turnId, Number(seq));
      return;
    }
    // ": keepalive" comments and blank separators carry nothing.
    if (!line.startsWith('data:')) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(line.slice(5).trim());
    } catch {
      return;
    }
    if (data.stopped === true && handlers.onStopped) finish(handlers.onStopped);
    else if (typeof data.error === 'string') fail(data.error);
    else if (data.done && typeof data.done === 'object') finish(() => handlers.onDone(data.done as TurnDoneEvent));
    else if (data.block && typeof data.block === 'object') handlers.onBlock(data.block as TurnBlock);
    else if (data.fit && typeof data.fit === 'object') {
      const { query_hash, summary_paper_indices, fit_requirements, fit_verdicts } = data.fit as SearchResultsBlock;
      handlers.onFit?.({ query_hash, summary_paper_indices, fit_requirements, fit_verdicts });
    }
    else if (typeof data.delta === 'string') handlers.onDelta(data.delta);
    else if (typeof data.status === 'string') handlers.onStatus(data as unknown as TurnStatusEvent);
  };

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(handleLine);
    }
    if (buffer) handleLine(buffer);
  } catch {
    fail('연결이 끊겼어요. 서버에 저장된 답변을 확인해 주세요.', true, true);
    return;
  } finally {
    reader.releaseLock();
  }
  fail('연결이 끊겼어요. 서버에 저장된 답변을 확인해 주세요.', true, true);
};
