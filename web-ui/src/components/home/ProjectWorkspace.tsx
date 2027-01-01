import { useEffect, useRef, useState } from 'react';
import { fetchMyDocuments, type StoredDocument } from '../../api/documents';
import type { Project } from '../../api/researchProjects';
import {
  cardLink, planFields, readWorkspace, saveWorkspace, statuses, workspaceBody,
  type EvidenceDecision, type ExperimentPlan, type Notebook,
} from '../../api/projectWorkspace';
import { exportEvidence, type EvidenceCard } from '../../utils/projectEvidence';
import { plainMarkdown } from '../../utils/plainMarkdown';
import { useModalDialog } from './useModalDialog';
import EvidenceMatrix from './EvidenceMatrix';
import WorkspaceDocuments from './WorkspaceDocuments';
import WorkspaceSources, { CardExcerpt, type Material } from './WorkspaceSources';
import './ProjectWorkspace.css';

const tabs = ['자료와 질문', '근거 노트', '실험과 판단'] as const;
const fields = Object.keys(planFields) as (keyof ExperimentPlan)[];
const hints: ExperimentPlan = {
  hypothesis: '어떤 조건에서 무엇이 개선될까요?',
  baseline: '비교할 기존 방법과 기준값',
  controls: '모델 · 데이터셋 · 분할 · 예산 · 평가 절차',
  success_criteria: '예상 개선 폭과 허용할 비용',
};
type DecisionStatus = EvidenceDecision['status'];
type Props = { project: Project; linked: Material[]; close: () => void };

function download(cards: EvidenceCard[], format: 'md' | 'csv', notes: boolean) {
  const value = exportEvidence(cards, format, notes);
  const type = format === 'csv' ? 'text/csv' : 'text/markdown';
  const url = URL.createObjectURL(new Blob([format === 'csv' ? '\ufeff' : '', value], { type: type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '연구-근거표.' + format;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function decisionHistory(book: Notebook, cols: EvidenceCard[]): string {
  const plan = (p: ExperimentPlan) => fields.flatMap(k => p[k] ? [`- ${planFields[k]} · ${plainMarkdown(p[k])}`] : []);
  const parts = ['# 연구 판단 기록', '', '## 현재 계획', ...plan(book)];
  for (const record of book.decisions) {
    parts.push('', '## ' + statuses[record.status] + ' · ' + record.created_at.slice(0, 10), '', plainMarkdown(record.text),
      '', ...plan(record.plan), '', ...record.evidence.map(ref => {
        const n = cols.findIndex(c => c.key === ref.key);
        return '- ' + (n < 0 ? '연결 해제된 근거' : `근거 ${n + 1} · ${plainMarkdown(cols[n].title || '원문 확인 불가')}`);
      }));
  }
  return parts.join('\n') + '\n';
}

function PlanPanel({ book, selected, edit, status, setStatus, text, setText, revisit }: {
  book: Notebook; selected: EvidenceCard[]; edit: (next: Notebook) => void;
  status: DecisionStatus; setStatus: (v: DecisionStatus) => void; text: string;
  setText: (v: string) => void; revisit: (keys: string[]) => void;
}) {
  return <section className="ew-plan">
    <h3>실험 계획</h3>
    <div className="ew-plan-fields">
      {fields.map(key => <label key={key} className="ew-field">{planFields[key]}
        <textarea rows={2} placeholder={hints[key]} value={book[key]} maxLength={2000}
          onChange={e => edit({ ...book, [key]: e.target.value })} />
      </label>)}
    </div>
    <div className="ew-decision">
      <h3>새 판단 기록</h3>
      <p className="ew-caption">{selected.length ? '선택한 근거 ' + selected.length + '건과 현재 계획을 함께 기록합니다.' : '선택한 근거 없이 현재 계획과 판단만 기록합니다.'}
        {' '}저장한 판단은 이력에 남습니다. 변경 사항은 새 기록으로 추가하세요.</p>
      {selected.map((card, i) => <div className="ew-caption" key={card.key}>{i + 1}. {card.title || '근거를 다시 확인하세요'}</div>)}
      <select aria-label="판단 상태" value={status} onChange={event => setStatus(event.target.value as DecisionStatus)}>
        {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <textarea aria-label="판단과 이유" rows={3} maxLength={2000} value={text} onChange={e => setText(e.target.value)}
        placeholder={status === 'experiment_result' ? '직접 실행한 조건, 측정값, 실행 기록 주소를 남기세요.' : '이 결정을 내린 이유와 다음 검증 항목을 적어 주세요.'} />
    </div>
    <h3>판단 이력 · {book.decisions.length}건</h3>
    {[...book.decisions].reverse().map((d, index) => {
      const remaining = d.evidence.filter(ref => book.cards.some(card => card.key === ref.key));
      return <details key={d.created_at + index} className="ew-history">
        <summary>{statuses[d.status]} · {new Date(d.created_at).toLocaleString('ko-KR')}</summary>
        <p className="ew-quote">{d.text}</p>
        {fields.map(key => d.plan[key] && <p key={key}><b>{planFields[key]}</b> · {d.plan[key]}</p>)}
        {d.evidence.length > remaining.length && <p>노트에서 제거한 근거가 있습니다.</p>}
        {!!remaining.length && <button type="button" onClick={() => revisit(remaining.map(item => item.key))}>당시 근거 {remaining.length}건 보기</button>}
      </details>;
    })}
    {!!book.decisions.length && <details className="ew-history">
      <summary>판단 기록 내보내기</summary>
      <p className="ew-caption">현재 계획과 이전 판단을 포함합니다. 공개하기 전 개인 메모를 확인하세요.</p>
      <textarea readOnly aria-label="판단 기록 Markdown" rows={6} value={decisionHistory(book, book.cards)} />
    </details>}
  </section>;
}

function NotebookEditor({ project, linked, close, initial, documents, docsFailed, reload }: Props & {
  initial: Notebook; documents: StoredDocument[]; docsFailed: boolean; reload: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [available, setAvailable] = useState(documents);
  const [book, setBook] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [tab, setTab] = useState(initial.cards.length ? 1 : 0);
  const [status, setStatus] = useState<DecisionStatus>('proposed');
  const [text, setText] = useState('');
  const [notes, setNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<'close' | 'reload'>();
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const materials: Material[] = [
    ...linked, ...book.documents.filter(d => d.available).map(d => ({ id: d.id, title: d.title, kind: 'document' as const })),
  ];
  const selected = book.comparison.flatMap(key => book.cards.filter(c => c.key === key));
  const dirty = !!text.trim() || JSON.stringify(workspaceBody(book)) !== JSON.stringify(workspaceBody(saved));
  const unavailable = selected.some(c => !c.passage);

  function go(next: number) {
    setTab(next);
    if (scroll.current) scroll.current.scrollTop = 0;
  }
  function edit(next: Notebook) {
    setBook(next);
    setFeedback('');
  }
  function add(card: EvidenceCard) {
    if (book.cards.length >= 40 || book.cards.some(c => c.key === card.key)) return;
    const comparison = selected.length < 4 ? [...book.comparison, card.key] : book.comparison;
    edit({ ...book, cards: [...book.cards, card], comparison });
    setFeedback('근거를 담았습니다. 저장하면 다음에 다시 열 수 있습니다.');
  }
  function link(pdf: StoredDocument) {
    edit({ ...book, documents: [...book.documents, { id: pdf.id, title: pdf.title, available: true }] });
  }
  async function save() {
    if (busy.current || !dirty) return;
    busy.current = true;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const decision = text.trim() ? { status, text: text.trim(), evidence: selected.map(cardLink) } : undefined;
      const result = await saveWorkspace(project.id, book, decision);
      setBook(result);
      setSaved(result);
      setText('');
      setStatus('proposed');
      setFeedback(decision ? '근거표와 판단을 저장했습니다.' : '근거표를 저장했습니다.');
    } catch (cause) {
      const problem = (cause as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      setError(typeof problem === 'string' ? problem : '저장 결과를 확인하지 못했습니다. 다시 불러와 이전 기록을 확인하세요.');
    } finally { busy.current = false; setSaving(false); }
  }

  function leave(action: 'close' | 'reload') {
    if (saving || uploading) return;
    if (dirty) setConfirm(action);
    else if (action === 'close') close();
    else reload();
  }
  useEffect(() => {
    const modal = scroll.current?.closest('dialog');
    if (!modal) return;
    function cancel(event: Event) {
      event.preventDefault();
      if (uploading || saving) return;
      if (confirm) setConfirm(undefined);
      else if (dirty) setConfirm('close');
      else if (!saving) close();
    }
    modal.addEventListener('cancel', cancel);
    return () => modal.removeEventListener('cancel', cancel);
  }, [close, dirty, confirm, saving, uploading]);

  return <>
    <div className="ew-heading"><div><span>{project.name}</span><h2 id="ew-title">연구 근거표</h2></div>
      <button type="button" aria-label="근거표 닫기" disabled={saving || uploading} onClick={() => leave('close')}>×</button>
    </div>
    <nav className="ew-tabs" aria-label="근거표 작업">
      {tabs.map((name, i) => <button key={name} type="button" aria-pressed={tab === i}
        onClick={() => go(i)}>{name}{i === 1 ? ' ' + book.cards.length : ''}</button>)}
    </nav>
    <div className="ew-body" ref={scroll}>
      <fieldset disabled={saving || !!confirm || uploading}>
        <section hidden={tab !== 0}>
          <WorkspaceSources projectId={project.id} initialQuestion={project.questions} materials={materials}
            cards={book.cards} add={add} compare={() => go(1)} />
          <WorkspaceDocuments onUpload={setUploading} linked={book.documents} documents={available} failed={docsFailed} link={link}
            created={doc => { setAvailable([doc, ...available]); link(doc); }}
            unlink={id => {
              if (book.cards.some(c => c.kind === 'document' && c.id === id)) {
                setError('이 PDF의 근거를 노트에서 먼저 제거하세요.'); return;
              }
              setError('');
              edit({ ...book, documents: book.documents.filter(d => d.id !== id) });
            }} />
        </section>
        {tab === 1 && <section>
          <div className="ew-row"><h3>비교할 근거 · {selected.length} / 4</h3>
            <button type="button" onClick={() => go(0)}>+ 근거 찾기</button>
          </div>
          {!book.cards.length ? <div className="ew-empty">
            <h3>비교를 시작할 근거가 없습니다.</h3>
            <p>저장 자료, 딥리뷰, 내 PDF에서 필요한 문장이나 원문 표를 찾아 담으세요.</p>
            <button className="ew-primary" type="button" onClick={() => go(0)}>자료 선택하기</button>
          </div> : <>
            <div className="ew-row">
              <p className="ew-caption">첫 번째 선택이 기준입니다. 메모와 선택 순서는 저장 후 유지됩니다.</p>
              {selected.length >= 2 && <button type="button" onClick={() => {
                const table = scroll.current?.querySelector<HTMLElement>('.ew-matrix-scroll');
                table?.scrollIntoView({ block: 'start' });
                table?.focus({ preventScroll: true });
              }}>비교표 보기 ↓</button>}
            </div>
            {book.cards.map((card, i) => {
              const n = book.comparison.indexOf(card.key);
              return <article key={card.key} className="ew-card">
                <div className="ew-row"><label className="ew-check">
                  <input type="checkbox" checked={n >= 0} disabled={n < 0 && selected.length >= 4}
                    onChange={() => edit({ ...book, comparison: n < 0 ? [...book.comparison, card.key] : book.comparison.filter(k => k !== card.key) })} />
                  {n >= 0 && <span className="ew-chip">{n === 0 ? '기준' : n + 1}</span>}{card.title || '원문 확인 불가'}
                </label>
                <button type="button" onClick={() => edit({ ...book, cards: book.cards.filter(c => c.key !== card.key),
                  comparison: book.comparison.filter(k => k !== card.key) })}>제거</button></div>
                <CardExcerpt card={card} />
                <textarea rows={1} maxLength={1000} value={card.note} placeholder="이 근거에 대한 메모" aria-label={(i + 1) + '번 근거 메모'}
                  onChange={e => edit({ ...book, cards: book.cards.map(c => c.key === card.key ? { ...c, note: e.target.value } : c) })} />
              </article>;
            })}
            <EvidenceMatrix cards={selected} />
            <div className="ew-actions">
              <button type="button" className="ew-primary" onClick={() => go(2)}>실험과 판단 기록</button>
              <label className="ew-check"><input type="checkbox" checked={notes} onChange={e => setNotes(e.target.checked)} />메모 포함</label>
              {(['csv', 'md'] as const).map(format => <button type="button" key={format} disabled={!selected.length}
                onClick={() => download(selected, format, notes)}>{format === 'csv' ? 'CSV' : 'Markdown'} 저장</button>)}
            </div>
            <p className="ew-caption">파일에는 선택한 발췌가 포함됩니다. 개인 자료를 공유하기 전에 내용을 확인하세요.</p>
          </>}
        </section>}
        {tab === 2 && <PlanPanel book={book} selected={selected} edit={edit} status={status}
          setStatus={setStatus} text={text} setText={setText}
          revisit={keys => { edit({ ...book, comparison: keys }); go(1); }} />}
      </fieldset>
    </div>
    <div className="ew-footer">
      {confirm ? <div role="alert" className="ew-actions">
        <span>저장하지 않은 변경 사항이 있습니다.</span>
        <button type="button" onClick={() => setConfirm(undefined)}>계속 편집</button>
        <button type="button" onClick={confirm === 'close' ? close : reload}>변경 버리기</button>
      </div> : <>
        <div>{error ? <span role="alert">{error}</span> : <span role="status">{feedback || (dirty ? '저장 전 변경 사항' : '내 프로젝트에만 표시')}</span>}
          {text.trim() && unavailable && <span role="alert">만료된 근거를 선택 해제해 주세요.</span>}</div>
        <button type="button" disabled={saving || uploading} onClick={() => leave('reload')}>다시 불러오기</button>
        <button type="button" className="ew-primary" disabled={saving || uploading || !dirty || (!!text.trim() && unavailable)} onClick={save}>
          {saving ? '저장 중…' : text.trim() ? '판단 추가 및 저장' : '근거표 저장'}
        </button>
      </>}
    </div>
  </>;
}

export default function ProjectWorkspace(props: Props) {
  const ref = useModalDialog();
  const [data, setData] = useState<{ initial: Notebook; documents: StoredDocument[]; docsFailed: boolean }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  function reload() { setData(undefined); setFailed(false); setAttempt(n => n + 1); }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.allSettled([readWorkspace(props.project.id, signal), fetchMyDocuments(signal)]).then(([book, docs]) => {
      if (signal.aborted) return;
      if (book.status === 'rejected') setFailed(true);
      else setData({ initial: book.value, documents: docs.status === 'fulfilled' ? docs.value : [], docsFailed: docs.status === 'rejected' });
    });
    return () => controller.abort();
  }, [props.project.id, attempt]);
  return <dialog className="ew-shell" ref={ref} aria-labelledby="ew-title"
    onCancel={event => { event.preventDefault(); if (!data) props.close(); }}>
    {data ? <NotebookEditor {...props} {...data} reload={reload} /> : <div className="ew-empty">
      <h2 id="ew-title">연구 근거표</h2>
      {failed ? <p role="alert">불러오지 못했습니다. <button type="button" onClick={reload}>다시 시도</button></p>
        : <p role="status">자료 확인 중…</p>}
      <button type="button" onClick={props.close}>닫기</button>
    </div>}
  </dialog>;
}
