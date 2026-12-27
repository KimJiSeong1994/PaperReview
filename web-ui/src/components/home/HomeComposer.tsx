import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Link } from 'react-router-dom';
import type { Paper } from '../../types';

export interface ReplyComposerHandle {
  appendNumber: (rank: number, question?: string) => void;
}

interface HomeComposerProps {
  replyRef?: Ref<ReplyComposerHandle>;
  replyPapers?: Paper[];
  initialQuery: string;
  onSearch: (query: string) => void;
  guidanceMessage: string | null;
  guidanceSticky: boolean;
  onQueryChange: () => void;
  /** Focus the box on mount (the parent remounts it for "새 검색"). */
  autoFocus?: boolean;
  /** 'reply' is the conversation page's follow-up box: clears on send, no PDF link. */
  variant?: 'home' | 'reply';
  /** A turn is running: sending is disabled and, with onStop, a stop button shows. */
  busy?: boolean;
  onStop?: () => void;
  /** Signed-out home: the button reads "무료로 물어보기". */
  guest?: boolean;
  /** Replaces the default placeholder (the guest home shows a sample question). */
  placeholder?: string;
}

/** The home's search box, shaped like a composer: Enter submits, Shift+Enter breaks a line. */
function HomeComposer({
  initialQuery,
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
}: HomeComposerProps) {
  const reply = variant === 'reply';
  // The accessible name stays short; the placeholder invites a natural question.
  const label = reply ? '이어서 물어보세요' : '논문 검색';
  const placeholder = placeholderOverride
    ?? (reply ? (replyPapers?.length ? '논문 번호나 질문을 입력하세요' : '이어서 물어보세요') : '궁금한 주제나 질문을 편하게 적어 주세요');
  const [query, setQuery] = useState(initialQuery);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // Preview explicit N번 mentions only. The server resolves ranges, pronouns and intent.
  const mentions = replyPapers?.length
    ? [...new Set(Array.from(query.matchAll(/(?<!\d)(\d{1,2})\s*번(?!째|호)/g), match => Number(match[1])))]
    : [];

  useImperativeHandle(replyRef, () => ({
    appendNumber(rank, question) {
      const addition = question || `${rank}번 `;
      setQuery(current => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${addition}`);
      // A mobile materials dialog must close before the textarea can take focus.
      requestAnimationFrame(() => {
        const box = textareaRef.current;
        box?.focus();
        box?.setSelectionRange(box.value.length, box.value.length);
      });
    },
  }), []);

  useEffect(() => {
    const box = textareaRef.current;
    if (!autoFocus || !box) return;
    box.focus();
    // A prefilled question is for editing: put the caret after it.
    box.setSelectionRange(box.value.length, box.value.length);
  }, [autoFocus]);

  useEffect(() => {
    const focusOnSlash = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (event.key === '/' && !typing && !target?.closest('dialog')) {
        event.preventDefault();
        textareaRef.current?.focus();
      }
    };
    document.addEventListener('keydown', focusOnSlash);
    return () => document.removeEventListener('keydown', focusOnSlash);
  }, []);

  const submit = () => {
    const trimmed = query.trim();
    if (!trimmed || busy) return;
    onSearch(trimmed);
    if (reply) setQuery('');
  };

  return (
    <form
      className="home-composer"
      onSubmit={(event) => { event.preventDefault(); submit(); }}
    >
      {replyPapers && mentions.length > 0 && (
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
        aria-describedby={mentions.length > 0 ? 'conv-mentions' : undefined}
        ref={textareaRef}
        rows={1}
        value={query}
        placeholder={placeholder}
        onChange={(event) => {
          setQuery(event.target.value);
          if (guidanceMessage) onQueryChange();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="home-composer-row">
        {!reply && (
          <Link className="home-attach" to="/paper-viewer">
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <path d="M4 1.75h5.25L12.5 5v9.25H4z M9 1.75V5.25h3.5 M6 8.5h4M6 11h4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            PDF 열기
          </Link>
        )}
        <span className="home-composer-hint" aria-hidden="true"><kbd>Enter</kbd> {reply ? '보내기' : '검색'} · <kbd>Shift</kbd>+<kbd>Enter</kbd> 줄바꿈</span>
        {busy && onStop ? (
          <button type="button" className="home-send" onClick={onStop}>
            중단
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" />
            </svg>
          </button>
        ) : (
          <button
            type="submit"
            className="home-send"
            aria-label={reply ? '보내기' : guest ? undefined : '논문 검색'}
            disabled={!query.trim() || busy}
          >
            {reply ? '보내기' : guest ? '무료로 물어보기' : '검색'}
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
    </form>
  );
}

export default HomeComposer;
