import { plainMarkdown } from '../../utils/plainMarkdown';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Paper } from '../../types';
import { openPaperViewer, viewerHrefForPaper } from '../../utils/blogPaperReference';
import { citationLabel } from './conversationBlocks';
import { bibliography, criteria, downloadReferenceFile, findPassage } from './comparisonData';
import './PaperComparison.css';

interface Props {
  papers: Paper[];
  cited: number[];
  selectedRank?: number;
  ranks?: number[];
  onChange?: (ranks: number[]) => void;
  onInsert?: (ranks: number[]) => void;
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  return <dialog ref={ref} className="compare-sheet" aria-label={title}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
    <header><strong>{title}</strong><button type="button" aria-label="근거 닫기" onClick={close}>×</button></header>
    {children}
  </dialog>;
}

export default function PaperComparison({ papers, cited, selectedRank, ranks, onChange, onInsert }: Props) {
  const [initial, setRanks] = useState(() => [...new Set([selectedRank, ...cited, 1, 2])]
    .filter((n): n is number => !!n && n <= papers.length).slice(0, 2));
  const chosen = ranks ?? initial;
  const [peer, setPeer] = useState<number>();
  const pair = [chosen[0], peer && chosen.slice(1).includes(peer) ? peer : chosen[1]];
  const [draft, setDraft] = useState<number[]>();
  const [query, setQuery] = useState('');
  const [detail, show] = useState<{ rank: number; title: string; passage?: string }>();
  const selected = chosen.map(n => papers[n - 1]);
  const item = detail && papers[detail.rank - 1];
  const abstract = item?.abstract ?? '';
  const start = detail?.passage ? abstract.indexOf(detail.passage) : -1;
  const paperLink = (paper: Paper) => (
    <button type="button" onClick={() => openPaperViewer(viewerHrefForPaper(paper, 'search'))}>원문 보기 ↗</button>
  );
  const markdown = () => {
    const rows = criteria.map(([key, label]) => [label, ...selected.map(p => findPassage(p, key) || '확인 필요')]);
    return ['# 논문 비교', '', '초록에서 찾은 문장입니다. 실험 조건과 지표의 일치 여부는 원문에서 확인하세요.', '',
      ...[['항목', ...selected.map((p, i) => chosen[i] + '번 ' + p.title)],
        ['---', ...selected.map(() => '---')], ...rows, ['DOI', ...selected.map(p => p.doi || '미제공')]]
        .map(row => '| ' + row.map(plainMarkdown).join(' | ') + ' |')].join('\n');
  };
  return <section className="paper-compare" aria-label="논문 비교">
    <div className="compare-head">
      <h2>논문 {chosen.length}편 비교</h2>
      <button type="button" onClick={() => { setDraft(chosen); setQuery(''); }}>논문 변경</button>
    </div>
    <p>초록의 관련 문장을 뽑았습니다. 문장을 누르면 앞뒤 맥락을 볼 수 있어요.</p>
    {chosen.length > 2 && <div className="compare-peers" role="group" aria-label="비교 열 선택">
      <strong>{chosen[0]}번과 비교</strong>
      {chosen.slice(1).map(n => <button key={n} type="button" aria-pressed={pair[1] === n}
        onClick={() => setPeer(n)}>{n}번</button>)}
    </div>}
    <div className="compare-scroll" tabIndex={0} role="region" aria-label="논문별 비교 항목">
      <table aria-label="논문 비교표">
        <thead><tr>{pair.map(rank => (
          <th key={rank} scope="col">
            <button type="button" onClick={() => show({ rank, title: '논문 정보' })}>
              <b>{String(rank).padStart(2, '0')}번</b> {citationLabel(papers[rank - 1])}
              <span>{papers[rank - 1].title}</span>
            </button>
          </th>
        ))}</tr></thead>
        {criteria.map(([key, label]) => <tbody key={key}>
          <tr><th colSpan={2} scope="rowgroup">{label}</th></tr>
          <tr>{pair.map(rank => {
            const paper = papers[rank - 1];
            const passage = findPassage(paper, key);
            return <td key={rank}>
              <button type="button" aria-label={`${rank}번 ${label} 근거 · ${passage || '확인 필요'}`}
                onClick={() => show({ rank, title: label, passage })}>
                {passage ? <span>{passage}</span> : <em>{paper.abstract?.trim() ? '원문 확인 필요' : '초록 미제공'}</em>}
              </button>
            </td>;
          })}</tr>
        </tbody>)}
      </table>
    </div>
    <p className="compare-caution">데이터와 실험 조건이 다르면 수치를 직접 비교하기 어렵습니다. 빈 항목은 초록에서 근거를 찾지 못한 경우입니다.</p>
    {chosen.length > 2 && <p>질문과 내보내기에는 선택한 {chosen.length}편이 모두 포함됩니다.</p>}
    {onInsert && <button type="button" className="compare-ask" onClick={() => onInsert(chosen)}>비교 질문 작성</button>}
    <div className="compare-export" role="group" aria-label="비교 결과 내보내기">
      <button type="button" onClick={() => downloadReferenceFile(markdown(), '논문-비교.md')}>비교표 .md</button>
      <button type="button" onClick={() => downloadReferenceFile(bibliography(selected, 'bib'), '논문-서지.bib')}>BibTeX</button>
      <button type="button" onClick={() => downloadReferenceFile(bibliography(selected, 'ris'), '논문-서지.ris')}>RIS</button>
    </div>
    {draft && <Sheet title="비교할 논문 선택" close={() => setDraft(undefined)}>
      <p>검색 결과에서 2~4편을 선택하세요. 선택한 순서대로 비교합니다.</p>
      <input type="search" value={query} aria-label="비교할 논문 검색" placeholder="논문 번호, 제목 또는 저자"
        onChange={e => setQuery(e.target.value)} />
      <div className="compare-choices">
        {papers.map((paper, index) => {
          const rank = index + 1;
          const picked = draft.includes(rank);
          if (!(`${rank}번 ${paper.title} ${paper.authors?.join(' ') || ''}`).toLowerCase().includes(query.trim().toLowerCase())) return null;
          return <label key={rank}>
            <input type="checkbox" checked={picked} disabled={!picked && draft.length >= 4}
              onChange={() => setDraft(picked ? draft.filter(n => n !== rank) : [...draft, rank])} />
            <b>{rank}번</b> {paper.title}
          </label>;
        })}
      </div>
      <button type="button" className="compare-ask" disabled={draft.length < 2} onClick={() => {
        setPeer(undefined); setRanks(draft); onChange?.(draft); setDraft(undefined);
      }}>{draft.length}편 비교</button>
    </Sheet>}
    {detail && item && <Sheet title={detail.rank + '번 · ' + detail.title} close={() => show(undefined)}>
      <h3>{item.title}</h3>
      {paperLink(item)}
      <article>{start < 0 || !detail.passage ? abstract || '제공된 초록이 없습니다.' : <>
        {abstract.slice(0, start)}<mark>{detail.passage}</mark>{abstract.slice(start + detail.passage.length)}
      </>}</article>
    </Sheet>}
  </section>;
}
