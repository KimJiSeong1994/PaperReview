import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { getBookmarkDetail } from '../../api/bookmarks';
import { authorList, paperYear } from '../conversation/conversationBlocks';
import type { Bookmark, SavedPaper } from '../mypage/types';
import BulkSavedDialog from './BulkSavedDialog';
import { Icon } from './HomeRow';
import { relativeLabel } from './homeTime';
import { collectionPaper, initialSavedOptions, marked, noteSummary, readingLink, topicOf, type SavedOptions } from './savedPaper';
import './SavedPapers.css';

interface Selection { checked: boolean; toggle: () => void }

// The server accepts this many ids in one request.
const MAX_SELECTED = 500;

interface ToolsProps {
  items: Bookmark[];
  options: SavedOptions;
  onChange: (options: SavedOptions) => void;
  reviewed: (id: string) => boolean;
  reviewStatus: 'loading' | 'ready' | 'error';
  retryReviews: () => void;
  renderItem: (item: Bookmark, selection?: Selection) => ReactNode;
  onMove: (ids: string[], topic: string) => Promise<void>;
  onDelete: (ids: string[]) => Promise<void>;
}

export function SavedPapers({ items, options, onChange, reviewed, reviewStatus, retryReviews, renderItem, onMove, onDelete }: ToolsProps) {
  // null: not selecting. Only rows on screen count, so a filter never hides something about to be deleted.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [managing, setManaging] = useState(false);
  const reviewsReady = reviewStatus === 'ready';
  const { topic, order, filter } = options;
  const topics = [...new Set(items.map(topicOf))].sort((a, b) => a.localeCompare(b, 'ko'));
  const inTopic = items.filter(item => !topic || topicOf(item) === topic);
  const subsets = {
    all: inTopic,
    marked: inTopic.filter(marked),
    reviewed: inTopic.filter(item => reviewed(item.id)),
  };
  const labels = { all: '전체', marked: '메모·표시', reviewed: '딥리뷰 연결' };
  const visible = [...subsets[filter]];
  if (order === 'title') visible.sort((a, b) => (a.title || a.query || '').localeCompare(b.title || b.query || '', 'ko', { numeric: true }));
  if (order === 'oldest') visible.reverse();
  const selected = visible.filter(item => picked?.has(item.id)).slice(0, MAX_SELECTED).map(item => item.id);
  const allSelected = selected.length === Math.min(visible.length, MAX_SELECTED);
  const toggle = (id: string) => setPicked(current => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const manage = useRef<HTMLButtonElement>(null);
  const finish = () => {
    setManaging(false);
    setPicked(null);
    // The button that opened the dialog goes away with the selection bar; the list may be empty now too.
    requestAnimationFrame(() => (manage.current ?? document.getElementById('main'))?.focus());
  };

  return (
    <section className="saved-papers" aria-label="저장 자료 목록">
      <div className="saved-tools">
        <div role="group" aria-label="저장 자료 필터">
          {(['all', 'marked', 'reviewed'] as const).map(key => (
            <button type="button" key={key} aria-pressed={key === filter}
              disabled={key === 'reviewed' && !reviewsReady}
              onClick={() => onChange({ ...options, filter: key })}>
              {labels[key]} <span>{key === 'reviewed' && !reviewsReady ? '–' : subsets[key].length}</span>
            </button>
          ))}
        </div>
        <div className="saved-selects">
          {(topics.length > 1 || topic) && <select aria-label="주제 선택" value={topic} onChange={e => onChange({ ...options, topic: e.target.value })}>
            <option value="">모든 주제</option>
            {topic && !topics.includes(topic) && <option value={topic}>{topic}</option>}
            {topics.map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
          <select aria-label="저장 자료 정렬" value={order}
            onChange={e => onChange({ ...options, order: e.target.value as SavedOptions['order'] })}>
            <option value="newest">최근 저장순</option>
            <option value="oldest">오래된 순</option>
            <option value="title">제목순</option>
          </select>
          <button type="button" ref={manage} className="saved-manage" aria-pressed={picked !== null}
            onClick={() => setPicked(picked ? null : new Set())}>{picked ? '선택 취소' : '선택'}</button>
        </div>
      </div>
      {reviewStatus === 'error' && (
        <div className="saved-error" role="alert">딥리뷰 연결을 확인하지 못했습니다.
          <button type="button" onClick={retryReviews}>딥리뷰 다시 시도</button>
        </div>
      )}
      {(topic || filter !== 'all' || order !== 'newest') && (
        <div className="saved-selection">
          <span role="status">{filter === 'reviewed' && !reviewsReady ? '딥리뷰 연결 미확인' : `${items.length}건 중 ${visible.length}건 표시`}</span>
          <button type="button" onClick={() => onChange(initialSavedOptions)}>조건 초기화</button>
        </div>
      )}
      {picked && (
        <div className="saved-selection saved-bulk">
          <span role="status">{selected.length}건 선택</span>
          <button type="button" disabled={!visible.length}
            onClick={() => setPicked(new Set(allSelected ? [] : visible.slice(0, MAX_SELECTED).map(item => item.id)))}>
            {allSelected && selected.length ? '모두 해제' : '모두 선택'}
          </button>
          <button type="button" disabled={!selected.length} onClick={() => setManaging(true)}>주제 이동·삭제</button>
        </div>
      )}
      {managing && selected.length > 0 && (
        <BulkSavedDialog count={selected.length} topics={topics} onClose={() => setManaging(false)}
          onMove={async name => { await onMove(selected, name); finish(); }}
          onDelete={async () => { await onDelete(selected); finish(); }} />
      )}
      {visible.length ? <ul>{visible.map(item => renderItem(item, picked
        ? { checked: picked.has(item.id), toggle: () => toggle(item.id) } : undefined))}</ul> : (
        <p className="library-empty">{filter === 'reviewed' && !reviewsReady
          ? '딥리뷰 목록을 불러오면 연결된 자료를 확인할 수 있습니다.' : '선택한 조건에 맞는 자료가 없습니다.'}</p>
      )}
    </section>
  );
}

function Bibliography({ paper }: { paper: SavedPaper }) {
  const line = [authorList(paper.authors, 2), paperYear(paper.year), paper.venue].filter(Boolean).join(' · ');
  return line ? <span className="saved-bibliography">{line}</span> : null;
}

function ReadLink({ paper, bookmarkId }: { paper: SavedPaper; bookmarkId: string }) {
  const link = readingLink(paper, bookmarkId);
  return link && <a className="saved-read" href={link.href} target="_blank" rel="noopener noreferrer">
    {link.label} <span aria-hidden="true">↗</span>
  </a>;
}

function CollectionPapers({ id }: { id: string }) {
  const [papers, setPapers] = useState<SavedPaper[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getBookmarkDetail(id, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      const list: unknown[] = Array.isArray(data?.papers) ? data.papers : [];
      setPapers(list.map(collectionPaper).filter((p): p is SavedPaper => Boolean(p)));
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [id, attempt]);

  if (error) return <div role="alert" className="saved-error">
    논문 목록을 불러오지 못했습니다.
    <button type="button" onClick={() => { setError(false); setAttempt(n => n + 1); }}>다시 시도</button>
  </div>;
  if (!papers) return <p role="status">논문 목록을 불러오는 중…</p>;
  if (!papers.length) return <p>표시할 논문 정보가 없습니다.</p>;
  return (
    <ol>
      {papers.map((paper, index) => (
        <li key={index}>
          <div><strong>{paper.title}</strong><Bibliography paper={paper} /></div>
          <ReadLink paper={paper} bookmarkId={id} />
        </li>
      ))}
    </ol>
  );
}

interface SavedRowProps {
  bookmark: Bookmark;
  title: string;
  origin?: string;
  match?: string;
  state: { fromLibrary: string; libraryContext: unknown };
  selected: boolean;
  returnLink?: Ref<HTMLAnchorElement>;
  actions: ReactNode;
  selection?: Selection;
  onTag: (tag: string) => void;
}

export function SavedRow({ bookmark, title, origin, match, state, selected, actions, returnLink, selection, onTag }: SavedRowProps) {
  const [expanded, setExpanded] = useState(false);
  const regionId = useId();
  const paper = bookmark.paper_summary;
  const count = bookmark.num_papers;
  const collection = count > 1;
  const href = '/mypage?bookmark=' + encodeURIComponent(bookmark.id);
  const note = noteSummary(bookmark);
  const topic = topicOf(bookmark);
  const kind = bookmark.session_id ? '리포트' : collection ? '논문 묶음' : count === 1 ? '논문' : '저장 자료';
  const when = relativeLabel(bookmark.created_at);
  const originCourse = bookmark.curriculum_origin;
  const courseSearch = originCourse && new URLSearchParams({
    course: originCourse.course,
    ...(originCourse.module && { module: originCourse.module }),
    ...(originCourse.paper && { paper: originCourse.paper }),
  });
  const tags = (bookmark.tags ?? []).filter(tag => tag && tag !== topic);
  return (
    <li className={`library-record saved-record${selected ? ' is-linked' : ''}`}>
      <div className="saved-heading">
        {selection && (
          <label className="saved-check">
            <input type="checkbox" checked={selection.checked} onChange={selection.toggle} aria-label={`선택 · ${title}`} />
          </label>
        )}
        <span className="saved-kind" data-collection={collection || Boolean(bookmark.session_id)}>
          <Icon name={collection ? 'library' : bookmark.session_id ? 'review' : 'doc'} />{kind}
        </span>
        {topic !== '저장한 논문' && topic !== '미분류' && <span className="saved-topic">{topic}</span>}
        {origin && <span>{origin}</span>}
        {when && <span className="saved-when">{when} 저장</span>}
      </div>
      <Link ref={returnLink} className="library-open" state={state} to={href}>
        <strong>{title}</strong>
        {paper && <Bibliography paper={paper} />}
        {note && <span className="home-sr-only">{note}</span>}
        {match && <span className="saved-match">검색 일치 · {match}</span>}
      </Link>
      <div className="saved-signals">
        <Link to={href} state={{ ...state, openNotes: true }}
          aria-label={note ? `메모 열기 · ${note}` : '메모 추가'}
          className={`saved-notes${note ? ' has-notes' : ''}`}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
            <path d="M8 2H3a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8M6 10l.6-2.1L12.5 2 14 3.5 8.1 9.4z"/>
          </svg>
          {note || '메모 추가'}
        </Link>
        {bookmark.has_citation_tree && <span>인용망 있음</span>}
        {bookmark.has_share && <span>공유 중</span>}
        {tags.slice(0, 3).map((tag, index) => (
          <button type="button" key={index} className="saved-tag" aria-label={`#${tag} 태그로 찾기`} onClick={() => onTag(tag)}>#{tag}</button>
        ))}
      </div>
      <div className="library-actions">
        {collection && (
          <button type="button" aria-expanded={expanded} aria-controls={regionId} onClick={() => setExpanded(!expanded)}>
            논문 {count}편 {expanded ? '접기' : '펼치기'} <span aria-hidden="true">{expanded ? '↑' : '↓'}</span>
          </button>
        )}
        {!collection && paper && <ReadLink paper={paper} bookmarkId={bookmark.id} />}
        {courseSearch && <Link to={'/curriculum?' + courseSearch.toString()}>학습 위치로 →</Link>}
        {actions}
      </div>
      {collection && <div className="saved-collection" id={regionId} hidden={!expanded}>
        {expanded && <CollectionPapers id={bookmark.id} />}
      </div>}
    </li>
  );
}
