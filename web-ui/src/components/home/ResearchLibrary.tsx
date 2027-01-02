import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import HomeSidebar from './HomeSidebar';
import { Icon, type IconName } from './HomeRow';
import { groupOf, HISTORY_GROUPS, relativeLabel } from './homeTime';
import { pinnedThreads, togglePin } from './pins';
import { bulkDeleteBookmarks, bulkMoveBookmarks } from '../../api/bookmarks';
import { useResearchLibrary } from './useResearchLibrary';
import { categories, indexLibrary, type Category } from './libraryConnections';
import ThreadDialog from './ThreadDialog';
import LibraryDialog, { type LibraryPicker } from './LibraryDialog';
import { SavedPapers, SavedRow } from './SavedPapers';
import { initialSavedOptions, noteSummary, savedKeywords, topicOf, type SavedOptions } from './savedPaper';
import './HomeWorkspace.css';
import './ResearchLibrary.css';
import { ProjectDialog, ProjectOverview, ProjectMap } from './ResearchProjects';
import { useProjects } from './useProjects';
import ResearchLab from './ResearchLab';

const titles = { history: '이전 대화', saved: '저장한 논문', reviews: '딥리뷰' };
const empty = {
  history: '질문을 남기면 여기에서 대화를 이어갈 수 있어요.',
  saved: '검색 결과에서 논문을 저장하면 이곳에서 다시 읽을 수 있어요.',
  reviews: '대화에서 논문 리뷰를 요청하면 진행 상태와 결과가 여기에 표시됩니다.',
};
const reviewStates: Record<string, string> = {
  processing: '진행 중', analyzing: '진행 중', completed: '완료', failed: '실패', error: '실패', cancelled: '취소됨', interrupted: '중단됨',
};

interface Entry {
  id: string;
  title: string;
  at: string;
  href: string;
  meta: string;
  icon: IconName;
  keywords?: string[];
  status?: string;
  pinned?: boolean;
  question?: string | null;
  reportAvailable?: boolean;
}

interface LibraryContext {
  conversationPapers?: string[];
  projectId?: string;
  full?: boolean;
  threadId?: string;
  returnView?: Category;
  via?: { type: 'saved' | 'reviews'; id: string };
  savedOptions?: SavedOptions;
  savedReturnId?: string;
  searchKey?: string;
  searchAll?: boolean;
  clearLocal?: boolean;
}

// Opaque history keys only. Terms never enter the URL, router state or disk.
type Filters = { owner: string; global: string; local: string; all: boolean };
const recentFilters = new Map<string, Filters>();

const libraryUrl = (key: Category) => '/mypage?library=' + key;
const time = (item: Entry) => Date.parse(item.at) || 0;
const newest = (a: Entry, b: Entry) => time(b) - time(a);
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export default function ResearchLibrary() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const current = params.get('library');
  const view = current === 'saved' || current === 'reviews' ? current : 'history';
  const location = useLocation();
  const context = location.state as LibraryContext | null;
  const projectId = context?.projectId;
  const isLab = current === 'lab';
  const projects = useProjects(projectId, isLab);
  const [extended, setExtended] = useState(Boolean(context?.full));
  const full = Boolean(projectId || extended);
  // The lab uses only explicitly linked papers and reviews. Older conversations
  // are needed when managing project links, not for opening a research tool.
  const sources = useResearchLibrary(isLab || full, isLab && !projects.picker);
  const { history, saved, reviews } = sources;
  const owner = (() => { try { return localStorage.getItem('username') ?? ''; } catch { return ''; } })();
  const searchKey = location.key;
  const [edited, setEdited] = useState<{ key: string; filters: Filters }>();
  const currentFilters = edited?.key === searchKey ? edited.filters
    : searchKey !== 'default' ? recentFilters.get(searchKey) : undefined;
  const previous = context?.searchKey ? recentFilters.get(context.searchKey) : undefined;
  const restored = currentFilters ?? (previous && {
    ...previous, all: context?.searchAll ?? previous.all, local: context?.clearLocal ? '' : previous.local,
  });
  const filters = restored?.owner === owner ? restored : { owner, global: '', local: '', all: true };
  const { global: globalQuery, local: localQuery, all: searchAll } = filters;
  useEffect(() => {
    if (searchKey === 'default') return;
    recentFilters.set(searchKey, { owner, global: globalQuery, local: localQuery, all: searchAll });
    while (recentFilters.size > 20) recentFilters.delete(recentFilters.keys().next().value!);
  }, [searchKey, owner, globalQuery, localQuery, searchAll]);
  const [picker, setPicker] = useState<LibraryPicker | null>(null);
  const [managed, setManaged] = useState<{ id: string; title: string } | null>(null);
  const main = useRef<HTMLElement>(null);
  const previousScroll = useRef(0);
  const savedOptions = context?.savedOptions ?? initialSavedOptions;
  const previousOptions = useRef<SavedOptions>(initialSavedOptions);
  const restoreSaved = useRef(context?.savedReturnId);
  const returnLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const link = returnLink.current;
    if (!link || !restoreSaved.current) return;
    restoreSaved.current = undefined;
    if (document.activeElement === document.body) {
      link.focus({ preventScroll: true });
      link.scrollIntoView?.({ block: 'nearest' });
    }
  }, [view, saved.data, history.data, reviews.data]);
  const thread = history.data?.find(t => t.id === context?.threadId);
  const scoped = Boolean(context?.threadId);
  const query = scoped ? localQuery : globalQuery;
  const allResults = !scoped && searchAll && Boolean(query.trim());
  const links = useMemo(() => indexLibrary(
    history.data ?? [], saved.data ?? [], reviews.data?.sessions ?? [],
  ), [history.data, saved.data, reviews.data]);

  const projectEntries = useMemo(() => {
    const scope = new Set<string>();
    // Expand one hop from explicit members only. A linked item cannot bring
    // every other item from its thread into this project.
    for (const { kind, id } of projects.active?.entries ?? []) {
      scope.add(kind + ':' + id);
      const connected = links(kind, id);
      for (const key of categories) {
        for (const linked of connected[key]) scope.add(key + ':' + linked);
      }
    }
    return scope;
  }, [projects.active, links]);

  function updateFilters(changes: Partial<typeof filters>) {
    const next = { ...filters, ...changes };
    setEdited({ key: searchKey, filters: next });
    // A direct load uses the non-unique 'default' key. Give that entry its own key once.
    if (searchKey === 'default') {
      const token = crypto.randomUUID();
      recentFilters.set(token, next);
      navigate(libraryUrl(view), {
        replace: true, preventScrollReset: true, state: { ...context, searchKey: token, searchAll: next.all, clearLocal: false },
      });
    }
  }
  function setQuery(value: string) {
    updateFilters({
      [scoped ? 'local' : 'global']: value,
      all: !query.trim() || !value.trim() ? view !== 'saved' : searchAll,
    });
  }

  const [pins, setPins] = useState(pinnedThreads);
  const [notice, setNotice] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 3000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const recent = useMemo(() => history.data?.slice(0, 20) ?? [], [history.data]);
  const sessions = useMemo(() => reviews.data?.sessions.slice(0, 5) ?? [], [reviews.data]);
  const savedById = useMemo(() => new Map(saved.data?.map(item => [item.id, item])), [saved.data]);
  const now = new Date();
  const term = normalize(query);
  const entries: Record<Category, Entry[]> = {
    history: (history.data ?? []).map(item => ({
      id: item.id, title: item.title || '제목 없는 대화', at: item.updated_at,
      href: '/c/' + encodeURIComponent(item.id), icon: 'chat', pinned: pins.includes(item.id), question: item.last_question,
      meta: `메시지 ${item.turn_count}개`,
    })),
    saved: (saved.data ?? []).map(item => ({
      id: item.id, title: item.title || item.query || '저장 자료', at: item.created_at,
      href: '/mypage?bookmark=' + encodeURIComponent(item.id), icon: 'bookmark',
      meta: [topicOf(item), `논문 ${item.num_papers}편`, noteSummary(item), item.has_citation_tree && '인용망 있음']
        .filter(Boolean).join(' · '),
      keywords: savedKeywords(item),
    })),
    reviews: (reviews.data?.sessions ?? []).map(item => ({
      id: item.session_id, title: item.title || `딥리뷰 ${item.num_papers}편`, at: item.created_at,
      href: '/mypage?review=' + encodeURIComponent(item.session_id), icon: 'review',
      status: reviewStates[item.status] ?? '상태 확인', reportAvailable: item.report_available,
      meta: reviewStates[item.status] === '진행 중' && item.progress
        ? item.progress : item.num_papers ? `논문 ${item.num_papers}편` : '',
    })),
  };
  const sidebar = <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })}
        conversationList={recent} reviewSessions={sessions}
        historyStatus={[history, reviews].some(source => source.status === 'error') ? 'error'
          : [history, reviews].some(source => source.status === 'loading') ? 'loading' : 'ready'}
        onRetryHistory={() => [history, reviews].forEach(source => { if (source.status === 'error') source.reload(); })} />;
  if (isLab) {
    const failed = categories.filter(key => sources[key].status === 'error');
    const handoff = context?.conversationPapers;
    const verified = projectId && projectId === projects.active?.id && Array.isArray(handoff)
      && handoff.length <= 4 && new Set(handoff).size === handoff.length
      && handoff.every(id => projects.active?.entries.some(link => link.kind === 'saved' && link.id === id));
    return <div className="home-shell">
      {sidebar}
      <ResearchLab projects={projects} items={entries}
        conversationPapers={verified ? handoff : undefined} loading={categories.some(key => sources[key].status === 'loading')}
        incomplete={!!failed.length} retry={() => failed.forEach(key => sources[key].reload())}
        select={id => {
          projects.setPicker(false);
          navigate('/mypage?library=lab', { replace: true, state: { projectId: id } });
        }} />
    </div>;
  }

  const lists: Record<Category, Entry[]> = { history: [], saved: [], reviews: [] };
  function inScope(key: Category, id: string) {
    if (!scoped) return !projectId || projectEntries.has(key + ':' + id);
    if (!thread) return false;
    return key === 'history' ? id === thread.id : links('history', thread.id)[key].has(id);
  }
  const projectItems = projects.active && !scoped ? {
    history: entries.history.filter(t => inScope('history', t.id)),
    saved: entries.saved.filter(b => inScope('saved', b.id)),
    reviews: entries.reviews.filter(r => inScope('reviews', r.id)),
  } : undefined;
  const nextReading = projectItems?.saved.find(item => !savedById.get(item.id)?.has_notes
    && !links('saved', item.id).reviews.size);
  const via = context?.via;
  const highlighted = via && !term ? links(via.type, via.id)[view] : undefined;
  for (const key of categories) {
    lists[key] = entries[key].filter(item => inScope(key, item.id) && (!term ||
      [item.title, item.question, item.meta, item.status, ...(item.keywords ?? [])]
        .some(value => value && normalize(value).includes(term))
    )).sort((a, b) => Number(highlighted?.has(b.id) ?? false) - Number(highlighted?.has(a.id) ?? false) || newest(a, b));
  }
  const total = categories.reduce((sum, key) => sum + lists[key].length, 0);
  const latest = !term && view === 'history' ? lists.history[0] : undefined;
  const incomplete = categories.filter(key => sources[key].status !== 'ready');
  const pending = lists.reviews.filter(item => item.status === '진행 중').length;
  const tabContext = { projectId, full, searchKey, searchAll: false, threadId: context?.threadId, returnView: context?.returnView, savedOptions };
  const fromLibrary = (key: Category, savedReturnId?: string) => ({
    fromLibrary: key, libraryContext: { ...context, full, savedReturnId, searchKey, searchAll, clearLocal: false },
  });
  const hasHighlight = lists[view].some(item => highlighted?.has(item.id));

  function jump(key: Category, threadId?: string, via?: LibraryContext['via']) {
    if (!scoped) {
      previousScroll.current = main.current?.scrollTop ?? 0;
      previousOptions.current = savedOptions;
    }
    navigate(libraryUrl(key), { state: {
      projectId, full, threadId, via, returnView: context?.returnView ?? view,
      searchKey: threadId ? searchKey : undefined, clearLocal: true,
    } });
    main.current?.scrollTo?.({ top: 0 });
    main.current?.focus({ preventScroll: true });
  }

  function leaveThread() {
    navigate(libraryUrl(context?.returnView ?? 'history'), { state: {
      projectId, full, savedOptions: previousOptions.current, searchKey, clearLocal: true,
    } });
    requestAnimationFrame(() => main.current?.scrollTo?.({ top: previousScroll.current }));
  }

  function chooseThread(key: Category, item: Entry, action: (id: string) => void) {
    const ids = links(key, item.id).history;
    const threads = (history.data ?? []).filter(t => ids.has(t.id));
    if (thread && ids.has(thread.id)) action(thread.id);
    else if (threads.length === 1) action(threads[0].id);
    else if (threads.length) {
      setPicker({ title: '어느 대화에서 이어갈까요?', description: item.title, threads, select: action });
    }
  }

  function editConnection(item: Entry) {
    const current = savedById.get(item.id)?.manual_conversation_id;
    const update = async (id: string | null) => {
      await sources.linkBookmark(item.id, id);
      setNotice(id ? '대화에 연결했습니다.' : '직접 연결을 해제했습니다.');
      if (id) jump('saved', id);
    };
    setPicker({
      title: current ? '연결한 대화 변경' : '대화에 직접 연결',
      description: item.title,
      threads: history.data ?? [],
      current,
      select: update,
      detach: current ? () => update(null) : undefined,
    });
  }

  function ask(key: Category, item: Entry) {
    const review = key === 'reviews';
    const libraryDraft = review
      ? `「${item.title}」 리뷰를 바탕으로 처음 질문에서 놓친 조건과 근거를 정리해 줘.`
      : `북마크 "${item.title}"의 논문은 앞에서 이야기한 내용과 어떤 점이 달라?`;
    chooseThread(key, item, id => navigate('/c/' + encodeURIComponent(id), {
      state: { projectId, libraryDraft, researchRef: { kind: review ? 'review' : 'bookmark', id: item.id, title: item.title }, ...(review && { openReview: item.id, openReviewTitle: item.title }) },
    }));
  }

  function clearSearch() {
    setQuery('');
    search.current?.focus();
  }

  function pinButton(item: Entry) {
    const label = item.pinned ? '고정 해제' : '대화 고정';
    return (
      <button className="library-pin" type="button" title={label}
        aria-label={`${label} · ${item.title}`} aria-pressed={item.pinned}
        onClick={() => {
          if (!togglePin(item.id)) {
            setNotice('이 브라우저에서 고정 상태를 저장할 수 없어요.');
            return;
          }
          setPins(pinnedThreads());
          setNotice(item.pinned ? '대화 고정을 해제했습니다.' : '이 기기의 내 연구에 대화를 고정했습니다.');
        }}>
        <Icon name="pin" />
      </button>
    );
  }

  function details(item: Entry) {
    const match = term && !normalize(item.title).includes(term) && !normalize(item.meta).includes(term)
      ? item.keywords?.find(value => normalize(value).includes(term)) : undefined;
    return [item.meta, match, relativeLabel(item.at, now)].filter(Boolean).join(' · ');
  }

  function renderActions(key: Category, item: Entry, primary: boolean) {
    const edges = links(key, item.id);
    if (key === 'history') {
      return (
        <>
          {edges.saved.size > 0 && (
            <button type="button" onClick={() => jump('saved', item.id)}>
              <Icon name="bookmark" />저장 자료 {edges.saved.size}건 →
            </button>
          )}
          {edges.reviews.size > 0 && (
            <button type="button" onClick={() => jump('reviews', item.id)}>
              <Icon name="review" />딥리뷰 {edges.reviews.size}건 →
            </button>
          )}
          {primary && <Link className="library-continue" to={item.href}>대화 이어가기 →</Link>}
        </>
      );
    }

    const other = key === 'saved' ? 'reviews' : 'saved';
    const targets = [...edges[other]].filter(id => inScope(other, id));
    const savedItem = key === 'saved' ? savedById.get(item.id) : undefined;
    const direct = savedItem?.manual_conversation_id;
    const missingLink = !edges.history.size && Boolean(direct || savedItem?.source_conversation_ids?.length);
    const checking = missingLink && (history.status === 'loading' || history.linkStatus === 'loading');
    const follow = () => {
      // Only scope to a conversation that owns both ends of this particular edge.
      const shared = [...edges.history].filter(id => targets.some(target => links(other, target).history.has(id)));
      jump(other, thread?.id ?? (shared.length === 1 ? shared[0] : undefined), { type: key, id: item.id });
    };
    return (
      <>
        {targets.length > 0 && (
          <button type="button" onClick={follow}>
            <Icon name={other === 'saved' ? 'bookmark' : 'review'} />
            {other === 'saved' ? '연결 자료 보기' : '딥리뷰 보기'}{targets.length > 1 && ` ${targets.length}건`} →
          </button>
        )}
        {missingLink && <span className="library-link-state">{checking ? '이전 연결 대화를 확인하고 있어요…'
          : history.status === 'error' || history.linkStatus === 'error'
            ? <button type="button" onClick={history.status === 'error' ? history.reload : history.retryLinks}>연결 대화 다시 확인</button>
            : '이전 연결 대화를 찾을 수 없어요.'}</span>}
        {!checking && !edges.history.size && (key === 'saved' || item.status === '완료') && (
          <button type="button" onClick={() => navigate('/', { state: {
            projectId, researchDraft: `「${item.title}」의 핵심 내용과 한계를 근거와 함께 설명해 줘.`,
            researchRef: { kind: key === 'saved' ? 'bookmark' : 'review', id: item.id, title: item.title },
          } })}>
            <Icon name="chat" />{key === 'saved' ? '이 자료로 질문' : '이 리뷰로 질문'} →
          </button>
        )}
        {edges.history.size > 0 && (key === 'saved' || item.status === '완료') && (
          <button type="button" onClick={() => ask(key, item)}>
            <Icon name="chat" />{key === 'reviews' ? '이어서 묻기' : '이 자료로 질문'} →
          </button>
        )}
        {!scoped && edges.history.size > 0 && (
          <button type="button" className="library-secondary" onClick={() => chooseThread(key, item, id => jump('history', id))}>
            연결 대화 {edges.history.size}건 →
          </button>
        )}
        {key === 'saved' && !checking && (direct || !edges.history.size) && history.status === 'ready' && (
          <button type="button" className="library-secondary" onClick={() => editConnection(item)}>
            {direct ? '연결 변경' : '대화에 연결하기'}
          </button>
        )}
      </>
    );
  }

  // 404: every chosen item was already deleted somewhere else. Trying again cannot help; show what is left.
  function alreadyGone(cause: unknown) {
    if ((cause as { response?: { status?: number } }).response?.status !== 404) throw cause;
    saved.reload();
    setNotice('이미 삭제된 자료입니다. 목록을 새로 불러왔습니다.');
    return null;
  }

  async function moveSaved(ids: string[], topic: string) {
    const result = await bulkMoveBookmarks(ids, topic).catch(alreadyGone);
    if (!result) return;
    const count: number = result.updated_count;
    saved.setData(list => list?.map(item => ids.includes(item.id) ? { ...item, topic } : item));
    setNotice(`자료 ${count}건을 '${topic}'(으)로 옮겼습니다.`);
    if (count < ids.length) saved.reload(); // the rest were deleted somewhere else
  }

  async function deleteSaved(ids: string[]) {
    const result = await bulkDeleteBookmarks(ids).catch(alreadyGone);
    if (!result) return;
    saved.setData(list => list?.filter(item => !ids.includes(item.id)));
    setNotice(`자료 ${result.deleted_count}건을 삭제했습니다.`);
  }

  function record(key: Category, item: Entry, primary = false, selection?: { checked: boolean; toggle: () => void }) {
    const selected = key === view && highlighted?.has(item.id);
    if (key === 'saved') {
      const bookmark = savedById.get(item.id)!;
      const source = thread
        ? bookmark.manual_conversation_id === thread.id ? '직접 연결'
          : bookmark.source_conversation_ids?.includes(thread.id) ? '대화에서 저장'
          : thread.bookmark_ids?.includes(item.id) ? '대화에서 참고' : '리뷰 연결 자료'
        : undefined;
      const match = term && !normalize(item.title).includes(term) && !normalize(item.meta).includes(term)
        ? item.keywords?.find(value => normalize(value).includes(term)) : undefined;
      return (
        <SavedRow key={item.id} bookmark={bookmark} title={item.title} origin={source}
          match={match} state={fromLibrary(key, item.id)} selected={Boolean(selected)} selection={selection} onTag={tag => setQuery('#' + tag)}
          returnLink={context?.savedReturnId === item.id ? returnLink : undefined}
          actions={renderActions(key, item, false)} />
      );
    }
    const kind = key === 'history' ? (primary ? thread ? '선택한 대화' : '최근 대화' : '대화') : titles[key];
    return (
      <li key={item.id} className={`library-record${primary ? ' is-recent' : ''}${selected ? ' is-linked' : ''}`}>
        <Link className="library-open" to={item.href} state={fromLibrary(key)}>
          <span className="library-details">
            <span className="library-label"><Icon name={item.icon} />{kind}</span>
            <span>{details(item)}{item.pinned && ' · 고정됨'}</span>
            {item.status && <span className="library-state" data-status={item.status}>{item.status}</span>}
          </span>
          <strong>{item.title}</strong>
          {item.question && (primary || term) && <span className="library-question"><span>마지막 질문</span> {item.question}</span>}
        </Link>
        {key === 'history' && (
          <div className="library-tools">
            {pinButton(item)}
            <button className="library-pin" type="button" title="이름 변경·삭제"
              aria-label={`이름 변경·삭제 · ${item.title}`} onClick={() => setManaged(item)}><Icon name="more" /></button>
          </div>
        )}
        <div className="library-actions">{renderActions(key, item, primary)}</div>
      </li>
    );
  }

  function group(key: Category, items: Entry[], heading?: string) {
    if (!items.length) return null;
    return (
      <section className="library-group" key={heading ?? key}>
        {heading && <h2>{heading} <span>{items.length}</span></h2>}
        <ul>{items.map(item => record(key, item))}</ul>
      </section>
    );
  }

  function renderList(key: Category) {
    const source = sources[key];
    const list = lists[key];
    const rest = list.filter(item => item !== latest);
    const alternatives = categories.filter(other => other !== key && lists[other].length);
    const savedEntries = key === 'saved' && !allResults ? new Map(list.map(item => [item.id, item])) : null;
    return (
      <div key={key}>
        {source.status === 'loading' && <p className="library-message" role="status">{titles[key]} 불러오는 중…</p>}
        {source.status === 'error' && (
          <div className="library-message" role="alert">
            {titles[key]} 목록을 불러오지 못했습니다.
            <button type="button" onClick={source.reload}>다시 시도</button>
          </div>
        )}
        {!allResults && (!projectId || projects.active) && source.status === 'ready' && !list.length && (
          <div className="library-empty">
            <p>{term ? '이 탭에는 일치하는 기록이 없습니다.' : scoped ? '이 대화에 연결된 자료가 없습니다.' : projectId ? '이 프로젝트에는 해당 분류의 자료가 없습니다.' : empty[key]}</p>
            {(term || scoped || projectId) && alternatives.map(other => (
              <Link key={other} to={libraryUrl(other)} state={tabContext}>{titles[other]} {lists[other].length}건 보기 →</Link>
            ))}
            {term && <button type="button" onClick={clearSearch}>검색 지우기</button>}
            {!term && !scoped && !projectId && <Link to="/">논문 찾기 →</Link>}
          </div>
        )}
        {savedEntries && list.length > 0 ? (
          <SavedPapers
            items={list.map(item => savedById.get(item.id)!)}
            options={savedOptions}
            onChange={value => navigate(libraryUrl('saved'), {
              replace: true, state: { ...context, savedOptions: value, searchKey, searchAll, clearLocal: false },
            })}
            reviewStatus={reviews.status} retryReviews={reviews.reload}
            reviewed={id => [...links('saved', id).reviews].some(reviewId => inScope('reviews', reviewId))}
            onMove={moveSaved} onDelete={deleteSaved}
            renderItem={(item, selection) => record('saved', savedEntries.get(item.id)!, false, selection)}
          />
        ) : term || key !== 'history' ? group(key, list, allResults ? titles[key] : undefined) : (
          <>
            {latest && <ul className="library-lead">{record(key, latest, true)}</ul>}
            {group(key, rest.filter(item => item.pinned), '고정한 대화')}
            {HISTORY_GROUPS.map(period => group(key, rest.filter(item =>
              !item.pinned && groupOf(item.at, now) === period), period === '이번 주' ? '최근 7일' : period))}
          </>
        )}
      </div>
    );
  }

  function selectProject(id?: string, target?: Category) {
    projects.setPicker(false);
    const selected = projects.projects?.find(project => project.id === id);
    navigate(libraryUrl(target ?? selected?.entries[0]?.kind ?? 'history'), { state: { projectId: id, full: true } });
    setExtended(true);
    main.current?.scrollTo?.({ top: 0 });
  }

  const reviewTotal = reviews.data?.total;
  const hasOlder = !full && ((history.data?.length ?? 0) >= 100 || (reviewTotal ?? 0) > (reviews.data?.sessions.length ?? 0));
  const selectedSource = via ? entries[via.type].find(item => item.id === via.id) : undefined;
  const showReviewTools = !allResults && view === 'reviews' && reviews.data;
  return (
    <div className="home-shell">
      {sidebar}
      <main id="main" ref={main} tabIndex={-1} className="ws-library">
        <div className="ws-library-inner">
          <header className="ws-library-head">
            <h1>내 연구</h1>
            <div className="project-controls">
            <button type="button" onClick={() => { setExtended(true); projects.setPicker(true); }}><Icon name="library" />프로젝트</button>
            </div>
          </header>
          {projects.active && (
            <ProjectOverview key={projects.active.id + ':' + projects.active.revision}
              project={projects.active} items={projectItems} incomplete={incomplete.length > 0}
              savedById={savedById} clear={() => selectProject()} open={() => projects.setPicker(true)}
              onQuestion={(researchDraft, researchRef) => navigate('/', { state: { projectId, researchDraft, researchRef } })} />
          )}
          {projectItems && projectId && !incomplete.length && (
            <ProjectMap projectId={projectId} items={projectItems} connections={links} follow={jump}
              candidate={nextReading && { kind: 'saved', id: nextReading.id, title: nextReading.title, projectId }} />
          )}
          {projectId && !projects.active && (
            <div className="library-message" role="status">
              {projects.failed || projects.projects ? '선택한 프로젝트를 열 수 없습니다.' : '프로젝트 불러오는 중…'}
              <button type="button" onClick={() => selectProject()}>전체 연구</button>
            </div>
          )}
          {scoped && (
            <div className="library-scope">
              <div>
                <span className="library-label"><Icon name="chat" />기준 대화</span>
                <strong>{thread?.title || (history.status === 'loading' ? '불러오는 중…' : '대화를 찾을 수 없습니다.')}</strong>
              </div>
              <button type="button" onClick={leaveThread}>{projectId ? '프로젝트로 돌아가기' : '전체 연구'} <span aria-hidden="true">×</span></button>
            </div>
          )}
          <div className="library-search" role="search" aria-label="내 연구">
            <Icon name="search" />
            <input type="search" ref={search} value={query} aria-label="내 연구 검색"
              placeholder={view === 'saved' ? '제목, 저자, 연도, DOI, 태그 검색' : scoped ? '연결된 자료에서 검색' : '대화, 저장한 논문, 딥리뷰 검색'} autoComplete="off"
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) clearSearch(); }} />
            {query && <button type="button" aria-label="검색 지우기" onClick={clearSearch}>×</button>}
          </div>
          <div className="library-notice" role="status">{notice}</div>
          <nav aria-label="연구 자료 분류" className="ws-views">
            {categories.map(key => (
              <Link key={key} to={libraryUrl(key)} state={tabContext} aria-current={!allResults && key === view ? 'page' : undefined}>
                {titles[key]} {sources[key].data && (!scoped || thread) && <span>{lists[key].length}</span>}
              </Link>
            ))}
          </nav>
          {term && (
            <div className="library-summary">
              <h2 aria-live="polite">{allResults ? '검색 결과' : titles[view]} {allResults ? total : lists[view].length}건</h2>
              {!scoped && !allResults && <button type="button" onClick={() => updateFilters({ all: true })}>통합 결과 {total}건 보기</button>}
              {(scoped || allResults) && <button type="button" onClick={clearSearch}>검색 해제</button>}
            </div>
          )}
          {hasHighlight && !allResults && (
            <div className="library-summary">
              <span className="library-source-label" title={selectedSource?.title}>
                {view === 'saved' ? '연결된 리뷰' : '연결된 자료'} · {selectedSource?.title}
              </span>
              <Link to={libraryUrl(view)} state={tabContext} replace>강조 해제</Link>
            </div>
          )}
          {incomplete.length > 0 && (term || scoped) && (
            <p className="library-coverage" role="status">
              {incomplete.map(key => titles[key]).join(' · ')} 목록은 아직 확인 중이거나 응답이 없어 결과가 일부만 보일 수 있어요.
              {!allResults && incomplete.filter(key => key !== view && sources[key].status === 'error').map(key => (
                <button key={key} type="button" onClick={sources[key].reload}>{titles[key]} 다시 시도</button>
              ))}
            </p>
          )}
          {showReviewTools && !hasHighlight && (
            <div className="library-summary">
              <span>{pending ? `진행 중인 딥리뷰 ${pending}건` : `딥리뷰 ${lists.reviews.length}건`}</span>
              <button type="button" disabled={reviews.status === 'loading'} onClick={reviews.reload}>상태 새로고침</button>
            </div>
          )}
          {allResults ? categories.map(renderList) : (!scoped || thread || history.status === 'error') && renderList(view)}
          {allResults && !total && !incomplete.length && (
            <div className="library-empty"><p>일치하는 연구 기록이 없습니다.</p><button type="button" onClick={clearSearch}>다시 찾기</button></div>
          )}
          <div className="ws-library-foot">
            {hasOlder && <button className="project-more" type="button" onClick={() => setExtended(true)}>이전 기록까지 불러오기</button>}
            <span>{full ? (incomplete.length ? '전체 기록 중 일부를 확인하고 있습니다.' : '불러온 전체 기록 기준')
              : scoped || term ? `불러온 대화 ${history.data?.length ?? 0}건, 딥리뷰 ${reviews.data?.sessions.length ?? 0}건과 저장한 자료를 기준으로 표시합니다.`
              : view === 'reviews' ? (reviewTotal && reviewTotal > lists.reviews.length
                ? `전체 ${reviewTotal}건 중 최근 ${lists.reviews.length}건을 표시합니다.` : '최근 딥리뷰를 최대 20건까지 표시합니다.')
              : view === 'history' ? `최근 대화 ${history.data?.length ?? 0}건을 표시합니다. 고정은 이 기기에만 적용됩니다.`
              : '저장한 논문과 리포트를 포함합니다.'}</span>
            <button type="button" onClick={() => setPicker({
              title: '어떻게 연결되나요?',
              description: '대화에서 저장하거나 참고한 자료, 요청한 리뷰와 그 대상 논문을 연결합니다. 논문은 DOI 등 고유 식별자로 확인합니다. 따로 저장한 자료는 원하는 대화에 직접 연결할 수 있습니다. 직접 연결을 해제해도 저장 자료나 기존 대화 기록은 유지됩니다.',
            })}>자료 연결 안내</button>
            {showReviewTools && hasHighlight && (
              <button type="button" disabled={reviews.status === 'loading'} onClick={reviews.reload}>상태 새로고침</button>
            )}
          </div>
        </div>
        {projects.picker && <ProjectDialog state={projects} items={entries} onSelect={selectProject}
          loading={categories.some(k => sources[k].status === 'loading')}
          incomplete={categories.some(k => sources[k].status === 'error')} />}
        {managed && <ThreadDialog key={managed.id} id={managed.id} title={managed.title} onClose={() => setManaged(null)}
          onRenamed={title => {
            history.setData(list => list?.map(item => item.id === managed.id ? { ...item, title } : item));
            setManaged(null);
            setNotice('대화 이름을 바꿨습니다.');
          }}
          onDeleted={() => {
            history.setData(list => list?.filter(item => item.id !== managed.id));
            if (pins.includes(managed.id) && togglePin(managed.id)) setPins(pinnedThreads());
            setManaged(null);
            if (scoped) leaveThread();
            setNotice('대화를 삭제했습니다.');
          }} />}
        {picker && <LibraryDialog picker={picker} onClose={() => setPicker(null)} />}
      </main>
    </div>
  );
}
