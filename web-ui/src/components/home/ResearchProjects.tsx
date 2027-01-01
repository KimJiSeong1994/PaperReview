import { useEffect, useRef, useState } from 'react';
import { deleteProject, saveProject, type Project, type ProjectBody, type ProjectLink } from '../../api/researchProjects';
import { Link } from 'react-router-dom';
import { Icon } from './HomeRow';
import { Mark } from './EvidenceArt';
import { categories, type Category } from './libraryConnections';
import type { useProjects } from './useProjects';
import type { ResearchSource } from '../../types';
import type { Bookmark } from '../mypage/types';
import { contextFields, projectFields as fields, projectMarkdown, saveProjectMarkdown } from './projectExport';
import './ResearchProjects.css';
import { useModalDialog } from './useModalDialog';
import ProjectWorkspace from './ProjectWorkspace';
import { projectSources, type ProjectItems } from './projectSources';

export type { ProjectItems } from './projectSources';
const titles = { history: '대화', saved: '저장 자료', reviews: '딥리뷰' };
const blank: ProjectBody = { name: '', goal: '', findings: '', conflicts: '', questions: '', entries: [] };
const keyOf = (entry: ProjectLink) => entry.kind + ':' + entry.id;

const projectBody = (project?: Project): ProjectBody => {
  if (!project) return blank;
  const { name, goal, findings, conflicts, questions, entries } = project;
  return { name, goal, findings, conflicts, questions, entries };
};

function draftKey(project?: Project) {
  try {
    const owner = localStorage.getItem('username');
    return owner ? 'jh.projectDraft:' + JSON.stringify([owner, project?.id ?? null]) : null;
  } catch { return null; }
}

function readDraft(project?: Project): { body: ProjectBody; revision: number } | null {
  try {
    const key = draftKey(project);
    const draft = key && JSON.parse(sessionStorage.getItem(key) ?? 'null');
    const body = draft?.body;
    if (typeof body?.name !== 'string' || !fields.every(([k]) => typeof body[k] === 'string')
      || !Array.isArray(body.entries) || !body.entries.every((item: ProjectLink) =>
        categories.includes(item?.kind) && typeof item.id === 'string')) return null;
    return draft;
  } catch { return null; }
}

function clearDraft(project?: Project) {
  try {
    const key = draftKey(project);
    if (key) sessionStorage.removeItem(key);
  } catch { /* The in-memory form remains usable without storage. */ }
}

const staleDraftWarning = '이 초안을 쓰는 동안 다른 화면에서 프로젝트를 수정했습니다. 원본을 덮어쓰지 않고 사본에 저장할 수 있어요.';

interface Props {
  create?: boolean;
  initialProject?: Project;
  focusQuestion?: boolean;
  state: ReturnType<typeof useProjects>;
  items: ProjectItems;
  onSelect: (id?: string, target?: Category) => void;
  loading: boolean;
  incomplete: boolean;
}

export function ProjectDialog({ state, items, onSelect, loading, incomplete, create, initialProject, focusQuestion }: Props) {
  const ref = useModalDialog();
  const { projects, setProjects, setPicker } = state;
  const direct = create || !!initialProject;
  const [editing, setEditing] = useState<Project | undefined>(initialProject);
  const [initialDraft] = useState(() => direct ? readDraft(initialProject) : null);
  const stale = !!initialDraft && initialDraft.revision !== (initialProject?.revision ?? 0);
  const [form, setForm] = useState<ProjectBody | null>(direct ? initialDraft?.body ?? projectBody(initialProject) : null);
  const [search, setSearch] = useState('');
  const [chosenKind, setKind] = useState<Category>();
  const kind = chosenKind ?? (initialProject ? (!items.saved.length && items.reviews.length ? 'reviews' : 'saved') : 'history');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(stale ? staleDraftWarning : '');
  const [conflict, setConflict] = useState(stale);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [leaving, setLeaving] = useState<'close' | 'list'>();
  const [restored, setRestored] = useState(!!initialDraft);
  const [stored, setStored] = useState(!!initialDraft);
  const [baseRevision, setBaseRevision] = useState(initialDraft?.revision ?? initialProject?.revision ?? 0);
  const dirty = form !== null && JSON.stringify(form) !== JSON.stringify(projectBody(editing));
  const prompt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (leaving) prompt.current?.focus();
  }, [leaving]);

  function change(next: ProjectBody) {
    setForm(next);
    const key = draftKey(editing);
    if (!key) return;
    try {
      if (JSON.stringify(projectBody(editing)) === JSON.stringify(next)) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify({ revision: baseRevision, body: next }));
      setStored(true);
    } catch { setStored(false); }
  }

  function leave(target: 'close' | 'list', decision?: 'keep' | 'discard') {
    if (busy) return;
    if (dirty && !decision) { setLeaving(target); return; }
    if (decision === 'discard') clearDraft(editing);
    setLeaving(undefined);
    if (target === 'close' || direct) setPicker(false);
    else setForm(null);
  }

  // Deleted conversations and papers stay listed in the project; do not count them once the lists are known.
  const countOf = ({ entries }: Project) => loading || incomplete ? entries.length
    : entries.filter(entry => items[entry.kind].some(item => item.id === entry.id)).length;

  function edit(project?: Project) {
    setEditing(project);
    const draft = readDraft(project);
    const outdated = !!draft && draft.revision !== (project?.revision ?? 0);
    setForm(draft?.body ?? projectBody(project));
    setBaseRevision(draft?.revision ?? project?.revision ?? 0);
    setRestored(!!draft);
    setStored(!!draft);
    setConflict(outdated);
    setError(outdated ? staleDraftWarning : '');
    setSearch('');
    setConfirmDelete(false);
    if (ref.current) ref.current.scrollTop = 0;
  }

  async function submit(remove = false, copy = false) {
    if (busy || !form || confirmDelete !== remove || (conflict && !copy)) return;
    setBusy(true);
    try {
      const remaining = (projects ?? []).filter(item => copy || item.id !== editing?.id);
      if (remove && editing) {
        await deleteProject(editing);
        clearDraft(editing);
        setProjects(remaining);
        if (state.active?.id === editing.id) onSelect();
        else setForm(null);
      } else {
        const saved = await saveProject(form, copy ? undefined : editing);
        clearDraft(editing);
        setProjects([saved, ...remaining]);
        onSelect(saved.id, saved.entries[0]?.kind);
      }
    } catch (cause) {
      const status = (cause as { response?: { status?: number } }).response?.status;
      setConflict(conflict || status === 409);
      setError(status === 409 ? '다른 화면에서 수정된 프로젝트입니다. 변경한 내용을 사본으로 저장할 수 있어요.'
        : '저장하지 못했습니다. 연결할 자료와 네트워크 상태를 확인해 주세요.');
      setConfirmDelete(false);
    } finally { setBusy(false); }
  }

  const selected = new Set(form?.entries.map(keyOf));
  const notes = form && fields.map(([key, label, max]) => (
    <label key={key}>{label}<textarea data-autofocus={focusQuestion && key === 'questions' ? true : undefined} rows={2} value={form[key]} maxLength={max}
      onChange={e => change({ ...form, [key]: e.target.value })} /></label>
  ));
  const rows = items[kind].filter(e => !search.trim() || e.title.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <dialog ref={ref} className="library-dialog project-dialog" data-direct={direct || undefined} aria-labelledby="project-title"
      onCancel={e => { e.preventDefault(); if (leaving) setLeaving(undefined); else leave('close'); }}>
      <header><h2 id="project-title">{form ? editing ? '프로젝트 편집' : '새 프로젝트' : '연구 프로젝트'}</h2>
        <button type="button" aria-label="닫기" disabled={busy} onClick={() => leave('close')}>×</button>
      </header>
      {leaving && <div role="alert" className="project-leave" tabIndex={-1} ref={prompt}>
        <strong>아직 프로젝트에 저장하지 않은 내용이 있어요.</strong>
        <button type="button" onClick={() => setLeaving(undefined)}>계속 편집</button>
        {stored && <button type="button" onClick={() => leave(leaving, 'keep')}>이 탭에 초안 남기기</button>}
        <button type="button" onClick={() => leave(leaving, 'discard')}>변경 버리기</button>
      </div>}
      {!projects ? state.failed ? <p role="alert">프로젝트를 불러오지 못했습니다. <button onClick={state.retry}>다시 시도</button></p> :
        <p role="status">프로젝트 불러오는 중…</p> : !form ? (
        <>
          <p>연구 목표와 대화, 저장 자료, 딥리뷰를 모아 이어서 살펴보세요.</p>
          <button type="button" className="project-primary" onClick={() => edit()}>+ 새 프로젝트</button>
          {projects.map(project => (
            <div className="project-option" key={project.id}>
              <button type="button" onClick={() => onSelect(project.id)}>
                <strong>{project.name}</strong><small>{countOf(project)}건 · {project.goal || '목표 미작성'}</small>
              </button>
              <button type="button" onClick={() => edit(project)} aria-label={project.name + ' 편집'}>편집</button>
            </div>
          ))}
        </>
      ) : (
        <form onSubmit={e => { e.preventDefault(); void submit(); }}>
          <fieldset disabled={busy || !!leaving}>
            {restored && dirty && <p role="status">이 탭에서 작성하던 초안을 복원했어요.</p>}
            <label>프로젝트 이름<input data-autofocus={create || undefined} type="text" required maxLength={140} value={form.name}
              onChange={e => change({ ...form, name: e.target.value })} placeholder="예) 검색 품질과 비용 비교" /></label>
            {direct ? <>
              {create && notes?.[0]}
              <details className="lab-project-notes" open={focusQuestion || undefined}>
                <summary>{create ? '연구 메모 추가' : '연구 목표와 메모'}</summary>
                {create ? notes?.slice(1) : notes}
              </details>
            </> : notes}
            <h3>연결한 자료 {selected.size}건</h3>
            {direct && <p className="lab-link-help">저장 자료와 완료된 딥리뷰에서 근거를 찾습니다. PDF는 ‘자료와 질문’에서 추가하세요.</p>}
            <div className="project-kinds">{categories.map(key => (
              <button key={key} type="button" aria-pressed={kind === key} data-autofocus={initialProject && kind === key ? true : undefined}
                onClick={() => { setKind(key); setSearch(''); }}>{titles[key]} {form.entries.filter(e => e.kind === key).length}</button>
            ))}</div>
            <input type="search" aria-label="연결할 자료 검색" placeholder="연결할 자료 제목 검색"
              value={search} onChange={e => setSearch(e.target.value)} />
            {loading && <p role="status">이전 기록을 더 불러오고 있어요.</p>}
            {incomplete && <p role="alert">일부 자료를 불러오지 못했습니다. 기존 연결은 유지됩니다.</p>}
            <div className="project-items">
              {rows.map(row => {
                const entry = { kind, id: row.id };
                const checked = selected.has(keyOf(entry));
                return <label key={row.id}><input type="checkbox" checked={checked} onChange={() => change({
                  ...form, entries: checked ? form.entries.filter(e => keyOf(e) !== keyOf(entry)) : [...form.entries, entry],
                })} />{row.title}</label>;
              })}
              {!rows.length && !loading && <p>표시할 자료가 없습니다.</p>}
            </div>
            {error && <p role="alert">{error}
              {conflict && <>
                <button type="button" disabled={!form.name.trim() || selected.size > 500}
                  onClick={() => void submit(false, true)}>사본으로 저장</button>
                <button type="button" onClick={() => { clearDraft(editing); setForm(null); state.retry(); }}>
                  작성 내용 버리고 목록 새로고침
                </button>
              </>}
            </p>}
            {confirmDelete ? <div role="alert">프로젝트만 삭제합니다. 원래 자료는 남습니다.
              <button type="button" onClick={() => void submit(true)}>삭제 확인</button>
              <button type="button" onClick={() => setConfirmDelete(false)}>취소</button>
            </div> : <div className="project-form-buttons">
              {editing && !direct && !conflict && <button type="button" onClick={() => setConfirmDelete(true)}>프로젝트 삭제</button>}
              <button type="button" onClick={() => leave('list')}>취소</button>
              <button className="project-primary" type="submit" disabled={conflict || !form.name.trim() || selected.size > 500}>
                {busy ? '저장 중…' : '프로젝트 저장'}
              </button>
            </div>}
            {selected.size > 500 && <p role="alert">한 프로젝트에는 최대 500건까지 연결할 수 있어요.</p>}
          </fieldset>
        </form>
      )}
    </dialog>
  );
}

type ProjectWorkspaceProps = {
  project: Project;
  items?: ProjectItems;
  savedById: Map<string, Bookmark>;
  incomplete: boolean;
  clear: () => void;
  onQuestion: (draft: string, source?: ResearchSource) => void;
  open: () => void;
};

export function ProjectOverview({ project, items, savedById, incomplete, clear, onQuestion, open }: ProjectWorkspaceProps) {
  const [panel, setPanel] = useState<'compose' | 'export'>();
  const [notebook, setNotebook] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  function closePanel() {
    dialog.current?.close?.();
    setPanel(undefined);
    trigger.current?.focus({ preventScroll: true });
  }
  const [includeNotes, setIncludeNotes] = useState(false);
  const [selection, setSelection] = useState('');
  const [draft, setDraft] = useState(() => projectBody(project));
  const [included, setIncluded] = useState({ goal: false, findings: false, conflicts: false });
  const [downloadFailed, setDownloadFailed] = useState(false);
  useEffect(() => {
    const modal = dialog.current;
    if (!modal || !panel) return;
    if (modal.showModal) modal.showModal();
    else modal.open = true;
    return () => modal.close?.();
  }, [panel]);

  const { sources, direct, available } = projectSources(project, items);
  const source = sources.find(({ ref }) => ref.kind + ':' + ref.id === selection)?.ref;
  const missing = Boolean(selection && !source);
  const optional = contextFields.filter(([key]) => project[key].trim());
  const question = [
    `프로젝트 · ${project.name}`,
    ...optional.flatMap(([key, label]) => included[key] && draft[key].trim()
      ? [label + '\n' + draft[key].trim()] : []),
    draft.questions.trim(),
  ].filter(Boolean).join('\n\n');
  const length = Array.from(question).length;
  const markdown = panel === 'export' && items ? projectMarkdown(project, items, savedById, includeNotes) : '';
  const unseen = items && !incomplete ? project.entries.filter(entry =>
    !items[entry.kind].some(item => item.id === entry.id)).length : 0;

  return (
    <section className="project-overview" aria-label="현재 프로젝트">
      <header>
        <strong><span className="project-symbol"><Icon name="library" /></span>{project.name}</strong>
        <button type="button" onClick={clear}>전체 연구 <Mark name="close" size={15} /></button>
      </header>
      {project.goal && <p className="project-goal">{project.goal}</p>}
      {items && <div className="project-totals">
        <span>대화 <b>{items.history.length}</b></span>
        <span>저장 자료 <b>{items.saved.length}</b></span>
        <span>완료 리뷰 <b>{available.length}</b></span>
      </div>}
      {items && incomplete && <p className="project-warning" role="status">현재 불러온 자료만 표시합니다. 모든 목록을 확인한 뒤 내보낼 수 있어요.</p>}
      {unseen > 0 && <p className="project-warning">확인할 수 없는 연결 자료 {unseen}건은 제외했어요.</p>}
      {(project.goal || project.findings || project.conflicts || project.questions) && (
        <details className="project-notes">
          <summary><Mark name="down" size={16} />연구 메모와 미해결 질문</summary>
          {fields.map(([key, label]) => project[key] && (
            <div key={key}><h3>{label}</h3><p>{project[key]}</p></div>
          ))}
        </details>
      )}
      {items && project.questions && <div className="project-next">
        <span>다음 질문</span>
        <p>{project.questions}</p>
      </div>}
      {notebook && <ProjectWorkspace project={project} linked={direct} close={() => setNotebook(false)} />}
      <div className="project-overview-actions">
        {items && <>
          <button type="button" className="project-primary" onClick={() => setNotebook(true)}><Icon name="book" />연구 근거표</button>
          <button type="button" onClick={event => { trigger.current = event.currentTarget; setPanel('compose'); }}><Icon name="chat" />질문 준비</button>
          <button type="button" disabled={incomplete} onClick={event => {
            trigger.current = event.currentTarget;
            setIncludeNotes(false);
            setDownloadFailed(false);
            setPanel('export');
          }}><Mark name="save" size={17} />결과 내보내기</button>
        </>}
        <button type="button" onClick={open}><Icon name="library" />자료 관리</button>
      </div>
      {panel && items && <dialog className="library-dialog project-dialog project-work" ref={dialog}
        aria-labelledby="project-work-title" onCancel={event => { event.preventDefault(); closePanel(); }}>
        <header>
          <h2 id="project-work-title">{panel === 'compose' ? '프로젝트 질문 준비' : '프로젝트 결과 내보내기'}</h2>
          <button type="button" aria-label="닫기" onClick={closePanel}>×</button>
        </header>
        {panel === 'compose' ? <>
          <p>이곳에서 다듬은 내용은 프로젝트 원본에 영향을 주지 않아요. 질문창에서 확인한 뒤 전송하세요.</p>
          <label>내 질문<textarea rows={3} value={draft.questions} placeholder="무엇을 더 확인할까요?"
            onChange={event => setDraft({ ...draft, questions: event.target.value })} /></label>
          {optional.length > 0 && <fieldset>
            <legend>함께 보낼 연구 메모</legend>
            {optional.map(([key, label]) => <div key={key}>
              <label className="project-check">
                <input type="checkbox" checked={included[key]}
                  onChange={event => setIncluded({ ...included, [key]: event.target.checked })} />
                {label}<small>{Array.from(draft[key]).length.toLocaleString('ko-KR')}자</small>
              </label>
              {included[key] && <textarea rows={3} aria-label={label + ' 내용'} value={draft[key]}
                onChange={event => setDraft({ ...draft, [key]: event.target.value })} />}
            </div>)}
          </fieldset>}
          <label>답변 근거
            <select aria-label="답변 근거" value={selection} onChange={e => setSelection(e.target.value)}>
              <option value="">자료 지정 없이 질문</option>
              {sources.map(({ ref: item, at }, index) => {
                const key = item.kind + ':' + item.id;
                return <option key={key} value={key}>
                  {index + 1}. {item.kind === 'bookmark' ? '저장 자료' : '딥리뷰'} · {at && at.slice(0, 10) + ' · '}{item.title}
                </option>;
              })}
            </select>
          </label>
          {missing ? <p role="alert">선택한 자료를 확인할 수 없어요. 근거를 다시 선택해 주세요.</p>
            : <p className="project-source-note">{source ? '이 자료 한 건만 답변의 근거로 지정해요. ' + source.title
              : '선택한 메모는 질문에 포함됩니다. 다른 자료는 자동으로 전달되지 않아요.'}</p>}
          <label>질문 미리보기
            <textarea rows={4} readOnly value={question} />
          </label>
          <div className="project-form-buttons">
            <div className="project-length" role="status" data-over={length > 2000}>
              {length > 2000 ? `${(length - 2000).toLocaleString('ko-KR')}자를 줄여 주세요.`
                : `${length.toLocaleString('ko-KR')} / 2,000자`}
            </div>
            <button type="button" className="project-primary" disabled={missing || length > 2000 || !draft.questions.trim()}
              onClick={() => onQuestion(question, source)}>질문창에서 이어 쓰기</button>
          </div>
        </> : <>
          <p>프로젝트 이름, 저장 자료의 제목과 서지 정보, 완료된 리뷰 제목을 이 기기에 저장합니다. 대화 내용과 논문별 메모는 제외해요.</p>
          <label className="project-check">
            <input type="checkbox" checked={includeNotes} onChange={e => setIncludeNotes(e.target.checked)} />
            프로젝트 메모 포함
          </label>
          {includeNotes && <p className="project-source-note">연구 목표, 발견, 서로 다른 결과와 미해결 질문이 파일에 포함됩니다.</p>}
          <label>내보낼 Markdown<textarea rows={9} readOnly value={markdown} /></label>
          {downloadFailed && <p role="alert">파일을 저장하지 못했어요. 위 내용을 복사해 주세요.</p>}
          <div className="project-form-buttons">
            <button type="button" className="project-primary" disabled={incomplete} onClick={() => {
              try { saveProjectMarkdown(markdown); closePanel(); }
              catch { setDownloadFailed(true); }
            }}>Markdown 저장</button>
          </div>
        </>}
      </dialog>}
    </section>
  );
}

/** Only references already verified by the library; never link by title or proximity. */
export function ProjectMap({ projectId, items, connections, follow, candidate }: {
  projectId: string;
  items: ProjectItems;
  connections: (key: Category, id: string) => Record<Category, Set<string>>;
  follow: (key: Category, threadId: string) => void;
  candidate?: ProjectLink & { title: string; projectId: string };
}) {
  const rows = items.history.map(thread => {
    const edges = connections('history', thread.id);
    return { thread, saved: items.saved.filter(e => edges.saved.has(e.id)),
      reviews: items.reviews.filter(e => edges.reviews.has(e.id)) };
  }).filter(row => row.saved.length || row.reviews.length);
  const threads = new Set(items.history.map(t => t.id));
  const reviewById = new Map(items.reviews.map(r => [r.id, r]));
  const pairs = items.saved.flatMap(saved => {
    const edges = connections('saved', saved.id);
    return [...edges.reviews].flatMap(id => {
      const review = reviewById.get(id);
      const shared = [...edges.history].some(t => threads.has(t) && connections('reviews', id).history.has(t));
      return review && !shared ? [{ saved, review }] : [];
    });
  });
  const libraryContext = { projectId, full: true };
  return (
    <details className="project-map">
      <summary>연구 연결 지도 · 대화 {rows.length}건{pairs.length > 0 && ` · 자료와 리뷰 ${pairs.length}쌍`}</summary>
      <p>프로젝트에 담은 항목과 직접 연결된 자료를 함께 표시합니다.</p>
      {pairs.map(({ saved, review }) => (
        <div className="project-branch" key={'pair:' + saved.id + ':' + review.id}>
          <Link to={'/mypage?bookmark=' + encodeURIComponent(saved.id)}
            state={{ fromLibrary: 'saved', libraryContext }}>
            <b>저장 자료</b>{saved.title}
          </Link>
          <div><Link to={'/mypage?review=' + encodeURIComponent(review.id)}
            state={{ fromLibrary: 'reviews', libraryContext }}>
            <b>딥리뷰</b>{review.title}
          </Link></div>
        </div>
      ))}
      {rows.map(({ thread, saved, reviews }) => (
        <div className="project-branch" key={thread.id}>
          <button type="button" onClick={() => follow('history', thread.id)}>{thread.title}</button>
          <div>
            {saved.length > 0 && <button type="button" onClick={() => follow('saved', thread.id)}>
              <b>저장 자료 {saved.length}건</b>{saved[0].title}
            </button>}
            {reviews.length > 0 && <button type="button" onClick={() => follow('reviews', thread.id)}>
              <b>딥리뷰 {reviews.length}건</b>{reviews[0].title}
            </button>}
          </div>
        </div>
      ))}
      {candidate && <p>아직 메모나 연결된 리뷰가 없는 자료 · <Link to={'/mypage?bookmark=' + encodeURIComponent(candidate.id)}
        state={{ fromLibrary: 'saved', libraryContext: { projectId: candidate.projectId, full: true } }}>{candidate.title} →</Link></p>}
    </details>
  );
}
