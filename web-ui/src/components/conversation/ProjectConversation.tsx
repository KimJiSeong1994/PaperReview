import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { addProjectPapers, type ThreadProject } from '../../api/projectDialogue';
import type { ResearchSource } from '../../types';
import { useModalDialog } from '../home/useModalDialog';
import { LabIcon } from '../home/LabIcon';
import { paperYear, type TurnResults } from './conversationBlocks';
import './ProjectConversation.css';

type Props = {
  project: ThreadProject;
  id: string;
  latest?: TurnResults & { turnId: string };
  busy: boolean;
  draft: (question: string, source?: ResearchSource) => boolean;
};

const lab = '/mypage?library=lab';
const preserve = '입력 중인 질문이나 첨부 자료가 있어요. 내용을 확인하고 직접 이어서 질문해 주세요.';

function SelectPapers({ project, id, latest, close, saved, draft }: Omit<Props, 'latest' | 'busy'> & {
  latest: TurnResults & { turnId: string }; close: () => void; saved: (version: number) => void;
}) {
  const dialog = useModalDialog();
  const [ranks, setRanks] = useState<number[]>([]);
  const [links, setLinks] = useState<string[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const { papers, query } = latest.search;

  async function save() {
    if (!ranks.length || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    try {
      const result = await addProjectPapers(project, id, latest.seq, ranks, controller.signal);
      if (controller.signal.aborted) return;
      saved(result.project_revision);
      setLinks(result.bookmark_ids);
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { response?: { status: number } }).response?.status;
      setError(status === 409 || status === 404
        ? '프로젝트나 검색 결과가 변경됐습니다. 대화를 다시 불러온 뒤 선택해 주세요.'
        : '저장 여부를 확인할 수 없습니다. 내 연구의 저장 자료를 확인해 주세요.');
    } finally {
      if (!controller.signal.aborted) { request.current = null; setPending(false); }
    }
  }

  function ask() {
    const selected = ranks.map(i => i + '번').join(', ');
    const task = ranks.length > 1 ? '연구 방법과 한계를 비교하고' : '검증한 가설과 한계를 짚고';
    const source: ResearchSource = {
      kind: 'results', id: latest.turnId, search_seq: latest.seq, paper_indices: ranks, title: selected,
    };
    if (draft(selected + ' 논문에서 ' + task + ' 내 연구에서 검증할 실험을 제안해 줘.', source)) close();
    else setError(preserve);
  }

  return <dialog ref={dialog} className="pc-dialog" aria-label="연구할 논문 선택"
    onCancel={e => { e.preventDefault(); if (!pending) close(); }}>
    <div className="pc-top">
      <h2>연구할 논문 선택</h2>
      <button type="button" aria-label="연구할 논문 선택 닫기" disabled={pending} onClick={close}>닫기</button>
    </div>
    <p>최근 검색 · {query}
      {latest.search.degraded?.includes('source_incomplete') ? ' · 일부 출처 미응답'
        : latest.search.partial ? ' · 일부 결과만 표시' : ''}</p>
    <div className="pc-list">
      {papers.map((paper, index) => {
        const rank = index + 1;
        const selected = ranks.includes(rank);
        return <label key={rank}>
          <input type="checkbox" checked={selected} disabled={!!links || pending || (!selected && ranks.length >= 4)}
            onChange={() => {
              setRanks(selected ? ranks.filter(r => r !== rank) : [...ranks, rank]);
              setError('');
            }} />
          <span><b>{rank}번 · {paper.title}</b>
            <small>{[paperYear(paper.year), paper.source, typeof paper.abstract === 'string' && paper.abstract.trim() ? '초록 포함' : '서지 정보만'].filter(Boolean).join(' · ')}</small>
          </span>
        </label>;
      })}
    </div>
    {links ? <p role="status">{links.length}편을 ‘{project.name}’에 연결했습니다. 연구실에서 근거를 확인하고 검토를 실행하세요.</p>
      : <p>최대 4편 · 저장하면 서지 정보와 제공된 초록이 내 저장 자료와 이 프로젝트에 추가됩니다.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="pc-actions">
      <button type="button" disabled={!ranks.length || pending} onClick={ask}>후속 질문 작성</button>
      {links ? <Link className="pc-main" to={lab} state={{ projectId: project.id, conversationPapers: links }}>
        연구 에이전트로 검토
      </Link> : <button type="button" className="pc-main" disabled={!ranks.length || pending} onClick={() => void save()}>
        {pending ? '저장 중…' : '프로젝트에 저장' + (ranks.length ? ' · ' + ranks.length + '편' : '')}
      </button>}
    </div>
  </dialog>;
}

export default function ProjectConversation({ project, id, latest, busy, draft }: Props) {
  const [revision, setRevision] = useState(project.revision);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  if (busy && notice) setNotice('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return <section className="project-conversation" aria-label="연구 프로젝트 대화">
    <div className="pc-row">
      <Link to={lab} state={{ projectId: project.id }} title={project.name}>
        <LabIcon name="folder" size={15} /><span>{project.name}</span>
      </Link>
      <button type="button" disabled={busy} title="저장한 실험 결과를 검토할 질문 작성"
        onClick={() => setNotice(draft('저장한 실험 결과를 검토해 줘.')
          ? '이대로 보내면 서버에서 수치를 계산하고 요약을 대화에 저장합니다.' : preserve)}>실험 검토</button>
      {latest?.search.papers.length ? <button type="button" disabled={busy} onClick={() => setOpen(true)}>
        논문 선택·저장
      </button> : <button type="button" disabled={busy}
        onClick={() => setNotice(draft('지금까지 논의한 주제와 관련된 논문을 찾아 줘.') ? '' : preserve)}>논문 찾기</button>}
    </div>
    {notice && !busy && <p role="status">{notice}</p>}
    {open && latest && <SelectPapers key={latest.seq} project={{ ...project, revision: Math.max(revision, project.revision) }}
      id={id} latest={latest} draft={draft} close={() => setOpen(false)} saved={setRevision} />}
  </section>;
}
