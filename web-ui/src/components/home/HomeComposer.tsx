import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react';
import type { LocalPdfText } from '../../utils/pdfText';
import { createDocument, deleteDocument } from '../../api/documents';
import type { Paper, ResearchSource } from '../../types';
import ResearchSourcePicker from './ResearchSourcePicker';
import { SearchMode } from '../GraphResearch';
import './ResearchHome.css';

export interface ReplyComposerHandle {
  restore: (text: string, source?: ResearchSource) => boolean;
  appendNumber: (rank: number, question?: string, selection?: number[]) => void;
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
  onDraft?: (draft: { query: string; source?: ResearchSource }) => void;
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
  /** Opens the sign-in dialog from the guest's PDF preview. */
  onSignIn?: () => void;
  /** The PDF the latest answer came from; a new `key` attaches it again. */
  pinnedDocument?: { key: number; id: string; title: string };
  /** A PDF the server no longer has; it is detached so the next question does not fail too. */
  goneDocument?: string;
}

const SOURCE_LABEL: Record<ResearchSource['kind'], string> = { review: '딥리뷰', bookmark: '저장 자료', document: '내 PDF', results: '검색 논문' };
const serverDetail = (error: unknown): string | null => {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === 'string' ? detail : null;
};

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
  if (kind === 'results') return { kind, id, title: ranks.map(n => n + '번').join(', '), search_seq: seq, paper_indices: ranks };
  return { kind, id, title, search_seq: seq, paper_indices: ranks };
}

/** The home's search box, shaped like a composer: Enter submits, Shift+Enter breaks a line. */
function HomeComposer({
  initialQuery,
  onDraft,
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
  onSignIn,
  pinnedDocument,
  goneDocument,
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
  const [wholeDraft, setWholeDraft] = useState('');
  const [pickSource, setPickSource] = useState(false);
  const [reference, setReference] = useState<ResearchSource | undefined>(() => {
    if (guest) return undefined;
    if (initialReference && query === initialQuery) return initialReference;
    if (!storageKey) return undefined;
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey + ':source') || 'null');
      if (reply && saved?.kind === 'results' && typeof saved.id === 'string' && typeof saved.title === 'string'
        && Number.isSafeInteger(saved.search_seq) && Array.isArray(saved.paper_indices)
        && saved.paper_indices.length && saved.paper_indices.every(Number.isSafeInteger)) return saved;
      if (['bookmark', 'review', 'document'].includes(saved?.kind) && typeof saved.id === 'string'
        && typeof saved.title === 'string') return saved;
    } catch { /* Unavailable or malformed drafts must not select a different record. */ }
    return undefined;
  });
  const [offered, setOffered] = useState(() =>
    !guest && initialReference && query !== initialQuery ? initialReference : undefined);
  // Attached again after each answer from the PDF, unless the reader chose another source.
  // Detaching it lasts until the next such answer.
  const [seenPin, setSeenPin] = useState<number>();
  if (pinnedDocument && pinnedDocument.key !== seenPin) {
    setSeenPin(pinnedDocument.key);
    if (!reference) setReference({ kind: 'document', id: pinnedDocument.id, title: pinnedDocument.title });
  } else if (pinnedDocument?.title && reference?.id === pinnedDocument.id && !reference.title) {
    setReference({ ...reference, title: pinnedDocument.title });
  }
  // The question set aside while the box holds the related-paper search.
  const [heldQuestion, setHeldQuestion] = useState(() => {
    if (!storageKey || !reference?.search) return '';
    try { return sessionStorage.getItem(storageKey + ':question') || ''; } catch { return ''; }
  });
  useEffect(() => { onDraft?.({ query, source: reference }); }, [onDraft, query, reference]);
  // Every way out of the related-paper search takes its text, which names the PDF, out of the box.
  const changeReference = (next: ResearchSource | undefined) => {
    if (reference?.search && !next?.search) setQuery(heldQuestion);
    setReference(next);
  };
  const [deletedDocument, setDeletedDocument] = useState<string>();
  if (reference?.kind === 'document' && [goneDocument, deletedDocument].includes(reference.id)) changeReference(undefined);
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = inputRef ?? internalRef;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const paperDialogRef = useRef<HTMLDialogElement | null>(null);
  const [pdf, setPdf] = useState<{ file: File; url: string } | null>(null);
  const [pdfError, setPdfError] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [prepared, setPrepared] = useState<LocalPdfText>();
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState('');
  // The file being attached; closing the preview abandons it.
  const attachingRef = useRef<File | null>(null);
  // Preview explicit N번 mentions only. The server resolves ranges, pronouns and intent.
  const mentions = replyPapers?.length && !reference?.search ? mentionedRanks(query) : [];
  const chosen = reference?.paper_indices ?? [];
  const stale = chosen.length > 0 && (reference?.search_seq !== replySearchSeq
    || chosen.some(rank => !replyPapers?.[rank - 1]));
  const overflow = chosen.length > 8;
  const length = Array.from(query.trim()).length;
  const tooLong = length > 2000;
  const comparisonText = query.replace(/“[^”]*”|‘[^’]*’|"[^"]*"|「[^」]*」/g, '');
  const needsDecision = reference && replySearchSeq && !reference.search &&
    /비교|대조|차이|대비|다르|달라|다른|\b(?:vs|compare|contrast|difference)\b/i.test(comparisonText)
    && mentionedRanks(comparisonText).some(rank => !chosen.includes(rank));
  function appendNumber(rank: number, question?: string, selection?: number[]) {
    if (rank === 0 && question && (reference || query.trim())) {
      setWholeDraft(question);
      return;
    }
    if (reference?.search) {
      setPdfError('논문을 비교하려면 먼저 PDF로 질문으로 돌아가 주세요.');
      return;
    }
    const addition = question || `${rank}번 `;
    setQuery(current => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${addition}`);
    // Only the two numbers in a generated comparison, never numbers in its description.
    const pair = question?.match(/^(\d+)번과 (\d+)번/);
    const ranks = selection ?? (pair ? [rank, Number(pair[2])] : [rank]);
    if (rank > 0 && replySearchSeq && !stale) {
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
      const sameDocument = reference?.kind === 'document' && !reference.search &&
        source?.kind === 'document' && source.id === reference.id;
      if (query.trim() || (reference && !sameDocument)) return false;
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
      if (reference?.search && heldQuestion) sessionStorage.setItem(storageKey + ':question', heldQuestion);
      else sessionStorage.removeItem(storageKey + ':question');
      if ((query || reference?.search) && reference) sessionStorage.setItem(storageKey + ':source', JSON.stringify(reference));
      else sessionStorage.removeItem(storageKey + ':source');
    } catch { /* Session storage can be unavailable; the in-memory draft still works. */ }
  }, [query, storageKey, reference, heldQuestion]);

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

  const submit = (selectedOnly = false) => {
    if (wholeDraft || (needsDecision && !selectedOnly)) return;
    const trimmed = query.trim();
    if (!trimmed || busy || stale || overflow || tooLong) return;
    if (reference) onSearch(trimmed, reference);
    else onSearch(trimmed);
    if (reply) {
      setQuery('');
      // A PDF stays for the follow-up questions; its related-paper search was one message.
      if (reference?.kind !== 'document' || reference.search) setReference(undefined);
      else if (chosen.length) setReference(comparison(reference, undefined, []));
      setOffered(undefined);
    }
    if (!guest && storageKey) {
      try {
        sessionStorage.removeItem(storageKey);
        sessionStorage.removeItem(storageKey + ':source');
        sessionStorage.removeItem(storageKey + ':question');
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
      setAttachError('');
      setPdf({ file, url });
      if (dialog.showModal) dialog.showModal();
      else dialog.open = true;
    } catch {
      setPdf(null);
      setPdfError('파일을 열 수 없습니다. 다른 PDF를 선택해 주세요.');
    }
  };
  const pdfClosed = () => {
    attachingRef.current = null;
    setAttaching(false);
    setPdf(null);
    setPrepared(undefined);
    setPageIndex(0);
  };
  const closePdf = () => {
    dialogRef.current?.close?.();
    pdfClosed();
  };
  const attachPdf = async () => {
    const file = pdf?.file;
    if (!file || attachingRef.current) return;
    attachingRef.current = file;
    setAttaching(true);
    setAttachError('');
    try {
      if (!prepared) {
        const { readLocalPdf } = await import('../../utils/pdfText');
        const text = await readLocalPdf(file);
        if (attachingRef.current !== file) return;
        setPrepared({ ...text, title: text.title.slice(0, 300) });
        attachingRef.current = null;
        setAttaching(false);
        return;
      }
      const saved = await createDocument({ ...prepared, title: prepared.title.trim() });
      if (attachingRef.current !== file) {
        void deleteDocument(saved.id).catch(() => setPdfError('취소한 PDF의 본문을 지우지 못했어요. \'내 자료\'에서 삭제해 주세요.'));
        return;
      }
      changeReference({ kind: 'document', id: saved.id, title: saved.title });
      setOffered(undefined);
      closePdf();
      textareaRef.current?.focus();
    } catch (error) {
      if (attachingRef.current !== file) return;
      attachingRef.current = null;
      setAttaching(false);
      setAttachError((error as Error)?.name === 'PdfTextError' ? (error as Error).message
        : serverDetail(error) ?? 'PDF 본문을 보내지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  };
  const toggleRelatedSearch = () => {
    if (!reference) return;
    setPdfError('');
    if (reference.search) {
      changeReference({ ...reference, search: undefined });
    } else {
      setHeldQuestion(query);
      setQuery(`「${reference.title}」 관련 논문 찾아줘`);
      setReference({ kind: reference.kind, id: reference.id, title: reference.title, search: true });
    }
    textareaRef.current?.focus();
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
      {wholeDraft && <div className="compare-replace" role="group" aria-label="전체 결과 질문으로 전환">
        <span>전체 검색 결과를 검토하려면 현재 질문과 선택 자료를 새 초안으로 교체해야 해요.</span>
        <button type="button" onClick={() => {
          setReference(undefined);
          setHeldQuestion('');
          setQuery(wholeDraft);
          setWholeDraft('');
          textareaRef.current?.focus();
        }}>전체 결과 질문으로 교체</button>
        <button type="button" onClick={() => setWholeDraft('')}>취소</button>
      </div>}
      {reference && (
        <div className="research-source" role="group" aria-label="이번 질문의 근거">
          <b>{reference.search ? '관련 논문 검색' : SOURCE_LABEL[reference.kind]}</b>
          <span title={reference.title}>{reference.search ? '아래 검색어가 외부 학술 검색에 쓰여요.' : reference.title || '첨부한 PDF'}</span>
          {/* The search uses the title, which is unknown until an answer names its source. */}
          {reference.kind === 'document' && reference.title && (
            <button type="button" onClick={toggleRelatedSearch}>{reference.search ? 'PDF로 질문' : '관련 논문 찾기'}</button>
          )}
          <button type="button" aria-label="참조 자료 변경" onClick={() => setPickSource(true)}>변경</button>
          <button type="button" aria-label="참조 자료 해제" onClick={() => changeReference(undefined)}>×</button>
        </div>
      )}
      {pickSource && <ResearchSourcePicker close={() => setPickSource(false)} removed={setDeletedDocument} choose={next => {
        if (reference && query === initialQuery && next.kind !== 'document'
          && query === `「${reference.title}」의 핵심 내용과 한계를 근거와 함께 설명해 줘.`) {
          setQuery(next.kind === 'review'
            ? `「${next.title}」 리뷰의 핵심 내용과 한계를 근거와 함께 설명해 줘.`
            : `북마크 "${next.title}"의 핵심 내용과 한계를 근거와 함께 설명해 줘.`);
        }
        changeReference(next);
        setOffered(undefined);
        setPickSource(false);
      }} />}
      {offered && (
        <div className="research-source is-offer">
          <span>작성 중인 질문을 유지했어요. {offered.title}</span>
          <button type="button" onClick={() => { changeReference(offered); setOffered(undefined); }}>이 자료 적용</button>
          <button type="button" aria-label="자료 제안 닫기" onClick={() => setOffered(undefined)}>×</button>
        </div>
      )}
      {reference && stale && (
        <div className="research-source is-offer" role="alert">
          <span>검색 결과가 바뀌었어요. 비교할 논문을 다시 선택해 주세요.</span>
          <button type="button" onClick={() => setReference(reference.kind === 'results' ? undefined : comparison(reference, undefined, []))}>비교 논문 해제</button>
        </div>
      )}
      {reference && !stale && replyPapers && replySearchSeq && mentions.length > 0 && (
        <div className="conv-comparison" id="conv-mentions" aria-live="polite">
          <span>{overflow ? '비교 논문을 8편 이내로 줄여 주세요.' : chosen.length
            ? `함께 비교할 논문 ${chosen.length}편` : '함께 비교할 논문을 직접 선택하세요.'}</span>
          {needsDecision && <div role="status">
            <span>아직 선택하지 않은 번호가 있어요.</span>
            <button type="button" disabled={busy || tooLong || overflow} onClick={() => submit(true)}>선택한 근거로만 보내기</button>
          </div>}
          {mentions.map(rank => {
            const picked = chosen.includes(rank);
            const paper = replyPapers[rank - 1];
            return <div key={rank}>
              <strong>{rank}번</strong>
              <span title={paper?.title}>{paper?.title ?? '최근 검색에 없는 번호예요'}</span>
              {paper && <button type="button" aria-label={`${rank}번 비교${picked ? '에서 제외' : '에 추가'}`}
                disabled={!picked && chosen.length >= 8}
                onClick={() => setReference(reference.kind === 'results' && picked && chosen.length === 1
                  ? undefined : comparison(reference, replySearchSeq,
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
        {!guest && !reference && (
          <button type="button" className="home-attach" onClick={() => setPickSource(true)}>내 자료</button>
        )}
        {replyPapers && replyPapers.length > 0 && !reference?.search && (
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
        {!guest && !reference && !busy && <SearchMode />}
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
            aria-label={reply ? '보내기' : busy ? '대화 여는 중' : guest ? undefined : reference ? '선택한 자료로 질문 보내기' : '논문 검색'}
            disabled={!query.trim() || busy || stale || overflow || tooLong || !!needsDecision || !!wholeDraft}
          >
            {!reply && (busy ? '여는 중…' : guest ? '무료로 물어보기' : reference ? '질문 보내기' : '검색')}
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
        onClose={pdfClosed}>
        <header>
          <strong>{pdf?.file.name ?? 'PDF 미리보기'}</strong>
          {pdf && <a href={pdf.url} target="_blank" rel="noopener noreferrer">새 탭에서 열기</a>}
          <button type="button" aria-label="PDF 미리보기 닫기" onClick={closePdf}>×</button>
        </header>
        {pdf && !prepared && <iframe src={pdf.url} title={`${pdf.file.name} 미리보기`} />}
        {prepared && <section className="pdf-local-text" aria-label="저장 전 본문 확인">
          <div>
            <strong>추출한 텍스트</strong>
            <select aria-label="확인할 페이지" value={pageIndex} onChange={e => setPageIndex(Number(e.target.value))}>
              {prepared.pages.map((_, i) => <option key={i} value={i}>{i + 1}쪽</option>)}
            </select>
          </div>
          <article key={pageIndex} tabIndex={0}>{prepared.pages[pageIndex] || '텍스트가 없는 페이지입니다.'}</article>
        </section>}
        {pdf && (guest ? (
          <footer>
            <p>로그인한 뒤 PDF를 다시 열면 이 문서에 질문할 수 있어요.</p>
            {onSignIn && <button type="button" onClick={() => { closePdf(); onSignIn(); }}>로그인</button>}
          </footer>
        ) : (
          <footer>
            <div className="pdf-consent">
              {prepared && <label>저장할 PDF 제목
                <input value={prepared.title} maxLength={300} disabled={attaching}
                  onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
                  onChange={e => setPrepared({ ...prepared, title: e.target.value })} />
              </label>}
              {attachError && <p role="alert">{attachError}</p>}
              <p>{prepared
                ? `${prepared.page_count}쪽 중 ${prepared.pages.length}쪽에서 텍스트를 추출했어요. 제목에 파일명이 들어갈 수 있으니 확인해 주세요.`
                : '먼저 이 기기에서 내용을 읽고, 저장할 제목과 범위를 보여 드립니다.'}</p>
              <p>원본 파일은 기기에 남습니다. 제목과 추출된 글은 마지막 사용 후 30일간 보관되며 답변을 만들 때 제목과 본문이 OpenAI로 전송됩니다.</p>
            </div>
            <button type="button" disabled={attaching || (prepared && !prepared.title.trim())} onClick={() => void attachPdf()}>
              {prepared ? attaching ? '저장 중…' : '저장하고 질문 준비' : attaching ? '본문을 읽는 중…' : '이 PDF로 질문하기'}
            </button>
          </footer>
        ))}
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
