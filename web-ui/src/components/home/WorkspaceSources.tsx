import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './HomeRow';
import { Excerpt } from './EvidenceMatrix';
import { Mark, OpenBook } from './EvidenceArt';
import { getDocumentPage } from '../../api/documents';
import type { EvidenceResults } from '../../api/projectWorkspace';
import { askWorkspace, prepareWorkspaceSearch } from '../../api/projectWorkspace';
import { evidenceColumn, type EvidenceCard, type EvidenceRef } from '../../utils/projectEvidence';

export type Material = EvidenceRef & { title: string };
const sourceName = { bookmark: '저장 자료', review: '딥리뷰', document: '내 PDF' };
const fallback = {
  unavailable: '서버에 의미 검색 모델이 준비되지 않았습니다.',
  busy: '다른 의미 검색을 처리 중입니다.',
  too_long: '의미 검색은 질문 300자까지 지원합니다.',
  insufficient: '비교할 발췌나 검색어가 부족합니다.',
  error: '의미 검색을 완료하지 못했습니다.',
};

function SearchNotice({ info }: { info: EvidenceResults['search_info'] }) {
  if (!info) return <p role="status">의미 검색 적용 여부를 확인할 수 없습니다.</p>;
  return <p role="status" className="ew-caption">{info.mode === 'hybrid' && info.reason === 'ok'
    ? '통합 검색 · 발췌 ' + info.candidate_count + '건의 의미와 용어를 비교했습니다.'
    : (info.reason === 'ok' ? '' : fallback[info.reason]) + ' 용어 검색 결과를 표시합니다.'}</p>;
}

const refKey = (r: EvidenceRef) => r.kind + ':' + r.id;

export function SourcePage({ card }: { card: EvidenceCard }) {
  const [text, setText] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const page = card.passage?.page;
  if (card.kind !== 'document' || !page) return null;
  async function open() {
    if (text != null) { setText(undefined); return; }
    if (!page || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const data = await getDocumentPage(card.id, page, controller.signal);
      if (!controller.signal.aborted) setText(data.text);
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <>
    <button type="button" disabled={busy} aria-expanded={text != null} onClick={open}>
      {busy ? '확인 중…' : text != null ? '본문 접기' : page + '쪽 본문 확인'}
    </button>
    {failed && <p role="alert">삭제되었거나 만료된 PDF인지 확인하세요.</p>}
    {text != null && <div className="ew-page" tabIndex={0} aria-label={page + '쪽 본문'}>{text}</div>}
  </>;
}

export function CardExcerpt({ card, compact = false }: { card: EvidenceCard; compact?: boolean }) {
  const { fields } = evidenceColumn(card, null, false);
  return <>
    <div className="ew-provenance"><span>{fields[0][1]}</span>{fields[1][1] !== card.title && <span>{fields[1][1]}</span>}</div>
    <Excerpt text={fields[2][1]} shorten={compact} />
    <SourcePage card={card} />
    {card.passage && card.kind !== 'document' &&
      <a className="ew-open" target="_blank" rel="noreferrer"
        href={'/mypage?' + (card.kind === 'bookmark' ? 'bookmark' : 'review') + '=' + encodeURIComponent(card.id)}>
        {card.kind === 'bookmark' ? '저장 자료 열기 ↗' : '딥리뷰 열기 ↗'}
      </a>}
  </>;
}

export default function WorkspaceSources({ projectId, initialQuestion, materials, cards, add, compare, children }: {
  children: ReactNode;
  projectId: string; initialQuestion: string; materials: Material[]; cards: EvidenceCard[];
  add: (card: EvidenceCard) => void; compare: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [term, setTerm] = useState('');
  const [question, setQuestion] = useState(initialQuestion.slice(0, 2000));
  const [semantic, setSemantic] = useState(false);
  const [preparing, setPreparing] = useState(false);
  useEffect(() => {
    if (!semantic) return;
    const controller = new AbortController();
    // Preparation is best effort. The authenticated query always checks model availability again.
    void prepareWorkspaceSearch(projectId, controller.signal).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) setPreparing(false);
    });
    return () => controller.abort();
  }, [projectId, semantic]);
  const [synthesize, setSynthesize] = useState(false);
  const [response, setResult] = useState<EvidenceResults>();
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const sources = selected.flatMap(key => materials.filter(m => refKey(m) === key));
  const result = response?.sources.every((s, i) => sources[i] && refKey(sources[i]) === refKey(s))
    && response.sources.length === sources.length ? response : undefined;
  const visible = materials.filter(m => m.title.toLowerCase().includes(term.trim().toLowerCase()));
  useEffect(() => {
    if (result && resultHeading.current?.getClientRects().length) resultHeading.current.focus();
  }, [result]);
  const canQuery = sources.length > 0 && sources.length <= 4 && question.trim().length > 0 && !busy;
  async function query() {
    if (!canQuery) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setResult(undefined);
    setBusy(true);
    try {
      const data = await askWorkspace(projectId, sources, question.trim(), synthesize, controller.signal, semantic);
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) setError('선택한 자료와 접근 권한을 확인한 뒤 다시 시도하세요.');
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <div className="ew-split ew-sources">
    <div className="ew-rail">
      <fieldset disabled={busy}>
        <legend className="ew-title">연구 자료 <span className="ew-total">{sources.length} / 4</span></legend>
        <p className="ew-caption">질문에 사용할 자료를 선택하세요.</p>
        {materials.length > 6 && <input type="search" aria-label="자료 찾기" value={term} placeholder="제목으로 찾기"
          onChange={event => setTerm(event.target.value)} />}
        <div className="ew-pick">
          {visible.map(item => {
            const key = refKey(item);
            const active = selected.includes(key);
            return <label key={key} data-kind={item.kind}>
              <span className="ew-type"><Icon name={item.kind === 'document' ? 'doc' : item.kind} /></span>
              <span><small>{sourceName[item.kind]}</small>{item.title}</span>
              <input type="checkbox" checked={active} disabled={!active && sources.length >= 4}
                onChange={() => { setResult(undefined); setSelected(active ? selected.filter(v => v !== key) : [...selected, key]); }} />
            </label>;
          })}
          {!visible.length && <p className="ew-caption">{term ? '일치하는 자료가 없습니다.' : '자료 관리에서 논문과 리뷰를 연결하거나 내 PDF를 추가하세요.'}</p>}
        </div>
      </fieldset>
      {children}
    </div>
    <div className="ew-main ew-inquiry">
      <fieldset disabled={busy}>
        <label className="ew-title" htmlFor="ew-question">연구 질문</label>
        <div className="ew-composer">
          <textarea id="ew-question" rows={3} maxLength={2000} value={question} placeholder="두 논문의 데이터셋과 평가 지표는 어떻게 다른가요?"
            onChange={event => { setQuestion(event.target.value); setResult(undefined); }} />
          <div className="ew-row">
            <label className="ew-check ew-switch">
              <input type="checkbox" checked={semantic} aria-describedby="ew-meaning"
                onChange={event => { setSemantic(event.target.checked); setPreparing(event.target.checked); setResult(undefined); }} />
              의미 검색
            </label>
            <label className="ew-check ew-switch">
              <input type="checkbox" checked={synthesize}
                onChange={event => { setSynthesize(event.target.checked); setResult(undefined); }} />
              AI 답변 함께 받기
            </label>
            {busy ? <button type="button" className="ew-secondary" disabled>근거 확인 중…</button>
              : <button type="button" className="ew-primary" onClick={query} disabled={!canQuery}><Icon name="search" />선택 자료에서 찾기</button>}
          </div>
        </div>
        <p className="ew-caption" id="ew-meaning" hidden={!semantic}>
          {preparing && !busy && !result && <span role="status">서버에서 모델을 준비하고 있습니다. 지금 질문을 입력해도 됩니다. </span>}
          질문 300자까지, 자료별 발췌 24건까지 비교합니다. 같은 프로젝트의 검색 색인을 서버 메모리에서 잠시 재사용합니다.
        </p>
        <p className="ew-caption ew-scope" aria-live="polite"><Mark name={synthesize ? 'spark' : 'lock'} size={15} />
          {synthesize ? '질문과 발췌를 AI 모델에 보냅니다. 질문과 답변은 저장되지 않습니다.' : '선택한 자료 안에서만 찾습니다. AI 답변을 켜면 질문과 발췌를 모델에 보냅니다.'}
        </p>
      </fieldset>
      {busy && <button type="button" onClick={() => { request.current?.abort(); setBusy(false); }}>검색 취소</button>}
      {!!cards.length && <button type="button" className="ew-next" onClick={compare}>노트에서 비교하기 →</button>}
      {!result && !error && <div className="ew-welcome" role="status">
        <OpenBook />
        <h3>{busy ? '선택한 자료에서 근거를 찾고 있습니다' : '근거를 나란히 비교하세요'}</h3>
        <p>문장이나 표를 찾아 근거 노트에 담아 보세요.</p>
      </div>}
    {error && <p role="alert">{error}</p>}
    {result && <section aria-label="찾은 근거" className="ew-results">
      <div className="ew-row"><h3 tabIndex={-1} ref={resultHeading}>찾은 근거 <span className="ew-total">{result.sources.reduce((n, s) => n + s.passages.length, 0)}건</span></h3></div>
      {semantic && <SearchNotice info={result.search_info} />}
      {synthesize && <div className="ew-summary">
        <h3>AI 답변</h3>
        {result.answers.length ? result.answers.map((row, i) => <p key={i}>{row.text} {row.citations.map(cite =>
          <button type="button" key={cite} onClick={() => document.getElementById('ew-source-' + cite)?.focus()}>[{cite}]</button>
        )}</p>) : <p>출처를 연결한 답변을 만들지 못했습니다. 아래에서 직접 근거를 확인하세요.</p>}
        <p className="ew-caption">인용 번호로 발췌를 확인하세요. 모델의 해석은 원문 대조와 구분됩니다.</p>
      </div>}
      <p className="ew-caption">자료별 최대 6건입니다. 원문에서 문맥을 함께 확인하세요.</p>
      {cards.length >= 40 && <p role="status">노트에 근거 40건을 담았습니다. 더 담으려면 기존 근거를 제거하세요.</p>}
      {result.sources.map((source, i) => <section key={refKey(source)}>
        <h3>{i + 1}. {source.title || '확인할 수 없는 자료'}</h3>
        {!source.passages.length && <p>{source.status === 'unavailable' ? '삭제되었거나 접근할 수 없습니다.' : '발췌할 본문이 없습니다.'}</p>}
        {source.passages.map((p, j) => {
          const key = (i + 1) + '.' + (j + 1);
          const card: EvidenceCard = { kind: source.kind, id: source.id, title: p.paper_title || source.title, key: p.key, passage: p, note: '' };
          const added = cards.some(c => c.key === p.key);
          return <article className="ew-result" key={p.key} id={'ew-source-' + key} tabIndex={-1}>
            <div className="ew-row"><b className="ew-ref">[{key}]</b>
              <button type="button" disabled={added || cards.length >= 40} onClick={() => add(card)}>{added ? '노트에 담음' : '+ 근거 담기'}</button>
            </div>
            {p.paper_title && p.paper_title !== source.title && <b>{p.paper_title}</b>}
            <CardExcerpt card={card} />
          </article>;
        })}
      </section>)}
    </section>}
    </div>
  </div>;
}
