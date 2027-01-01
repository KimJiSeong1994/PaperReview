import { useEffect, useMemo, useState } from 'react';
import { fetchFollowup, publicSeeds, relations, uniqueAdditions, type Followup } from '../api/graphFollowup';
import type { Paper } from '../types';
import { createRecorder, newContext, type LearningContext } from '../api/searchFeedback';
import { FeedbackCandidate } from './SearchFeedback';
import { SearchMode } from './GraphResearch';
import { useSearchMode } from '../hooks/useSearchMode';

interface Props {
  query: string;
  papers: Paper[];
  conversation?: boolean;
  cacheHit?: boolean;
  yearStart?: number | null;
  yearEnd?: number | null;
}

const reasons: Record<string, string> = {
  both: '선행 연구와 후속 연구를 함께 확인했습니다.',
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
  if (!mode.adaptive) return props.conversation ? null : <SearchMode />;
  return <SearchSession {...props} mode={mode} />;
}

function SearchSession({ mode, ...props }: Props & { mode: NonNullable<ReturnType<typeof useSearchMode>> }) {
  // A mode change or retry is not an independent search or an enrollment.
  const [context] = useState(() => mode.learning?.available
    ? newContext(mode.learning.grant, !!props.conversation, props.cacheHit) : undefined);
  if (mode.fast && props.conversation) return null;
  return <div className="ag-row">
    {!props.conversation && <SearchMode query={props.query} />}
    {mode.fast ? <span>첫 검색 결과만 표시합니다.</span>
      : <LocalCheck {...props} initialContext={context?.grant === mode.learning?.grant ? context : undefined} />}
  </div>;
}

function LocalCheck({ query, papers, yearStart, yearEnd, initialContext }: Props & { initialContext?: LearningContext }) {
  const mode = useSearchMode();
  const [context] = useState(initialContext);
  const optedIn = !!context && !!mode?.learning?.available && context.grant === mode.learning.grant;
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
      void fetchFollowup(query.trim(), seeds, signal, yearStart, yearEnd, context).then(data => {
        if (!signal.aborted) setState(data.stop_reason === 'deadline' ? 'failed' : data);
      }).catch(() => { if (!signal.aborted) setState('failed'); });
    });
    return () => { cancelAnimationFrame(frame); controller.abort(); };
  }, [attempt, eligible, query, paused, seeds, yearStart, yearEnd, context]);

  const result = typeof state === 'object' ? state : undefined;
  const additions = result ? uniqueAdditions(result.additions, papers) : [];
  const receipt = optedIn && result?.attempt;
  const record = useMemo(() => receipt && /^[a-f0-9]{32}$/.test(receipt) ? createRecorder(receipt) : undefined, [receipt]);
  const order = additions.map(p => result!.additions.indexOf(p) + 1).join(',');
  useEffect(() => {
    if (record) void record({ kind: expanded ? 'expanded' : 'retained', slots: order ? order.split(',').map(Number) : [] });
  }, [record, order, expanded]);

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

  const count = state.evidence.length;
  const incomplete = state.stop_reason === 'index_unavailable';
  if (incomplete && !count && !additions.length) return <>
    <span role="status">논문 색인을 확인하지 못했습니다.</span>{retry}
  </>;
  const label = [additions.length ? '새 후보 ' + additions.length + '편' : '',
    count ? '초록 근거 ' + count + '편' : ''].filter(Boolean).join(' · ');
  if (!label && state.stop_reason === 'unresolved_seed') return <span role="status">지정한 논문을 색인에서 확인하지 못했습니다.</span>;
  if (!label) return <span role="status">{state.reason === 'exact' ? '정확한 검색어로 첫 결과를 표시합니다.'
    : '색인에서 추가 근거를 찾지 못했습니다.'}</span>;

  return <>
    <button type="button" className="ag-summary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> <span aria-live="polite">{label}</span>
    </button>
    <div className="ag-body" hidden={!expanded}>
      <p>{reasons[state.reason]} {state.steps.filter(s => s.status === 'ok').map(s => relations[s.action]).join(' → ')}</p>
      {incomplete && <p>일부 색인을 확인하지 못했습니다. {retry}</p>}
      {state.evidence.map(e => <section key={e.rank}>
        <strong>{e.rank}번 · {papers[e.rank - 1].title}</strong>
        {warnings[e.signal] && <span className="ag-caution">{warnings[e.signal]}</span>}
        <blockquote>{e.excerpt}</blockquote>
      </section>)}
      {additions.map(p => <FeedbackCandidate key={p.url} item={p} slot={state.additions.indexOf(p) + 1}
        record={record} onPreference={preferred => {
          if (context) mode?.setPreference(context.grant, preferred);
        }} />)}
      {state.needs_external && <p>근거가 부족하면 심층 탐색에서 공개 질문을 확인하고 보내세요.</p>}
    </div>
  </>;
}
