import { useId, useState } from 'react';
import type { EvidenceScopeBlock, SearchResultsBlock } from '../../types';
import './EvidenceScope.css';

interface Props {
  search: SearchResultsBlock;
  scope?: EvidenceScopeBlock;
  cited: number[];
  compare: () => void;
  onShow: (rank: number) => void;
  onAll?: () => void;
}

export default function EvidenceScope({ search, scope, cited, compare, onShow, onAll }: Props) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const papers = search.papers;
  const explicit = scope?.paper_indices ?? search.summary_paper_indices;
  const indices = explicit ?? papers.slice(0, 8).map((_, i) => i + 1);
  const labels = new Set(scope?.full_text_indices);
  const abstracts = new Set(scope?.abstract_indices ?? indices.filter(n => {
    const p = papers[n - 1];
    return p?.abstract?.trim() || (typeof p?.summary === 'string' && p.summary.trim());
  }));
  const metadata = indices.filter(n => !abstracts.has(n) && !labels.has(n));
  const total = scope?.total ?? papers.length;
  if (!indices.length || !total) return null;
  // A rank is meaningful only in this answer's original search and supplied evidence.
  const quotes = new Map<number, Set<string>>();
  for (const { rank, text } of scope?.condition_excerpts ?? []) {
    if (!indices.includes(rank) || !abstracts.has(rank) || !papers[rank - 1] || !text.trim()) continue;
    const lines = quotes.get(rank) ?? new Set<string>();
    if (lines.size < 2) lines.add(text.trim());
    quotes.set(rank, lines);
  }
  return <div className="answer-scope">
    <details>
      <summary>
        {scope?.inherited ? '이전 비교 이어서 · ' : ''}
        {explicit ? '답변 자료' : '요약 기본 범위'} {indices.length}/{total}편
        {metadata.length > 0 && <span> · 서지만 {metadata.length}편</span>}
      </summary>
      <p>검색 논문 중 답변 작성에 {explicit ? '전달한' : '기본으로 사용하는'} 자료입니다. 인용 표시는 답변에서 번호가 언급된 논문입니다.</p>
      <div className="scope-index">
        {indices.map(n => papers[n - 1] && <button key={n} type="button" onClick={() => onShow(n)}
          title={papers[n - 1].title}>
          <b>{n}번</b><span>{papers[n - 1].title}</span>
          <small>{labels.has(n) ? '본문 발췌' : abstracts.has(n) ? '초록·요약' : '서지만'}{cited.includes(n) && ' · 인용'}</small>
        </button>)}
      </div>
      {onAll && indices.length < total && <button className="conv-link-btn" type="button" onClick={onAll}>
        {total}편 전체로 질문 작성
      </button>}
    </details>
    {quotes.size > 0 && <button type="button" className="scope-condition-toggle"
      aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
      비교 조건
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>}
    {papers.length >= 2 && <button type="button" className="scope-compare" onClick={compare}>비교표 열기</button>}
    {quotes.size > 0 && <section className="scope-conditions" id={panelId} aria-label="비교 조건 원문" hidden={!open}>
      {open && <>
        <p>답변에 사용한 초록에서 발췌했습니다. 논문 제목을 누르면 전체 초록을 볼 수 있어요.</p>
        <ol>
          {indices.filter(rank => quotes.has(rank)).map(rank => (
            <li key={rank}>
              <button type="button" onClick={() => onShow(rank)}>
                <b>{rank}번</b><span>{papers[rank - 1].title}</span><span aria-hidden="true">→</span>
              </button>
              <blockquote>{Array.from(quotes.get(rank)!, line => <p key={line}>{line}</p>)}</blockquote>
            </li>
          ))}
        </ol>
      </>}
    </section>}
  </div>;
}
