import { useCallback, useEffect, useRef, useState } from 'react';
import { draftRecovery } from '../utils/restoreComposerDraft';
import { fetchConversation, stopTurn, streamTurn } from '../api/conversations';
import type { Conversation, ConversationTurn, ResearchRef } from '../types';

/** A turn as the page shows it: server fields plus what only this tab knows. */
export interface ViewTurn extends ConversationTurn {
  /** Why the live run failed, in the reader's words. */
  error?: string;
  /** The reader pressed stop. */
  stopped?: boolean;
  /** The question this failed run sent but the server never stored; retry re-sends it. */
  retryMessage?: string;
  retryRef?: ResearchRef;
  sourceRejected?: boolean;
  /** The connection ended without a final answer. Check the server before sending again. */
  needsReconciliation?: boolean;
  /** The source of this question was deleted or expired, so a retry would fail the same way. */
  sourceGone?: boolean;
  /** Live only: a status event arrived, so the turn shows a status line. */
  statusSeen?: boolean;
  /** Local only, never replay a follow-up from a saved conversation. */
  liveSearch?: boolean;
  /** Live only: length of the lead, the text streamed before the first status or block (frozen then). */
  leadLength?: number;
}

export interface ConversationState {
  conversation: Conversation | null;
  turns: ViewTurn[];
  loadError: string | null;
  streaming: boolean;
  isStopping: boolean;
  isReconciling: boolean;
  /** Latest status line of the running turn. */
  liveStatus: string | null;
  send: (message: string, reference?: ResearchRef) => void;
  stop: () => void;
  retry: () => void;
  reload: () => void;
  rename: (title: string) => void;
}

const LIVE_ID = 'live';

// Text streamed before the first status or block is the lead (possibly empty).
const leadOf = (turn: ViewTurn): number => turn.content.length;

const localTurn = (role: ViewTurn['role'], content: string, seq: number): ViewTurn => ({
  id: role === 'assistant' ? LIVE_ID : `local-${seq}`,
  seq,
  role,
  content,
  blocks: [],
  intent: null,
  status: role === 'assistant' ? 'running' : 'done',
  created_at: new Date().toISOString(),
});

function sameSource(turn: ConversationTurn, ref?: ResearchRef) {
  const saved = turn.blocks.find(block => block.type === 'research_ref');
  if (!saved || !ref) return !saved && !ref;
  return saved.kind === ref.kind && saved.id === ref.id && !!saved.search === !!ref.search && saved.search_seq === ref.search_seq
    && JSON.stringify(saved.paper_indices) === JSON.stringify(ref.paper_indices);
}

/** Preserve already rendered content while a disconnected answer is still being generated. */
function restoreTurns(fresh: ConversationTurn[], previous: ViewTurn[]): ViewTurn[] {
  const partial = previous.at(-1);
  if (!partial) return fresh;
  return fresh.map(turn => turn.status === 'running' && turn.id === partial.id
    ? { ...turn, content: partial.content, blocks: partial.blocks } : turn);
}

/**
 * Loads a conversation and runs its turns over SSE. Mount with a `key` per
 * conversation id: the hook never resets itself when `id` changes.
 */
export function useConversation(id: string, runOnLoad: boolean): ConversationState {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [turns, setTurns] = useState<ViewTurn[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isReconciling, setIsReconciling] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  const reconcileRef = useRef<AbortController | null>(null);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  // A name the user chose during an answer outranks the one that answer suggests.
  const renamed = useRef(false);
  const streamRef = useRef<AbortController | null>(null);
  // One-shot: consumed by the first load that lands. A later re-run of the load
  // effect (fast refresh, reload) must never post a second bare run.
  const pendingRunRef = useRef(runOnLoad);

  const patchLive = useCallback((patch: (turn: ViewTurn) => ViewTurn) => {
    setTurns(prev => prev.map(turn => (turn.id === LIVE_ID ? patch(turn) : turn)));
  }, []);

  const run = useCallback((message: string | null, reference?: ResearchRef) => {
    if (streamRef.current || reconcileRef.current) return;
    const controller = new AbortController();
    streamRef.current = controller;
    const restoreDraft = message ? draftRecovery(message, reference, true) : undefined;
    let assistantId: string | undefined;
    let stopRequested = false;
    let interrupted = false;
    let sourceRejected = false;
    setStreaming(true);
    setLiveStatus(null);
    setTurns(prev => {
      const seq = (prev.at(-1)?.seq ?? 0) + 1;
      // A bare re-run replaces the failed answer it retries.
      const next = message === null
        ? prev.filter((turn, index) => !(index === prev.length - 1 && turn.role === 'assistant' && turn.status === 'error'))
        : [...prev, localTurn('user', message, seq)];
      return [...next, localTurn('assistant', '', message === null ? seq : seq + 1)];
    });
    const settle = () => {
      if (streamRef.current !== controller) return;
      streamRef.current = null;
      stopRef.current = null;
      setIsStopping(false);
      setStreaming(false);
      setLiveStatus(null);
    };
    const stopped = () => {
      if (controller.signal.aborted || streamRef.current !== controller) return;
      controller.abort();
      patchLive(turn => ({ ...turn, id: assistantId || `stopped-${turn.seq}`, status: 'error', stopped: true }));
      settle();
    };
    const cancelOnServer = async () => {
      // A fast click can arrive before the first SSE comment identifies the answer.
      if (!assistantId) return;
      try {
        const result = await stopTurn(id, assistantId);
        if (result.ok) stopped();
        else throw new Error('Stop was not acknowledged');
      } catch {
        if (controller.signal.aborted || streamRef.current !== controller) return;
        controller.abort();
        patchLive(turn => ({
          ...turn, id: assistantId!, status: 'error', needsReconciliation: true,
          error: '중단 여부를 확인하지 못했어요. 서버의 답변 상태를 확인해 주세요.',
        }));
        settle();
      }
    };
    stopRef.current = () => {
      if (stopRequested) return;
      stopRequested = true;
      setIsStopping(true);
      void cancelOnServer();
    };
    void streamTurn(id, message, {
      onAccepted: (turnId, seq) => {
        assistantId = turnId;
        patchLive(turn => ({ ...turn, seq }));
        if (stopRequested) void cancelOnServer();
      },
      onAuthExpired: restoreDraft,
      onSourceRejected: () => { sourceRejected = true; },
      onStopped: stopped,
      onInterrupted: () => { interrupted = true; },
      onStatus: event => {
        setLiveStatus(event.status);
        patchLive(turn => ({ ...turn, statusSeen: true, leadLength: turn.leadLength ?? leadOf(turn) }));
      },
      onBlock: block => patchLive(turn => ({
        ...turn, blocks: [...turn.blocks, block], leadLength: turn.leadLength ?? leadOf(turn),
        ...(block.type === 'search_results' && block.allow_graph_followup && !reference
          ? { liveSearch: true } : {}),
      })),
      onFit: fit => patchLive(turn => ({
        ...turn,
        blocks: turn.blocks.map(block => block.type === 'search_results' && block.query_hash === fit.query_hash
          ? { ...block, ...fit } : block),
      })),
      onDelta: text => patchLive(turn => ({ ...turn, content: turn.content + text })),
      onDone: done => {
        if (done.title && !renamed.current) setConversation(current => (current ? { ...current, title: done.title! } : current));
        patchLive(turn => ({ ...turn, id: done.turn_id || `done-${turn.seq}`, intent: done.intent, status: 'done' }));
        settle();
      },
      onSourceGone: () => patchLive(turn => ({ ...turn, sourceGone: true })),
      onError: (text, saved) => {
        const retryMessage = (!saved || (interrupted && !assistantId)) && message !== null ? message : undefined;
        patchLive(turn => ({
          ...turn, id: assistantId || `error-${turn.seq}`, status: 'error', error: text,
          retryMessage, retryRef: reference, sourceRejected, needsReconciliation: interrupted,
        }));
        settle();
      },
    }, controller.signal, ...(reference ? [reference] as const : [] as const));
  }, [id, patchLive]);

  useEffect(() => {
    const controller = new AbortController();
    fetchConversation(id, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setConversation(data);
        setLoadError(null);
        // A refetch during a live stream would drop the turn being written.
        if (streamRef.current) return;
        setTurns(previous => restoreTurns(data.turns ?? [], previous));
        if (pendingRunRef.current) {
          pendingRunRef.current = false;
          if (data.turns?.at(-1)?.role === 'user') run(null);
        }
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        const status = (error as { response?: { status?: number } })?.response?.status;
        setLoadError(status === 404 ? '대화를 찾을 수 없어요. 삭제됐거나 다른 계정의 대화일 수 있어요.' : '대화를 불러오지 못했어요.');
      });
    return () => controller.abort();
  }, [id, loadKey, run]);

  // Leaving the page drops the stream; the server still finishes and saves the turn.
  useEffect(() => () => {
    streamRef.current?.abort();
    reconcileRef.current?.abort();
  }, []);

  const send = useCallback((message: string, reference?: ResearchRef) => {
    const trimmed = message.trim();
    if (trimmed && !streamRef.current) run(trimmed, reference);
  }, [run]);

  const stop = useCallback(() => stopRef.current?.(), []);

  const reconcile = useCallback(async (failed: ViewTurn) => {
    const controller = new AbortController();
    reconcileRef.current = controller;
    setIsReconciling(true);
    try {
      const data = await fetchConversation(id, controller.signal);
      if (controller.signal.aborted) return;
      setConversation(data);
      const latest = data.turns.at(-1);
      // A connection can fail before we even receive the SSE headers. Keep the
      // local question if the server never received it. A second, explicit click
      // can then re-send that exact question and source.
      if (failed.retryMessage && !data.turns.some(turn =>
        turn.role === 'user' && turn.seq === failed.seq - 1 && turn.content === failed.retryMessage
        && sameSource(turn, failed.retryRef))) {
        setTurns([...data.turns, localTurn('user', failed.retryMessage, (latest?.seq ?? 0) + 1), {
          ...failed, seq: (latest?.seq ?? 0) + 2, needsReconciliation: false,
          error: '질문이 저장되지 않았어요. 다시 시도하면 같은 질문을 보냅니다.',
        }]);
        return;
      }
      setTurns(previous => restoreTurns(data.turns, previous));
    } catch {
      if (!controller.signal.aborted) {
        setTurns(prev => prev.map(turn => turn === failed
          ? { ...turn, error: '답변 상태를 확인하지 못했어요. 연결 후 다시 확인해 주세요.' } : turn));
      }
    } finally {
      if (reconcileRef.current === controller) {
        reconcileRef.current = null;
        if (!controller.signal.aborted) setIsReconciling(false);
      }
    }
  }, [id]);

  const retry = useCallback(() => {
    if (streamRef.current || reconcileRef.current) return;
    const last = turns.at(-1);
    if (!last || (last.role === 'assistant' && last.status !== 'error')) return;
    if (last.needsReconciliation) {
      void reconcile(last);
      return;
    }
    const retryMessage = last.retryMessage;
    if (retryMessage === undefined) {
      // The server uses the stored source; ours only names what is gone if that fails.
      const document = last?.blocks.find(block => block.type === 'document_ref');
      run(null, last?.retryRef ?? (document && { kind: 'document', id: document.id }));
      return;
    }
    // Drop the unsaved question and its error; run() adds the question back.
    setTurns(prev => prev.slice(0, -2));
    run(retryMessage, last.retryRef);
  }, [reconcile, run, turns]);

  const reload = useCallback(() => setLoadKey(key => key + 1), []);

  const rename = useCallback((title: string) => {
    renamed.current = true;
    setConversation(current => (current ? { ...current, title } : current));
  }, []);

  return { conversation, turns, loadError, streaming, isStopping, isReconciling, liveStatus, send, stop, retry, reload, rename };
}
