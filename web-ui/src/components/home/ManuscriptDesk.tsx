import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchMyDocuments, type StoredDocument } from '../../api/documents';
import {
  manuscriptPatch, readManuscript, removeRound, saveManuscript, type Manuscript, type Reply, type Round,
} from '../../api/projectManuscript';
import { readWorkspace } from '../../api/projectWorkspace';
import type { Project } from '../../api/researchProjects';
import { copyToClipboard } from '../../utils/clipboard';
import { cardTitle, cutReplies, manuscriptMarkdown, responseLetter } from '../../utils/manuscriptRecord';
import type { EvidenceCard } from '../../utils/projectEvidence';
import { message } from '../../utils/researchInputs';
import { downloadReferenceFile } from '../conversation/comparisonData';
import { Mark } from './EvidenceArt';
import { Icon } from './HomeRow';
import ManuscriptDraft from './ManuscriptDraft';
import ManuscriptReview, { SubmissionCheck } from './ManuscriptReview';
import { useModalDialog } from './useModalDialog';
import './ProjectWorkspace.css';
import './ManuscriptDesk.css';

const tabs = [['원고와 주장', 'notebook'], ['지도 검토', 'pen'], ['동료 심사', 'quote'], ['투고 점검', 'check']] as const;
type Props = { project: Project; close: () => void };
/** cards and documents are missing when their list could not be read. */
type Loaded = { initial: Manuscript; cards?: EvidenceCard[]; documents?: StoredDocument[] };

function Desk({ project, close, initial, cards, documents, reload }: Props & Loaded & { reload: () => void }) {
  const [saved, setSaved] = useState(initial);
  const [shown, setShown] = useState(initial);
  const [available, setAvailable] = useState(documents);
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'close' | 'reload' | Round>();
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const patch = manuscriptPatch(saved, shown);
  const dirty = Object.keys(patch).length > 0;
  const problem = patch.claims?.some(claim => !claim.text) ? '주장 문장을 입력하거나 빈 주장을 지우세요.'
    : patch.claims?.some(claim => claim.quote && claim.quote.length < 8) ? '원고의 문장은 8자 이상 그대로 옮기세요.' : '';
  const readable = !!saved.document?.available;

  useLayoutEffect(() => {
    // Loading replaced the dialog's first focus target.
    body.current?.closest('dialog')?.querySelector<HTMLButtonElement>('.ew-tabs button')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const modal = body.current?.closest('dialog');
    if (!modal) return;
    function cancel(event: Event) {
      event.preventDefault();
      if (busy) return;
      if (confirm) setConfirm(undefined);
      else if (dirty) setConfirm('close');
      else close();
    }
    modal.addEventListener('cancel', cancel);
    return () => modal.removeEventListener('cancel', cancel);
  }, [busy, close, confirm, dirty]);

  function edit(next: Partial<Manuscript>) {
    setShown(value => ({ ...value, ...next }));
    setFeedback('');
  }
  function link(doc: StoredDocument | null, created = false) {
    edit({ document: doc && (doc.id === saved.document?.id ? saved.document
      : { id: doc.id, title: doc.title, available: true, page_count: doc.page_count, char_count: doc.char_count }) });
    if (!doc || !created) return;
    setAvailable(list => [doc, ...list ?? []]);
    setFeedback('본문을 보관했습니다. 저장하면 이 프로젝트의 원고로 연결됩니다.');
  }
  function reply(id: string, response: Reply) {
    edit({ rounds: shown.rounds.map(round => ({
      ...round, findings: round.findings.map(finding => finding.id === id ? { ...finding, response } : finding),
    })) });
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try { await action(); } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  const save = () => run(async () => {
    const next = await saveManuscript(project.id, saved.revision, patch);
    setSaved(next);
    setShown(next);
    setFeedback('저장했습니다.');
  });
  const erase = (round: Round) => run(async () => {
    setConfirm(undefined);
    setSaved(await removeRound(project.id, round.id, saved.revision));
    // Other unsaved edits stay on screen.
    setShown(value => ({ ...value, rounds: value.rounds.filter(item => item.id !== round.id) }));
    setFeedback('검토 회차를 삭제했습니다.');
  });
  async function copy(text: string) {
    try {
      await copyToClipboard(text);
      setError('');
      setFeedback('요청 문장을 복사했습니다.');
    } catch { setError('복사하지 못했습니다. 문장을 직접 선택해 복사하세요.'); }
  }
  function leave(action: 'close' | 'reload') {
    if (dirty) setConfirm(action);
    else if (action === 'close') close();
    else reload();
  }

  return <>
    <div className="ew-heading">
      <div className="ew-identity">
        <span className="ew-emblem"><Icon name="doc" /></span>
        <div><h2 id="md-title">원고 검토대</h2><span title={project.name}>{project.name}</span></div>
      </div>
      <nav className="ew-tabs" aria-label="원고 검토 작업">
        {tabs.map(([name, icon], i) => <button key={name} type="button" aria-pressed={tab === i} disabled={busy || !!confirm}
          onClick={() => { setTab(i); if (body.current) body.current.scrollTop = 0; }}><Mark name={icon} />{name}</button>)}
      </nav>
      <button className="ew-icon ew-close" type="button" aria-label="원고 검토대 닫기" disabled={busy} onClick={() => leave('close')}><Mark name="close" size={22} /></button>
    </div>
    <div className="ew-body" ref={body}>
      <fieldset disabled={busy || !!confirm}>
        {tab === 0 && <ManuscriptDraft saved={saved} shown={shown} cards={cards} documents={available}
          edit={edit} link={link} onUpload={setBusy} />}
        {(tab === 1 || tab === 2) && <ManuscriptReview key={tab} team={tab === 1 ? 'advisor' : 'peer'} project={project.name}
          record={shown} readable={readable} reply={reply} remove={setConfirm} copy={copy} />}
        {tab === 3 && <SubmissionCheck record={shown} readable={readable} dirty={dirty}
          answer={(id, next) => edit({ checklist: shown.checklist.map(item => item.id === id ? { ...item, ...next } : item) })}
          save={() => downloadReferenceFile(manuscriptMarkdown(project.name, saved, key => cardTitle(key, cards)), '원고-검토-기록.md')}
          saveLetter={() => {
            downloadReferenceFile(responseLetter(saved), '심사-답변서.md');
            const cut = cutReplies(saved);
            setError(cut.length ? `‘반영 점검’ 표시부터의 글은 답변서에서 뺐습니다: ${cut.join(', ')}` : '');
          }} />}
      </fieldset>
    </div>
    <div className="ew-footer">
      {typeof confirm === 'object' ? <div role="alert" className="ew-actions">
        <span>‘{confirm.label || '이름 없는 회차'}’의 지적과 답변을 모두 삭제할까요? 되돌릴 수 없습니다.</span>
        <button type="button" autoFocus onClick={() => setConfirm(undefined)}>취소</button>
        <button type="button" onClick={() => erase(confirm)}>삭제</button>
      </div> : confirm ? <div role="alert" className="ew-actions">
        <span>저장하지 않은 변경 사항이 있습니다.</span>
        <button type="button" autoFocus onClick={() => setConfirm(undefined)}>계속 편집</button>
        <button type="button" onClick={confirm === 'close' ? close : reload}>변경 버리기</button>
      </div> : <>
        <div className="ew-state" data-dirty={dirty}>{error ? <span role="alert">{error}</span> : <span role="status">
          {dirty ? <i /> : <Mark name={feedback ? 'check' : 'lock'} size={15} />}
          {feedback || (dirty ? '저장하지 않은 변경 사항' : '내 프로젝트에만 표시')}</span>}
          {problem && <span role="alert">{problem}</span>}</div>
        <button className="ew-reload" type="button" title="다시 불러오기" aria-label="다시 불러오기" disabled={busy} onClick={() => leave('reload')}><Mark name="refresh" size={16} /><span>다시 불러오기</span></button>
        <button type="button" className="ew-primary" disabled={busy || !dirty || !!problem} onClick={save}>
          <Mark name="check" size={17} />{busy ? '처리 중…' : '저장'}
        </button>
      </>}
    </div>
  </>;
}

export default function ManuscriptDesk({ project, close }: Props) {
  const ref = useModalDialog();
  const [data, setData] = useState<Loaded>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  function reload() {
    setData(undefined);
    setFailed(false);
    setAttempt(n => n + 1);
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.allSettled([readManuscript(project.id, signal), readWorkspace(project.id, signal), fetchMyDocuments(signal)])
      .then(([record, book, docs]) => {
        if (signal.aborted) return;
        if (record.status === 'rejected') setFailed(true);
        else setData({
          initial: record.value,
          cards: book.status === 'fulfilled' ? book.value.cards : undefined,
          documents: docs.status === 'fulfilled' ? docs.value : undefined,
        });
      });
    return () => controller.abort();
  }, [project.id, attempt]);
  return <dialog className="ew-shell md-desk" ref={ref} aria-labelledby="md-title"
    onCancel={event => { event.preventDefault(); if (!data) close(); }}>
    {data ? <Desk project={project} close={close} {...data} reload={reload} /> : <div className="ew-empty">
      <h2 id="md-title">원고 검토대</h2>
      {failed ? <p role="alert">불러오지 못했습니다. <button type="button" onClick={reload}>다시 시도</button></p>
        : <p role="status">원고 기록 확인 중…</p>}
      <button type="button" onClick={close}>닫기</button>
    </div>}
  </dialog>;
}
