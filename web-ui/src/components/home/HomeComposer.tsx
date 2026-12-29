import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react';
import type { Paper, ResearchSource } from '../../types';
import ResearchSourcePicker from './ResearchSourcePicker';
import './ResearchHome.css';

export interface ReplyComposerHandle {
  restore: (text: string, source?: ResearchSource) => boolean;
  appendNumber: (rank: number, question?: string) => void;
}

interface HomeComposerProps {
  replyRef?: Ref<ReplyComposerHandle>;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  replyPapers?: Paper[];
  replySearchSeq?: number;
  stopping?: boolean;
  /** Per-account, per-surface draft persistence. */
  draftKey?: string;
  initialQuery: string;
  initialReference?: ResearchSource;
  onSearch: (query: string, reference?: ResearchSource) => void;
  guidanceMessage: string | null;
  guidanceSticky: boolean;
  onQueryChange: () => void;
  /** Focus the box on mount (the parent remounts it for "새 검색"). */
  autoFocus?: boolean;
  /** The conversation composer clears its draft on send. */
  variant?: 'home' | 'reply';
  /** A turn is running: sending is disabled and, with onStop, a stop button shows. */
  busy?: boolean;
  onStop?: () => void;
  /** Signed-out home: the button reads "무료로 물어보기". */
  guest?: boolean;
  /** Replaces the default placeholder (the guest home shows a sample question). */
  placeholder?: string;
}
const currentUsername = (): string => {
  try {
    return typeof localStorage.getItem === 'function' ? localStorage.getItem('username') || 'guest' : 'guest';
  } catch { return 'guest'; }
};

const mentionedRanks = (text: string) =>
  [...new Set(Array.from(text.matchAll(/(?<!\d)(\d{1,2})\s*번(?!째|호)/g), match => Number(match[1])))];

function comparison(source: ResearchSource, seq: number | undefined, ranks: number[]): ResearchSource {
  const { kind, id, title } = source;
  if (!seq || !ranks.length) return { kind, id, title };
  return { kind, id, title, search_seq: seq, paper_indices: ranks };
}

/** The home's search box, shaped like a composer: Enter submits, Shift+Enter breaks a line. */
function HomeComposer({
  initialQuery,
  initialReference,
  onSearch,
  guidanceMessage,
  guidanceSticky,
  onQueryChange,
  autoFocus = false,
  variant = 'home',
  busy = false,
  onStop,
  guest = false,
  placeholder: placeholderOverride,
  replyRef,
  replyPapers,
  replySearchSeq,
  stopping = false,
  draftKey,
  inputRef,
}: HomeComposerProps) {
  const reply = variant === 'reply';
  // The accessible name stays short; the placeholder invites a natural question.
  const label = reply ? '이어서 물어보세요' : '논문 검색';
  const placeholder = placeholderOverride
    ?? (reply ? (replyPapers?.length ? '논문 번호나 질문을 입력하세요' : '이어서 물어보세요') : '궁금한 주제나 질문을 편하게 적어 주세요');
  const storageKey = draftKey
    ? `jh.composerDraft:${draftKey}`
    : reply && typeof window !== 'undefined'
      ? `jh.composerDraft:reply:${currentUsername()}:${window.location.pathname}`
      : null;
  const [query, setQuery] = useState(() => {
    if (!storageKey) return initialQuery;
    try { return sessionStorage.getItem(storageKey) ?? initialQuery; } catch { return initialQuery; }
  });
  const [pickSource, setPickSource] = useState(false);
  const [reference, setReference] = useState<ResearchSource | undefined>(() => {
    if (guest) return undefined;
    if (initialReference && query === initialQuery) return initialReference;
    if (!storageKey || !query) return undefined;
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey + ':source') || 'null');
      if ((saved?.kind === 'bookmark' || saved?.kind === 'review') && typeof saved.id === 'string'
        && typeof saved.title === 'string') return saved;
    } catch { /* Unavailable or malformed drafts must not select a different record. */ }
    return undefined;
  });
  const [offered, setOffered] = useState(() =>
    !guest && initialReference && query !== initialQuery ? initialReference : undefined);
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = inputRef ?? internalRef;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const paperDialogRef = useRef<HTMLDialogElement | null>(null);
  const [pdf, setPdf] = useState<{ name: string; url: string } | null>(null);
  const [pdfError, setPdfError] = useState('');
  // Preview explicit N번 mentions only. The server resolves ranges, pronouns and intent.
  const mentions = replyPapers?.length ? mentionedRanks(query) : [];
  const chosen = reference?.paper_indices ?? [];
  const stale = chosen.length > 0 && (reference?.search_seq !== replySearchSeq
    || chosen.some(rank => !replyPapers?.[rank - 1]));
  const overflow = chosen.length > 8;
  const length = Array.from(query.trim()).length;
  const tooLong = length > 2000;
  function appendNumber(rank: number, question?: string) {
    const addition = question || `${rank}번 `;
    setQuery(current => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${addition}`);
    // Only the two numbers in a generated comparison, never numbers in its description.
    const pair = question?.match(/^(\d+)번과 (\d+)번/);
    const ranks = pair ? [rank, Number(pair[2])] : [rank];
    if (replySearchSeq && !stale) {
      setReference(current => current && comparison(current, replySearchSeq,
        [...new Set([...(current.paper_indices ?? []), ...ranks])]));
    }
    // A mobile materials dialog must close before the textarea can take focus.
    requestAnimationFrame(() => {
      const box = textareaRef.current;
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    });
  }

  useImperativeHandle(replyRef, () => ({
    appendNumber,
    restore(text, source) {
      if (query.trim() || reference) return false;
      setQuery(text);
      setReference(source);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return true;
    },
  }));

  useEffect(() => {
    const box = textareaRef.current;
    if (!autoFocus || !box) return;
    box.focus();
    // A prefilled question is for editing: put the caret after it.
    box.setSelectionRange(box.value.length, box.value.length);
  }, [autoFocus, textareaRef]);

  useEffect(() => {
    if (!storageKey) return;
    try {
      if (query) sessionStorage.setItem(storageKey, query);
      else sessionStorage.removeItem(storageKey);
      if (query && reference) sessionStorage.setItem(storageKey + ':source', JSON.stringify(reference));
      else sessionStorage.removeItem(storageKey + ':source');
    } catch { /* Session storage can be unavailable; the in-memory draft still works. */ }
  }, [query, storageKey, reference]);

  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf.url); }, [pdf]);

  useEffect(() => {
    const focusOnSlash = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (event.key === '/' && !target?.isContentEditable
        && !target?.closest('input, textarea, select, dialog, [role="dialog"], [aria-modal="true"]')
        && !document.querySelector('dialog[open], [aria-modal="true"]')) {
        event.preventDefault();
        textareaRef.current?.focus();
      }
    };
    document.addEventListener('keydown', focusOnSlash);
    return () => document.removeEventListener('keydown', focusOnSlash);
  }, [textareaRef]);

  const submit = () => {
    const trimmed = query.trim();
    if (!trimmed || busy || stale || overflow || tooLong) return;
    if (reference) onSearch(trimmed, reference);
    else onSearch(trimmed);
    if (reply) {
      setQuery('');
      setReference(undefined);
      setOffered(undefined);
    }
    if (!guest && storageKey) {
      try {
        sessionStorage.removeItem(storageKey);
        sessionStorage.removeItem(storageKey + ':source');
      } catch { /* The in-memory text still works. */ }
    }
  };

  const openPdf = async (file: File | undefined) => {
    if (!file) return;
    setPdfError('');
    try {
      if (!(await file.slice(0, 5).text()).startsWith('%PDF-')) {
        setPdfError('PDF 파일을 확인해 주세요. 작성한 질문은 그대로 유지됩니다.');
        return;
      }
      const dialog = dialogRef.current;
      if (!dialog) return;
      const url = URL.createObjectURL(file.slice(0, file.size, 'application/pdf'));
      setPdf({ name: file.name, url });
      if (dialog.showModal) dialog.showModal();
      else dialog.open = true;
    } catch {
      setPdf(null);
      setPdfError('파일을 열 수 없습니다. 다른 PDF를 선택해 주세요.');
    }
  };
  const closePdf = () => {
    dialogRef.current?.close?.();
    setPdf(null);
  };
  const closePaperPicker = () => {
    const dialog = paperDialogRef.current;
    if (dialog && typeof dialog.close === 'function') dialog.close();
    else if (dialog) dialog.open = false;
  };

  return (
    <form
      className="home-composer"
      onSubmit={(event) => { event.preventDefault(); submit(); }}
    >
      {reference && (
        <div className="research-source" role="group" aria-label="이번 질문의 근거">
          <b>{reference.kind === 'review' ? '딥리뷰' : '저장 자료'}</b>
          <span title={reference.title}>{reference.title}</span>
          <button type="button" aria-label="참조 자료 변경" onClick={() => setPickSource(true)}>변경</button>
          <button type="button" aria-label="참조 자료 해제" onClick={() => setReference(undefined)}>×</button>
        </div>
      )}
      {pickSource && <ResearchSourcePicker close={() => setPickSource(false)} choose={next => {
        if (reference && query === initialQuery) {
          setQuery(next.kind === 'review'
            ? `「${next.title}」 리뷰의 핵심 내용과 한계를 근거와 함께 설명해 줘.`
            : `북마크 "${next.title}"의 핵심 내용과 한계를 근거와 함께 설명해 줘.`);
        }
        setReference(next);
        setOffered(undefined);
        setPickSource(false);
      }} />}
      {offered && (
        <div className="research-source is-offer">
          <span>작성 중인 질문을 유지했어요. {offered.title}</span>
          <button type="button" onClick={() => { setReference(offered); setOffered(undefined); }}>이 자료 적용</button>
          <button type="button" aria-label="자료 제안 닫기" onClick={() => setOffered(undefined)}>×</button>
        </div>
      )}
      {reference && stale && (
        <div className="research-source is-offer" role="alert">
          <span>검색 결과가 바뀌었어요. 비교할 논문을 다시 선택해 주세요.</span>
          <button type="button" onClick={() => setReference(comparison(reference, undefined, []))}>비교 논문 해제</button>
        </div>
      )}
      {reference && !stale && replyPapers && replySearchSeq && mentions.length > 0 && (
        <div className="conv-comparison" id="conv-mentions" aria-live="polite">
          <span>{overflow ? '비교 논문을 8편 이내로 줄여 주세요.' : chosen.length
            ? `함께 비교할 논문 ${chosen.length}편` : '현재 저장 자료만 사용해요. 함께 비교할 논문을 추가하세요.'}</span>
          {mentions.map(rank => {
            const picked = chosen.includes(rank);
            const paper = replyPapers[rank - 1];
            return <div key={rank}>
              <strong>{rank}번</strong>
              <span title={paper?.title}>{paper?.title ?? '최근 검색에 없는 번호예요'}</span>
              {paper && <button type="button" aria-label={`${rank}번 비교${picked ? '에서 제외' : '에 추가'}`}
                disabled={!picked && chosen.length >= 8}
                onClick={() => setReference(comparison(reference, replySearchSeq,
                  picked ? chosen.filter(n => n !== rank) : [...chosen, rank]))}>
                {picked ? '제외' : '비교에 추가'}
              </button>}
            </div>;
          })}
        </div>
      )}
      {!reference && replyPapers && mentions.length > 0 && (
        <div className="conv-mentions" aria-live="polite" id="conv-mentions">
          {mentions.slice(0, 2).map(rank => (
            <div key={rank} title={replyPapers[rank - 1]?.title}>
              <strong>{rank}번</strong> {replyPapers[rank - 1]?.title ?? `최근 검색에 없는 번호예요 (1~${replyPapers.length}번)`}
            </div>
          ))}
          {mentions.length > 2 && <span>외 {mentions.length - 2}개 번호</span>}
        </div>
      )}
      <label htmlFor="home-query" className="home-sr-only">{label}</label>
      <textarea
        id="home-query"
        aria-describedby={(!reference || (replySearchSeq && !stale)) && mentions.length > 0 ? 'conv-mentions' : undefined}
        ref={textareaRef}
        rows={1}
        value={query}
        placeholder={placeholder}
        onChange={(event) => {
          const text = event.target.value;
          setQuery(text);
          if (reference && chosen.length) {
            const remaining = mentionedRanks(text);
            setReference(comparison(reference, reference.search_seq, chosen.filter(rank => remaining.includes(rank))));
          }
          if (guidanceMessage) onQueryChange();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      {length >= 1800 && <div role="status" className="home-composer-error">
        {tooLong ? `질문은 2,000자까지 보낼 수 있어요. ${length - 2000}자를 줄여 주세요.` : `${length} / 2,000자`}
      </div>}
      <div className="home-composer-row">
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden onChange={event => {
          void openPdf(event.target.files?.[0]);
          event.target.value = '';
        }} />
        <button type="button" className="home-attach" onClick={() => fileRef.current?.click()}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <path d="M4 1.75h5.25L12.5 5v9.25H4z M9 1.75V5.25h3.5 M6 8.5h4M6 11h4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            PDF 열기
        </button>
        {replyPapers && replyPapers.length > 0 && (
          <button type="button" className="home-attach" onClick={() => {
            const dialog = paperDialogRef.current;
            if (dialog?.showModal) dialog.showModal();
            else if (dialog) dialog.open = true;
          }}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <path d="M3 3h10v10H3zM8 5v6M5 8h6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
            논문 넣기
          </button>
        )}
        {reply && !reference && !busy && (
          <button type="button" className="home-attach" onClick={() => setPickSource(true)}>저장 자료</button>
        )}
        {busy && onStop ? (
          <button type="button" className="home-send" onClick={onStop} disabled={stopping}>
            {stopping ? '중단 요청 중' : '중단'}
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" />
            </svg>
          </button>
        ) : (
          <button
            type="submit"
            className="home-send"
            aria-label={reply ? '보내기' : guest ? undefined : reference ? '선택한 자료로 질문 보내기' : '논문 검색'}
            disabled={!query.trim() || busy || stale || overflow || tooLong}
          >
            {!reply && (guest ? '무료로 물어보기' : reference ? '질문 보내기' : '검색')}
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <path d="M3 8h9.5M9 4.5 12.5 8 9 11.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
      {guidanceMessage && (
        <div className={`search-guidance${guidanceSticky ? ' search-guidance--sticky' : ''}`}>
          {guidanceMessage}
        </div>
      )}
      {pdfError && <p className="home-composer-error" role="alert">{pdfError}</p>}
      <dialog className="home-pdf-preview" ref={dialogRef} aria-label="로컬 PDF 미리보기"
        onClose={() => setPdf(null)}>
        <header>
          <strong>{pdf?.name ?? 'PDF 미리보기'}</strong>
          {pdf && <a href={pdf.url} target="_blank" rel="noopener noreferrer">새 탭에서 열기</a>}
          <button type="button" aria-label="PDF 미리보기 닫기" onClick={closePdf}>×</button>
        </header>
        {pdf && <iframe src={pdf.url} title={`${pdf.name} 미리보기`} />}
      </dialog>
      {replyPapers && replyPapers.length > 0 && (
        <dialog className="home-paper-picker" ref={paperDialogRef} aria-label="질문에 넣을 논문 선택">
          <header><strong>질문에 넣을 논문</strong>
            <button type="button" aria-label="논문 선택 닫기" onClick={() => paperDialogRef.current?.close()}>×</button>
          </header>
          <div>
            {replyPapers.map((paper, index) => (
              <button type="button" key={String(paper.result_key ?? paper.doc_id)}
                onClick={() => {
                  closePaperPicker();
                  appendNumber(index + 1);
                }}>
                <strong>{index + 1}번</strong><span>{paper.title}</span>
              </button>
            ))}
          </div>
        </dialog>
      )}
    </form>
  );
}

export default HomeComposer;
