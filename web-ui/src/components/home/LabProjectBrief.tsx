import { useEffect, useState } from 'react';
import type { Project } from '../../api/researchProjects';
import { readWorkspace, statuses, type Notebook } from '../../api/projectWorkspace';
import { Mark } from './EvidenceArt';

function Progress({ id }: { id: string }) {
  const [book, setBook] = useState<Notebook>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readWorkspace(id, controller.signal).then(data => {
      if (!controller.signal.aborted) setBook(data);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [id]);
  if (failed) return <p role="alert">저장한 기록을 읽지 못했습니다. 접었다가 다시 열어 주세요.</p>;
  if (!book) return <p role="status">저장한 기록 확인 중…</p>;
  const experiment = book.experiment;
  const latest = book.decisions.at(-1);
  const usable = book.cards.filter(card => card.passage?.key === card.key).length;
  const measured = experiment?.runs.filter(r => r.baseline !== '' && r.candidate !== '').length ?? 0;
  return <dl className="lab-records">
    <div><dt>연구 가설</dt><dd>{book.hypothesis || '미작성'}</dd></div>
    <div><dt>근거 노트</dt><dd>발췌 확인 가능 {usable}건{usable !== book.cards.length && ' · 확인 불가 ' + (book.cards.length - usable) + '건'}</dd></div>
    <div><dt>실험 측정</dt><dd>{experiment
      ? (experiment.metric || '지표 미정') + ' · 두 값 입력 ' + measured + ' / ' + experiment.repetitions + '회'
      : '저장된 실험이 없습니다.'}</dd></div>
    <div><dt>최근 판단</dt><dd>{latest ? <><b>{statuses[latest.status]}</b> {latest.text}</> : '기록 없음'}</dd></div>
  </dl>;
}

function ContextLine({ label, value }: { label: string; value: string }) {
  const [expanded, setExpanded] = useState(false);
  const letters = Array.from(value.trim());
  if (!letters.length) return null;
  return <div><dt>{label}</dt><dd>{expanded || letters.length <= 100 ? value.trim() : letters.slice(0, 100).join('') + '…'}
    {letters.length > 100 && <button type="button" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '접기' : '더 보기'}</button>}
  </dd></div>;
}

export default function LabProjectBrief({ project, edit, editing }: { project: Project; edit: () => void; editing: boolean }) {
  const [show, setShow] = useState(false);
  return <section className="lab-brief" aria-label="연구 현황">
    <dl>
      {project.questions.trim() ? <ContextLine label="연구 질문" value={project.questions} />
        : <div><dt>연구 질문</dt><dd><button type="button" onClick={edit}>첫 질문 작성하기 <Mark name="pen" size={14} /></button></dd></div>}
      <ContextLine label="확인할 쟁점" value={project.conflicts} />
      <ContextLine label="주요 발견" value={project.findings} />
    </dl>
    <button type="button" className="lab-progress" aria-expanded={show} onClick={() => setShow(!show)}>
      {show ? '저장한 기록 접기' : '저장한 실험·판단 보기'} <Mark name="down" size={16} />
    </button>
    {show && !editing && <Progress id={project.id} />}
  </section>;
}
