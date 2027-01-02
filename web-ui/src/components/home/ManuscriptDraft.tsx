import { useRef, useState, type ReactNode } from 'react';
import { createDocument, type StoredDocument } from '../../api/documents';
import { severities, type Claim, type Manuscript, type Severity } from '../../api/projectManuscript';
import { cardTitle, levels } from '../../utils/manuscriptRecord';
import type { LocalPdfText } from '../../utils/pdfText';
import type { EvidenceCard } from '../../utils/projectEvidence';
import { message } from '../../utils/researchInputs';
import { Mark } from './EvidenceArt';

const MAX_CLAIMS = 12;
const MAX_EVIDENCE = 4;

export function BySeverity<T extends { severity: Severity }>({ items, children }: {
  items: T[]; children: (item: T, index: number) => ReactNode;
}) {
  return levels.map(level => {
    const found = items.flatMap((item, index) => item.severity === level ? [children(item, index)] : []);
    return !!found.length && <section key={level} className="md-level" aria-label={severities[level]}>
      <h4>{severities[level]} <span className="ew-total">{found.length}건</span></h4>
      {found}
    </section>;
  });
}

function DraftSource({ current, documents, link, onUpload }: {
  current: Manuscript['document']; documents?: StoredDocument[];
  link: (doc: StoredDocument | null, created?: boolean) => void; onUpload: (value: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [prepared, setPrepared] = useState<LocalPdfText>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function prepare(file?: File) {
    if (!file) return;
    setPrepared(undefined);
    setError('');
    setBusy(true);
    try {
      const { readLocalPdf, readLocalText } = await import('../../utils/pdfText');
      if (/\.(?:md|tex|txt)$/i.test(file.name)) setPrepared(await readLocalText(file));
      else if (/\.pdf$/i.test(file.name)) setPrepared(await readLocalPdf(file));
      else setError('PDF, .md, .tex, .txt 파일만 올릴 수 있습니다.');
    } catch (cause) {
      setError(cause instanceof Error && cause.name === 'PdfTextError' ? cause.message : '원고 본문을 읽지 못했습니다.');
    } finally { setBusy(false); }
  }
  async function upload() {
    if (!prepared || busy) return;
    setBusy(true);
    setError('');
    onUpload(true);
    try {
      link(await createDocument(prepared), true);
      setPrepared(undefined);
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); onUpload(false); }
  }
  return <section className="md-stack" aria-label="연결한 원고">
    <h3 className="ew-title">원고</h3>
    {current ? <>
      <div className="ew-row">
        <div><strong>{current.title || '제목을 확인할 수 없는 원고'}</strong>
          {current.available && <p className="ew-caption">{current.page_count}쪽 · {current.char_count.toLocaleString('ko-KR')}자</p>}</div>
        <button type="button" onClick={() => link(null)}>연결 해제</button>
      </div>
      {!current.available && <p role="alert">본문 보관 기간이 끝났습니다 — 다시 올려 주세요.</p>}
    </> : <p className="ew-caption">연결한 원고가 없습니다. 원고를 연결하면 인용한 문장과 빠진 항목을 본문에서 확인합니다.</p>}
    <input hidden type="file" ref={input} aria-label="원고 파일" accept="application/pdf,.pdf,.md,.tex,.txt" onChange={event => {
      void prepare(event.target.files?.[0]);
      event.target.value = '';
    }} />
    {prepared ? <div className="md-stack">
      <p><strong>{prepared.title}</strong> · {prepared.pages.length}쪽, {prepared.pages.join('').length.toLocaleString('ko-KR')}자를 읽었습니다.</p>
      {prepared.pages.length < prepared.page_count
        && <p role="alert">전체 {prepared.page_count}쪽 중 앞 {prepared.pages.length}쪽만 읽었습니다. 나머지는 점검하지 못합니다.</p>}
      <div className="ew-actions">
        <button type="button" className="ew-secondary" disabled={busy} onClick={upload}>본문 저장 및 연결</button>
        <button type="button" disabled={busy} onClick={() => setPrepared(undefined)}>취소</button>
      </div>
    </div> : <button type="button" className="ew-secondary" disabled={busy} onClick={() => input.current?.click()}>
      <Mark name="upload" size={16} />원고 파일 선택
    </button>}
    {busy && <span role="status">처리 중…</span>}
    {error && <p role="alert">{error}</p>}
    {documents ? !!documents.length && <label className="md-field">보관한 문서에서 선택
      <select value={documents.some(doc => doc.id === current?.id) ? current?.id : ''}
        onChange={event => link(documents.find(doc => doc.id === event.target.value) ?? null)}>
        <option value="" disabled>문서를 선택하세요</option>
        {documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title} · {doc.page_count}쪽</option>)}
      </select>
    </label> : <p role="alert">보관한 문서 목록을 불러오지 못했습니다. 다시 불러오세요.</p>}
    <p className="ew-caption">PDF, .md, .tex, .txt를 지원합니다. 파일은 기기에 남고 승인한 본문만 마지막 이용 후 30일간 보관합니다. 인용문과 검토 의견은 회차나 프로젝트를 지울 때까지 남습니다. 프로젝트를 지우거나 판본을 바꿔도 이전 원고의 본문은 그 기한까지 남습니다. 바로 지우려면 홈 질문창의 ‘내 자료’ 단추로 여는 참조 자료 목록에서 ‘내 PDF’로 표시된 원고를 삭제하세요.</p>
  </section>;
}

function ClaimCard({ claim, n, where, cards, change, remove }: {
  claim: Claim; n: number; where: string; cards?: EvidenceCard[]; change: (next: Claim) => void; remove: () => void;
}) {
  return <article className="ew-card md-stack" aria-label={'주장 ' + n}>
    <div className="ew-row">
      <h4>주장 {n}</h4>
      <button type="button" className="ew-icon ew-remove" title="주장 지우기" aria-label={`주장 ${n} 지우기`} onClick={remove}><Mark name="trash" size={16} /></button>
    </div>
    <label className="md-field">주장 문장
      <textarea rows={2} maxLength={400} value={claim.text} onChange={e => change({ ...claim, text: e.target.value })} /></label>
    <label className="md-field">원고에서 이 주장을 밝힌 문장
      <textarea rows={2} maxLength={300} value={claim.quote} placeholder="원고의 문장을 그대로 옮기세요."
        onChange={e => change({ ...claim, quote: e.target.value })} /></label>
    {where && <p className="ew-caption">{where}</p>}
    <label className="md-field">내 자료의 근거
      <textarea rows={1} maxLength={300} value={claim.support} placeholder="표 번호, 결과 파일, 조건 (예: 표 3; results/summary.tsv)"
        onChange={e => change({ ...claim, support: e.target.value })} /></label>
    {!!claim.evidence.length && <ul className="md-evidence" aria-label="연결한 근거">{claim.evidence.map(key => {
      const title = cardTitle(key, cards);
      return <li key={key}><span>{title}</span>
        <button type="button" aria-label={`근거 연결 해제 · ${title}`}
          onClick={() => change({ ...claim, evidence: claim.evidence.filter(item => item !== key) })}>해제</button></li>;
    })}</ul>}
    {claim.evidence.length < MAX_EVIDENCE && !!cards?.length && <label className="md-field">근거 추가
      <select value="" onChange={e => change({ ...claim, evidence: [...claim.evidence, e.target.value] })}>
        <option value="" disabled>근거 노트에서 선택하세요</option>
        {cards.filter(card => !claim.evidence.includes(card.key)).map(card =>
          <option key={card.key} value={card.key}>{cardTitle(card.key, cards)}</option>)}
      </select></label>}
  </article>;
}

export default function ManuscriptDraft({ saved, shown, cards, documents, edit, link, onUpload }: {
  saved: Manuscript; shown: Manuscript; cards?: EvidenceCard[]; documents?: StoredDocument[];
  edit: (next: Partial<Manuscript>) => void; onUpload: (value: boolean) => void;
  link: (doc: StoredDocument | null, created?: boolean) => void;
}) {
  function where(claim: Claim) {
    if (!claim.quote.trim()) return '';
    if (!shown.document?.available) return '원고 본문을 연결하면 위치를 확인합니다.';
    const before = saved.claims.find(item => item.id === claim.id);
    if (shown.document.id !== saved.document?.id || claim.quote.trim() !== before?.quote) return '저장할 때 원고에서 위치를 확인합니다.';
    return claim.page ? 'p.' + claim.page : '현재 원고에서 찾지 못함';
  }
  function add() {
    let n = 1;
    while (shown.claims.some(claim => claim.id === 'c' + n)) n++;
    edit({ claims: [...shown.claims, { id: 'c' + n, text: '', evidence: [], support: '', quote: '', page: null }] });
  }
  const blind = shown.blind === saved.blind && shown.profile === saved.profile ? saved.blind_review
    : shown.blind === 'yes' || (shown.blind === '' && !!shown.profiles.find(item => item.id === shown.profile)?.blind);
  return <section className="ew-split">
    <div className="ew-rail md-stack">
      <DraftSource current={shown.document} documents={documents} link={link} onUpload={onUpload} />
      <label className="md-field">투고 유형
        <select value={shown.profile} onChange={e => edit({ profile: e.target.value })}>
          {shown.profiles.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
      <label className="md-field">익명 심사 여부
        <select value={shown.blind} onChange={e => edit({ blind: e.target.value as Manuscript['blind'] })}>
          <option value="">투고 유형 기본값</option>
          <option value="yes">익명 심사</option>
          <option value="no">익명 심사 아님</option>
        </select></label>
      {blind && <p className="ew-caption">익명 심사 점검을 함께 실행합니다. 감사의 글과 저자를 드러낼 수 있는 표현을 찾습니다.</p>}
      <label className="md-field">핵심 메시지
        <textarea rows={3} maxLength={300} value={shown.message} placeholder="이 논문이 말하려는 것을 한 문장으로 적으세요."
          onChange={e => edit({ message: e.target.value })} /></label>
    </div>
    <div className="ew-main">
      <div className="ew-row">
        <h3 className="ew-title">핵심 주장 <span className="ew-total">{shown.claims.length} / {MAX_CLAIMS}</span></h3>
        <button type="button" disabled={shown.claims.length >= MAX_CLAIMS} onClick={add}><Mark name="add" size={16} />주장 추가</button>
      </div>
      {!shown.claims.length && <p className="ew-caption">논문의 핵심 주장을 적고, 주장마다 원고의 문장과 근거 노트의 근거를 연결하세요.</p>}
      {!cards && <p role="alert">근거 노트를 불러오지 못해 근거 제목을 확인할 수 없습니다. 다시 불러오세요.</p>}
      {cards?.length === 0 && <p className="ew-caption">근거 노트가 비어 있습니다. 근거를 연결하려면 근거 노트에 먼저 담으세요.</p>}
      {shown.claims.map((claim, i) => <ClaimCard key={claim.id} claim={claim} n={i + 1} where={where(claim)} cards={cards}
        change={next => edit({ claims: shown.claims.map(item => item.id === claim.id ? next : item) })}
        remove={() => edit({ claims: shown.claims.filter(item => item.id !== claim.id) })} />)}
      <section className="md-part" aria-labelledby="md-lint">
        <h3 className="ew-title" id="md-lint">자동 점검 <span className="ew-total">{saved.lint.length}건</span></h3>
        <p className="ew-caption">정해진 규칙과 표현 일부만 찾습니다. 항목이 없다는 것이 원고에 문제가 없다는 뜻은 아닙니다. 마지막으로 저장한 내용이 기준입니다.</p>
        {!saved.document?.available && <p className="ew-caption">연결된 본문이 없어 원고는 점검하지 않았습니다.</p>}
        <BySeverity items={saved.lint}>{(item, i) => <article key={i} className="ew-card">
          <p>{item.comment}</p>
          {item.quote && <p className="ew-quote">{item.quote}</p>}
          {item.page && <p className="ew-caption">p.{item.page}</p>}
        </article>}</BySeverity>
      </section>
    </div>
  </section>;
}
