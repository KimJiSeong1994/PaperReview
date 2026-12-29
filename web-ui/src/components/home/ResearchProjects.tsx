import { useEffect, useRef, useState } from 'react';
import { deleteProject, saveProject, type Project, type ProjectBody, type ProjectLink } from '../../api/researchProjects';
import { Link } from 'react-router-dom';
import { Icon } from './HomeRow';
import { categories, type Category } from './libraryConnections';
import type { useProjects } from './useProjects';
import './ResearchProjects.css';

export type ProjectItems = Record<Category, { id: string; title: string }[]>;
const titles = { history: '대화', saved: '저장 자료', reviews: '딥리뷰' };
const fields = [
  ['goal', '연구 목표', 2000], ['findings', '주요 발견', 6000], ['conflicts', '서로 다른 결과와 조건', 3000],
  ['questions', '미해결 질문', 3000],
] as const;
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

interface Props {
  state: ReturnType<typeof useProjects>;
  items: ProjectItems;
  onSelect: (id?: string, target?: Category) => void;
  loading: boolean;
  incomplete: boolean;
}

export function ProjectDialog({ state, items, onSelect, loading, incomplete }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const { projects, setProjects, setPicker } = state;
  const [editing, setEditing] = useState<Project>();
  const [form, setForm] = useState<ProjectBody | null>(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<Category>('history');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [leaving, setLeaving] = useState<'close' | 'list'>();
  const [restored, setRestored] = useState(false);
  const [stored, setStored] = useState(false);
  const [baseRevision, setBaseRevision] = useState(0);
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
    if (target === 'close') setPicker(false);
    else setForm(null);
  }
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);

  function edit(project?: Project) {
    setEditing(project);
    const draft = readDraft(project);
    const outdated = !!draft && draft.revision !== (project?.revision ?? 0);
    setForm(draft?.body ?? projectBody(project));
    setBaseRevision(draft?.revision ?? project?.revision ?? 0);
    setRestored(!!draft);
    setStored(!!draft);
    setConflict(outdated);
    setError(outdated ? '이 초안을 쓰는 동안 다른 화면에서 프로젝트를 수정했습니다. 원본을 덮어쓰지 않고 사본에 저장할 수 있어요.' : '');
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
  const rows = items[kind].filter(e => !search.trim() || e.title.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <dialog ref={ref} className="library-dialog project-dialog" aria-labelledby="project-title"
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
                <strong>{project.name}</strong><small>{project.entries.length}건 · {project.goal || '목표 미작성'}</small>
              </button>
              <button type="button" onClick={() => edit(project)} aria-label={project.name + ' 편집'}>편집</button>
            </div>
          ))}
        </>
      ) : (
        <form onSubmit={e => { e.preventDefault(); void submit(); }}>
          <fieldset disabled={busy || !!leaving}>
            {restored && dirty && <p role="status">이 탭에서 작성하던 초안을 복원했어요.</p>}
            <label>프로젝트 이름<input type="text" required maxLength={140} value={form.name}
              onChange={e => change({ ...form, name: e.target.value })} placeholder="예) 검색 품질과 비용 비교" /></label>
            {fields.map(([key, label, max]) => (
              <label key={key}>{label}<textarea rows={2} value={form[key]} maxLength={max}
                onChange={e => change({ ...form, [key]: e.target.value })} /></label>
            ))}
            <h3>연결한 자료 {selected.size}건</h3>
            <div className="project-kinds">{categories.map(key => (
              <button key={key} type="button" aria-pressed={kind === key}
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
              {editing && !conflict && <button type="button" onClick={() => setConfirmDelete(true)}>프로젝트 삭제</button>}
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

export function ProjectOverview({ project, clear, onQuestion, open }: {
  project: Project; clear: () => void; onQuestion: (draft: string) => void; open: () => void;
}) {
  return (
    <section className="project-overview" aria-label="현재 프로젝트">
      <header><strong><Icon name="library" />{project.name}</strong><button type="button" onClick={clear}>전체 연구 ×</button></header>
      <p>{project.goal || '연구 목표를 추가해 보세요.'}</p>
      {(project.findings || project.conflicts || project.questions) && (
        <details>
          <summary>발견과 미해결 질문</summary>
          {fields.slice(1).map(([key, label]) => project[key] && (
            <div key={key}><h3>{label}</h3><p>{project[key]}</p></div>
          ))}
          {project.questions && <>
            <p>목표와 메모를 편집할 수 있는 초안으로 가져옵니다. 연결 자료 원문은 포함되지 않아요.</p>
            <button type="button" onClick={() => onQuestion([
              `프로젝트 · ${project.name}`,
              ...fields.filter(([key]) => project[key]).map(([key, label]) => `${label}\n${project[key]}`),
            ].join('\n\n'))}>질문 초안 열기 →</button>
          </>}
        </details>
      )}
      <button type="button" onClick={open}>프로젝트 및 연결 자료 관리 →</button>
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
