import type { Benchmark } from '../../api/researchBenchmarks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { Icon } from './HomeRow';
import { Mark, OpenBook } from './EvidenceArt';
import WorkspaceDocuments from './WorkspaceDocuments';
import WorkspaceSources, { CardExcerpt, type Material } from './WorkspaceSources';
import ResearchAgent, { type AgentPanel } from './ResearchAgent';
import NumericComparison from './NumericComparison';
import ExperimentEditor, { HistoricExperiment, PlanEvidence } from './ExperimentEditor';
import { experimentLines } from '../../utils/experimentPlan';
import type { TrialPlan } from './LabTrial';
import { blankExperiment, inputError } from '../../utils/experimentMath';
import ClaimReview from './ClaimReview';
import { blankClaim, claimReview } from '../../utils/claimReview';
import './ProjectWorkspace.css';
import './ExperimentEditor.css';

const tabs = ['자료와 질문', '근거 노트', '실험과 판단', '에이전트'] as const;
const fields = Object.keys(planFields) as (keyof ExperimentPlan)[];
type DecisionStatus = EvidenceDecision['status'];
export type WorkspaceStart = { tab: 0 | 1 } | { tab: 2; claim?: boolean } | { tab: 3; panel: AgentPanel };
type Props = { start?: WorkspaceStart; proposalId?: string; benchmark?: Benchmark; template?: TrialPlan; project: Project; linked: Material[]; close: () => void };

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
  const parts = ['# 연구 판단 기록', '', '## 현재 계획', ...plan(book), ...experimentLines(book.experiment, book.baseline)];
  for (const record of book.decisions) {
    parts.push('', '## ' + statuses[record.status] + ' · ' + record.created_at.slice(0, 10), '', plainMarkdown(record.text),
      '', ...plan(record.plan), ...experimentLines(record.experiment, record.plan.baseline), '', ...record.evidence.map(ref => {
        const n = cols.findIndex(c => c.key === ref.key);
        return '- ' + (n < 0 ? '연결 해제된 근거' : `근거 ${n + 1} · ${plainMarkdown(cols[n].title || '원문 확인 불가')}`);
      }));
  }
  return parts.join('\n') + '\n';
}

function PlanPanel({ book, selected, edit, status, setStatus, text, setText, revisit, replay, openClaim }: {
  book: Notebook; selected: EvidenceCard[]; edit: (next: Notebook) => void;
  status: DecisionStatus; setStatus: (v: DecisionStatus) => void; text: string;
  openClaim: () => void; setText: (v: string) => void; replay: () => void; revisit: (keys: string[]) => void;
}) {
  return <section className="ew-split ew-plan">
    <ExperimentEditor book={book} edit={edit} replay={replay} openClaim={openClaim}>
      <div className="ew-decision">
        <div className="ew-row">
          <h3 className="ew-title">새 판단 기록</h3>
          <select data-status={status} aria-label="판단 상태" value={status} onChange={event => setStatus(event.target.value as DecisionStatus)}>
            {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        <textarea aria-label="판단과 이유" rows={4} maxLength={2000} value={text} onChange={e => setText(e.target.value)}
          placeholder={status === 'experiment_result' ? '직접 실행한 조건, 측정값, 실행 기록 주소를 남기세요.' : '판단의 이유와 다음에 검증할 내용을 남기세요.'} />
        <p className="ew-caption">{selected.length ? '선택한 근거 ' + selected.length + '건과 현재 계획이 이력에 남습니다.' : '선택한 근거 없이 현재 계획과 판단만 기록합니다.'} 변경 사항은 새 기록으로 추가하세요.</p>
      </div>
    </ExperimentEditor>
    <div className="ew-rail">
      <PlanEvidence book={book} edit={edit} revisit={revisit} />
      <h3 className="ew-title">선택한 근거 <span className="ew-total">{selected.length}건</span></h3>
      {selected.length ? <ol className="ew-citations">{selected.map((card, i) =>
        <li key={card.key}><span className="ew-rank">{i + 1}</span>
          <div>{card.passage?.key === card.key && card.passage.row || card.title || '근거를 다시 확인하세요'}<small>
            {card.passage?.key === card.key && card.passage.row && card.title + ' · '}{card.passage?.page ? card.passage.page + '쪽 · ' : ''}{card.passage?.table || (i === 0 ? '비교 기준' : '비교 대상')}</small></div>
        </li>)}</ol> : <p className="ew-caption">근거 노트에서 비교할 근거를 선택하면 판단에 연결됩니다.</p>}
      <div className="ew-timeline">
        <h3 className="ew-title">판단 이력 · {book.decisions.length}건</h3>
        {!book.decisions.length && <div className="ew-timeline-empty"><Icon name="clock" /><p>첫 판단을 저장하면 당시의 계획과 근거를 다시 볼 수 있습니다.</p></div>}
        {[...book.decisions].reverse().map((d, index) => {
          const remaining = d.evidence.filter(ref => book.cards.some(card => card.key === ref.key));
          const date = new Date(d.created_at);
          return <details key={d.created_at + index} className="ew-history">
            <summary>
              <span className="ew-tag" data-status={d.status}>{statuses[d.status]}</span>
              <time dateTime={d.created_at} title={date.toLocaleString('ko-KR')}>{date.toLocaleDateString('ko-KR')}</time>
              <Mark name="down" size={16} />
            </summary>
            <p className="ew-quote">{d.text}</p>
            <dl>{fields.map(key => d.plan[key] && <div key={key}><dt>{planFields[key]}</dt><dd>{d.plan[key]}</dd></div>)}</dl>
            {d.experiment && <HistoricExperiment value={d.experiment} baseline={d.plan.baseline} />}
            {d.evidence.length > remaining.length && <p>노트에서 제거한 근거가 있습니다.</p>}
            {!!remaining.length && <button type="button" onClick={() => revisit(remaining.map(item => item.key))}>당시 근거 {remaining.length}건 보기</button>}
          </details>;
        })}
        {!!book.decisions.length && <details className="ew-history">
          <summary><Mark name="save" size={16} />판단 기록 내보내기<Mark name="down" size={16} /></summary>
          <p className="ew-caption">현재 계획과 이전 판단을 포함합니다. 공개하기 전 개인 메모를 확인하세요.</p>
          <textarea readOnly aria-label="판단 기록 Markdown" rows={6} value={decisionHistory(book, book.cards)} />
        </details>}
      </div>
    </div>
  </section>;
}

function NotebookEditor({ start, template, proposalId, benchmark, project, linked, close, initial, documents, docsFailed, reload }: Props & {
  initial: Notebook; documents: StoredDocument[]; docsFailed: boolean; reload: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [agentStart, setAgentStart] = useState<AgentPanel>(start?.tab === 3 ? start.panel : 'review');
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentBar, setAgentBar] = useState<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState(documents);
  const [book, setBook] = useState<Notebook>(() => template ? {
    ...initial, baseline: '제목만 검색', hypothesis: '초록을 포함하면 첫 결과 정답률이 높아진다.',
    controls: '같은 질문, 정답 문헌, 논문 목록과 수집 시점으로 첫 결과만 채점한다.',
    success_criteria: '평균 정답률 차이 ' + template.minimum + '%p 이상',
    experiment: { ...blankExperiment(), candidate: '제목과 초록 검색', metric: '첫 결과 정답률', unit: '%',
      direction: 'higher', minimum_gain: template.minimum, repetitions: template.repetitions },
  } : initial);
  const [saved, setSaved] = useState(initial);
  const [tab, setTab] = useState<number>(start?.tab ?? (initial.cards.length ? 1 : 0));
  const [status, setStatus] = useState<DecisionStatus>('proposed');
  const [text, setText] = useState('');
  const [claim, setClaim] = useState(blankClaim);
  const [claimOpen, setClaimOpen] = useState(start?.tab === 2 && !!start.claim);
  const [notes, setNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<'close' | 'reload' | 'claim'>();
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(template ? '측정값을 제외한 설계 초안입니다. 검토 후 저장하세요.' : '');
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Loading removes the dialog's original focus target. Establish a destination
    // only on mount, without intercepting subsequent movements inside the editor.
    const modal = scroll.current?.closest('dialog');
    const selected = modal?.querySelector<HTMLButtonElement>('.ra-options button[aria-pressed=true]')
      ?? modal?.querySelector<HTMLButtonElement>('.ew-tabs button[aria-pressed=true]');
    selected?.focus({ preventScroll: true });
  }, []);
  const busy = useRef(false);
  const materials: Material[] = [
    ...linked, ...book.documents.filter(d => d.available).map(d => ({ id: d.id, title: d.title, kind: 'document' as const })),
  ];
  const selected = book.comparison.flatMap(key => book.cards.filter(c => c.key === key));
  const edited = JSON.stringify(workspaceBody(book)) !== JSON.stringify(workspaceBody(saved));
  const reviewing = tab === 2 && claimOpen;
  const review = reviewing ? claimReview(book, saved, claim) : undefined;
  const hasClaim = !!(claim.claim || claim.basis || claim.limit || claim.stance || claim.keys.length);
  const dirty = !!text.trim() || edited || hasClaim;
  const actionable = review ? !edited && review.ready : !!text.trim() || edited;
  const unavailable = selected.some(c => !c.passage);
  const incompletePair = book.experiment?.source_keys.some(key => !book.comparison.includes(key));
  const problem = !reviewing && ((book.experiment && inputError(book.experiment))
    || (text.trim() && unavailable && '만료된 근거를 선택 해제해 주세요.')
    || (text.trim() && incompletePair && '실험에 연결된 두 근거를 선택하거나 실험과 판단에서 연결을 해제하세요.'));

  function go(next: number, start: 'review' | 'replay' = 'review') {
    if (next === 3) setAgentStart(start);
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
    setFeedback('노트에 담았습니다. 저장해 주세요.');
  }
  function link(pdf: StoredDocument) {
    edit({ ...book, documents: [...book.documents, { id: pdf.id, title: pdf.title, available: true }] });
  }
  async function save() {
    if (busy.current || !actionable || problem) return;
    busy.current = true;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const decision = review?.decision ?? (text.trim() ? { status, text: text.trim(), evidence: selected.map(cardLink) } : undefined);
      const result = await saveWorkspace(project.id, book, decision);
      setBook(result);
      setSaved(result);
      if (review) {
        setClaim(blankClaim);
        setClaimOpen(false);
        setFeedback(text.trim() ? '검토를 저장했습니다. 일반 판단 초안은 남아 있습니다.' : '원문 대조를 판단 이력에 추가했습니다.');
      } else {
        setText('');
        setStatus('proposed');
        setFeedback(hasClaim ? '저장했습니다. 원문 대조 초안은 남아 있습니다.'
          : decision ? '근거표와 판단을 저장했습니다.' : '근거표를 저장했습니다.');
      }
    } catch (cause) {
      const problem = (cause as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      setError(typeof problem === 'string' ? problem : '저장 결과를 확인하지 못했습니다. 다시 불러와 이전 기록을 확인하세요.');
    } finally { busy.current = false; setSaving(false); }
  }

  function leave(action: 'close' | 'reload') {
    if (saving || uploading || agentBusy) return;
    if (dirty) setConfirm(action);
    else if (action === 'close') close();
    else reload();
  }
  useEffect(() => {
    const modal = scroll.current?.closest('dialog');
    if (!modal) return;
    function cancel(event: Event) {
      event.preventDefault();
      if (uploading || saving || agentBusy) return;
      if (confirm) setConfirm(undefined);
      else if (dirty) setConfirm('close');
      else if (!saving) close();
    }
    modal.addEventListener('cancel', cancel);
    return () => modal.removeEventListener('cancel', cancel);
  }, [close, dirty, confirm, saving, uploading, agentBusy]);

  return <>
    <div className="ew-heading">
      <div className="ew-identity">
        <span className="ew-emblem"><Icon name="book" /></span>
        <div><h2 id="ew-title">연구 근거표</h2><span title={project.name}>{project.name}</span></div>
      </div>
      <nav className="ew-tabs" aria-label="근거표 작업">
        {tabs.map((name, i) => <button key={name} type="button" aria-pressed={tab === i} disabled={agentBusy || saving || !!confirm}
          onClick={() => go(i)}>
          {i === 0 ? <Icon name="search" /> : <Mark name={i === 1 ? 'notebook' : i === 2 ? 'flask' : 'spark'} />}
          {name}{i === 1 && !!book.cards.length && <span className="ew-tab-count">{book.cards.length}</span>}
        </button>)}
      </nav>
      <button className="ew-icon ew-close" type="button" aria-label="근거표 닫기" disabled={agentBusy || saving || uploading} onClick={() => leave('close')}><Mark name="close" size={22} /></button>
    </div>
    <div className="ew-body" ref={scroll}>
      <fieldset disabled={agentBusy || saving || !!confirm || uploading}>
        <section className="ew-gather" hidden={tab !== 0}>
          <WorkspaceSources projectId={project.id} initialQuestion={project.questions} materials={materials}
            cards={book.cards} add={add} compare={() => go(1)}>
          <WorkspaceDocuments onUpload={setUploading} linked={book.documents} documents={available} failed={docsFailed} link={link}
            created={doc => { setAvailable([doc, ...available]); link(doc); }}
            unlink={id => {
              if (book.cards.some(c => c.kind === 'document' && c.id === id)) {
                setError('이 PDF의 근거를 노트에서 먼저 제거하세요.'); return;
              }
              setError('');
              edit({ ...book, documents: book.documents.filter(d => d.id !== id) });
            }} />
          </WorkspaceSources>
        </section>
        {tab === 1 && (book.cards.length === 0 ? <div className="ew-welcome ew-no-cards">
          <OpenBook />
          <h3>첫 번째 근거를 담아 보세요</h3>
          <p>저장 자료, 딥리뷰, 내 PDF에서 필요한 문장이나 표를 찾을 수 있습니다.</p>
          <button className="ew-primary" type="button" onClick={() => go(0)}>자료 선택하기<Mark name="next" /></button>
        </div> : <section className="ew-split ew-notes">
          <div className="ew-rail" tabIndex={-1}>
            <div className="ew-row ew-note-top">
              <h3 className="ew-title">비교할 근거 <span className="ew-total">{selected.length} / 4</span></h3>
              {selected.length >= 2 && <button type="button" className="ew-jump" onClick={() => {
                const table = scroll.current?.querySelector<HTMLElement>('.ew-matrix-scroll');
                if (scroll.current) scroll.current.scrollTop = 0;
                table?.focus({ preventScroll: true });
              }}>비교표 보기 <span aria-hidden="true">↑</span></button>}
              <button type="button" className="ew-icon" title="근거 찾기" aria-label="근거 찾기" onClick={() => go(0)}><Mark name="add" /></button>
            </div>
            <p className="ew-caption">선택한 근거 중 첫 번째가 비교 기준입니다.</p>
            {book.cards.map((card, i) => {
              const n = book.comparison.indexOf(card.key);
              return <article key={card.key} className="ew-card" data-selected={n >= 0}>
                <div className="ew-row">
                  <label className="ew-check">
                    <input type="checkbox" checked={n >= 0} disabled={n < 0 && selected.length >= 4}
                      onChange={() => edit({ ...book, comparison: n < 0 ? [...book.comparison, card.key] : book.comparison.filter(k => k !== card.key) })} />
                    <span>{n >= 0 && <span className="ew-rank">{n === 0 ? '기준' : n + 1}</span>}{card.title || '원문 확인 불가'}</span>
                  </label>
                  <button type="button" className="ew-icon ew-remove" title="노트에서 제거" aria-label={(i + 1) + '번 근거 제거'}
                    disabled={book.experiment?.source_keys.includes(card.key)}
                    onClick={() => edit({ ...book, cards: book.cards.filter(c => c.key !== card.key),
                      comparison: book.comparison.filter(k => k !== card.key) })}><Mark name="trash" size={16} /></button>
                </div>
                {book.experiment?.source_keys.includes(card.key) && <button type="button" className="xp-source" onClick={() => go(2)}>
                  <Mark name="flask" size={14} />실험에 연결됨 · 관리
                </button>}
                <CardExcerpt card={card} compact />
                <label className="ew-memo">
                  <Mark name="pen" size={15} />
                  <textarea rows={1} maxLength={1000} value={card.note} placeholder="메모 남기기" aria-label={(i + 1) + '번 근거 메모'}
                    onChange={e => edit({ ...book, cards: book.cards.map(c => c.key === card.key ? { ...c, note: e.target.value } : c) })} />
                </label>
              </article>;
            })}
          </div>
          <div className="ew-main">
            <div className="ew-row">
              <h3 className="ew-title">근거 비교</h3>
              <button type="button" className="ew-next" onClick={() => go(2)}>실험과 판단 기록<Mark name="next" size={16} /></button>
            </div>
            <button type="button" className="ew-jump" onClick={() => {
              const rail = scroll.current?.querySelector<HTMLElement>('.ew-notes .ew-rail');
              rail?.scrollIntoView({ block: 'start' });
              rail?.focus({ preventScroll: true });
            }}>근거 선택 · {selected.length} / 4 <Mark name="down" size={15} /></button>
            {selected.length >= 2 && selected.some(c => c.passage?.type === 'table_cell') &&
              <NumericComparison book={book} selected={selected} hasDecision={!!text.trim()}
                edit={edit} design={() => go(2)} review={() => go(3)} />}
            <EvidenceMatrix cards={selected} />
            <div className="ew-actions ew-export">
              <label className="ew-check"><input type="checkbox" checked={notes} onChange={e => setNotes(e.target.checked)} />메모 포함</label>
              {(['csv', 'md'] as const).map(format => <button type="button" className="ew-secondary" key={format} disabled={!selected.length}
                onClick={() => download(selected, format, notes)}><Mark name="save" size={15} />{format === 'csv' ? 'CSV' : 'Markdown'} 저장</button>)}
            </div>
            <p className="ew-caption">발췌 원문이 포함됩니다. 공유 전 개인 자료를 확인하세요.</p>
          </div>
        </section>)}
        {tab === 3 && <ResearchAgent start={agentStart} proposalId={proposalId} benchmark={benchmark} id={project.id} book={book} question={project.questions || project.goal}
          dirty={dirty} go={go} onBusy={setAgentBusy} bar={agentBar} updated={(next, notice) => {
            setBook(next); setSaved(next); setFeedback(notice); setError('');
          }} />}
        {review && <ClaimReview book={book} draft={claim} review={review} edited={edited}
          discard={hasClaim ? () => setConfirm('claim') : undefined}
          change={next => { setClaim(next); setFeedback(''); }}
          back={() => { setClaimOpen(false); go(2); }} />}
        {tab === 2 && !claimOpen && <PlanPanel openClaim={() => { setClaimOpen(true); go(2); }}
          book={book} selected={selected} edit={edit} status={status}
          setStatus={setStatus} text={text} setText={setText}
          replay={() => go(3, 'replay')} revisit={keys => { edit({ ...book, comparison: keys }); go(1); }} />}
      </fieldset>
    </div>
    {tab === 3 && !dirty && !confirm ? <div className="ew-footer ra-bar" ref={setAgentBar} /> :
    <div className="ew-footer">
      {confirm === 'claim' ? <div role="alert" className="ew-actions">
        <span>원문 대조 초안만 지울까요?</span>
        <button type="button" onClick={() => setConfirm(undefined)}>초안 유지</button>
        <button type="button" onClick={() => {
          setClaim(blankClaim); setConfirm(undefined); setError(''); setFeedback('');
        }}>검토만 지우기</button>
      </div> : confirm ? <div role="alert" className="ew-actions">
        <span>저장하지 않은 변경 사항이 있습니다.</span>
        <button type="button" onClick={() => setConfirm(undefined)}>계속 편집</button>
        <button type="button" onClick={confirm === 'close' ? close : reload}>변경 버리기</button>
      </div> : <>
        <div className="ew-state" data-dirty={dirty}>{error ? <span role="alert">{error}</span> : <span role="status">
          {dirty ? <i /> : <Mark name={feedback ? 'check' : 'lock'} size={15} />}
          {feedback || (hasClaim && !reviewing ? '저장하지 않은 원문 대조 초안' : dirty ? '저장하지 않은 변경 사항' : '내 프로젝트에만 표시')}</span>}
          {problem && <span role="alert">{problem}</span>}</div>
        <button className="ew-reload" type="button" title="다시 불러오기" aria-label="다시 불러오기" disabled={agentBusy || saving || uploading} onClick={() => leave('reload')}><Mark name="refresh" size={16} /><span>다시 불러오기</span></button>
        <button type="button" className="ew-primary" disabled={agentBusy || saving || uploading || !actionable || !!problem} onClick={save}>
          <Mark name="check" size={17} />{saving ? '저장 중…' : reviewing ? '검토 기록 저장' : text.trim() ? '판단 추가 및 저장' : '근거표 저장'}
        </button>
      </>}
    </div>}
  </>;
}

function TemplateReview({ project, template, initial, proceed, cancel }: {
  project: Project; template: TrialPlan; initial: Notebook; proceed: (allow: boolean) => void; cancel: () => void;
}) {
  const blocked = initial.experiment || fields.some(field => initial[field]?.trim());
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { title.current?.focus(); }, []);
  return <section className="ew-template">
    <h2 ref={title} tabIndex={-1} id="ew-title">실험 설계 가져오기</h2>
    <p><b>{project.name}</b> 프로젝트에 적용할 초안입니다.</p>
    <dl>
      <dt>비교 방법</dt><dd>제목만 검색 → 제목과 초록 검색</dd>
      <dt>측정 지표</dt><dd>첫 결과 정답률</dd>
      <dt>최소 개선 폭</dt><dd>{template.minimum}%p</dd>
      <dt>계획한 반복</dt><dd>{template.repetitions}회</dd>
    </dl>
    <p>예제 측정값, 원문, 메모와 판정은 옮기지 않습니다.</p>
    {blocked ? <p role="alert">이미 작성한 설계가 있어 덮어쓸 수 없습니다.</p>
      : <p>다음 화면에서 내용을 수정하고 근거표를 저장할 수 있습니다.</p>}
    <div className="ew-actions">
      <button type="button" className="ew-secondary" onClick={cancel}>취소</button>
      <button type="button" className="ew-primary" onClick={() => proceed(!blocked)}>
        {blocked ? '기존 설계 열기' : '빈 설계에 가져오기'}
      </button>
    </div>
  </section>;
}

export default function ProjectWorkspace(props: Props) {
  const ref = useModalDialog();
  const [data, setData] = useState<{ initial: Notebook; documents: StoredDocument[]; docsFailed: boolean }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [applyTemplate, setApplyTemplate] = useState<boolean>();
  const preview = !!data && !!props.template && applyTemplate === undefined;
  function reload() {
    // Retrying an initial load must still show the transfer preview. A reload
    // after editing must always return the server copy without another import.
    if (data) setApplyTemplate(false);
    setData(undefined);
    setFailed(false);
    setAttempt(n => n + 1);
  }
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
    onCancel={event => { event.preventDefault(); if (!data || preview) props.close(); }}>
    {preview && data && props.template
      ? <TemplateReview project={props.project} template={props.template} initial={data.initial}
        proceed={setApplyTemplate} cancel={props.close} />
      : data ? <NotebookEditor {...props} {...data} template={applyTemplate ? props.template : undefined} reload={reload} /> : <div className="ew-empty">
      <h2 id="ew-title">연구 근거표</h2>
      {failed ? <p role="alert">불러오지 못했습니다. <button type="button" onClick={reload}>다시 시도</button></p>
        : <p role="status">자료 확인 중…</p>}
      <button type="button" onClick={props.close}>닫기</button>
    </div>}
  </dialog>;
}
