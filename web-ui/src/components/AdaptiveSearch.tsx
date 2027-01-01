import { useEffect, useState } from 'react';
import { fetchFollowup, publicSeeds, relations, uniqueAdditions, type Followup } from '../api/graphFollowup';
import type { Paper } from '../types';
import { SearchMode } from './GraphResearch';
import { useSearchMode } from '../hooks/useSearchMode';

interface Props {
  query: string;
  papers: Paper[];
  conversation?: boolean;
  yearStart?: number | null;
  yearEnd?: number | null;
}

const reasons: Record<string, string> = {
  comparison: '비교에 참고할 문장과 후보입니다.', recent: '후속 연구를 연도순으로 확인했습니다.',
  citing: '후속 연구를 확인했습니다.', references: '선행 연구를 확인했습니다.',
  related: '관련 연구를 확인했습니다.', weak: '첫 결과의 초록과 논문 관계를 확인했습니다.',
  sufficient: '첫 결과에서 질문과 관련된 문장을 찾았습니다.',
};
const warnings = { negative: '부정 표현', uncertain: '불확실한 표현', unmarked: '' };

// The parent keys this component by search, never by the changing list of references.
export default function AdaptiveSearch(props: Props) {
  const mode = useSearchMode();
  const [owner] = useState(() => {
    try { return localStorage.getItem('username') ?? ''; } catch { return ''; }
  });
  if (!mode || mode.owner !== owner) return null;
  if (mode.fast && props.conversation) return null;
  return <div className="ag-row">
    {!props.conversation && <SearchMode query={props.query} />}
    {mode.fast ? <span>첫 검색 결과만 표시합니다.</span> : <LocalCheck {...props} />}
  </div>;
}

function LocalCheck({ query, papers, yearStart, yearEnd }: Props) {
  const [seeds] = useState(() => publicSeeds(papers));
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'pending' | 'failed' | 'stopped' | Followup>('pending');
  const paused = state === 'stopped';
  const eligible = !!query.trim() && Array.from(query.trim()).length <= 400 && !!seeds.length;
  useEffect(() => {
    if (!eligible || paused) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Defer until the first list is painted. Cleanup also covers StrictMode remounts.
    const frame = requestAnimationFrame(() => {
      void fetchFollowup(query.trim(), seeds, signal, yearStart, yearEnd).then(data => {
        if (!signal.aborted) setState(data.stop_reason === 'deadline' ? 'failed' : data);
      }).catch(() => { if (!signal.aborted) setState('failed'); });
    });
    return () => { cancelAnimationFrame(frame); controller.abort(); };
  }, [attempt, eligible, query, paused, seeds, yearStart, yearEnd]);

  if (!eligible) return <span>추가 탐색 없이 첫 결과를 표시합니다.</span>;
  if (state === 'pending') return <>
    <span className="ag-checking" role="status">초록과 인용 관계 확인 중</span>
    <button type="button" onClick={() => { setState('stopped'); }}>탐색 중단</button>
  </>;
  const retry = <button type="button" onClick={() => {
    setState('pending'); setAttempt(a => a + 1);
  }}>다시 탐색</button>;
  if (typeof state === 'string') return <>
    <span role="status">{state === 'stopped' ? '추가 탐색을 중단했습니다.' : '추가 탐색을 완료하지 못했습니다.'}</span>
    {retry}
  </>;

  const additions = uniqueAdditions(state.additions, papers);
  const count = state.evidence.length;
  const incomplete = state.stop_reason === 'index_unavailable';
  if (incomplete && !count && !additions.length) return <>
    <span role="status">논문 색인을 확인하지 못했습니다.</span>{retry}
  </>;
  const label = [additions.length ? '새 후보 ' + additions.length + '편' : '',
    count ? '초록 근거 ' + count + '편' : ''].filter(Boolean).join(' · ');
  if (!label) return <span role="status">{state.reason === 'exact' ? '정확한 검색어로 첫 결과를 표시합니다.'
    : '색인에서 추가 근거를 찾지 못했습니다.'}</span>;

  return <>
    <button type="button" className="ag-summary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> <span aria-live="polite">{label}</span>
    </button>
    {expanded && <div className="ag-body">
      <p>{reasons[state.reason]} {state.steps.filter(s => s.status === 'ok').map(s => relations[s.action]).join(' → ')}</p>
      {incomplete && <p>일부 색인을 확인하지 못했습니다. {retry}</p>}
      {state.evidence.map(e => <section key={e.rank}>
        <strong>{e.rank}번 · {papers[e.rank - 1].title}</strong>
        {warnings[e.signal] && <span className="ag-caution">{warnings[e.signal]}</span>}
        <blockquote>{e.excerpt}</blockquote>
      </section>)}
      {additions.map(p => <section key={p.url}>
        <span>{p.seed_rank}번의 {relations[p.via]} 후보{p.year && ' · ' + p.year}</span>
        <a href={p.url} target="_blank" rel="noopener noreferrer">{p.title} ↗</a>
        {p.excerpt && <blockquote>{p.excerpt}</blockquote>}
      </section>)}
      {state.needs_external && <p>근거가 부족하면 심층 탐색에서 공개 질문을 확인하고 보내세요.</p>}
    </div>}
  </>;
}
