import { useId, useRef, useState } from 'react';
import './LabDataTrial.css';

const papers = [
  { id: 'A', title: '위성 영상으로 본 산림 변화', abstract: '숲 면적을 연도별로 비교했다.' },
  { id: 'B', title: '농업 기상 지표와 작황', abstract: '위성 자료로 가뭄을 추적했다.' },
  { id: 'C', title: '산악 지역의 폭우 예측', abstract: '고도별 강우량 예측을 비교했다.' },
  { id: 'D', title: '강우 기록을 이용한 홍수 예보', abstract: '하천 수위로 위험을 평가했다.' },
  { id: 'E', title: '도시 열섬과 녹지 분포', abstract: '폭우 전후의 기온 변화를 관찰했다.' },
];

const termsOf = (query: string) => [...new Set(query.normalize('NFKC').match(/[\p{L}\p{N}]+/gu))];

function rank(terms: string[], includeAbstract: boolean) {
  return papers.map(paper => {
    const text = includeAbstract ? paper.title + ' ' + paper.abstract : paper.title;
    return { ...paper, matches: terms.filter(term => text.includes(term)) };
  }).filter(item => item.matches.length).sort((a, b) => b.matches.length - a.matches.length);
}

type Pair = { id: string; expected: string; baseline: string; candidate: string };
const queries = [
  ['농업 위성 가뭄', 'B', 90], ['산림 변화', 'A', 70], ['강우 홍수 예보', 'D', 30],
  ['폭우 녹지', 'C', 45], ['녹지 기온 변화', 'E', 65],
] as const;
const examples = queries.map(([query, expected, score], index) => ({
  id: 'Q' + (index + 1), expected, query, score,
  baseline: rank(termsOf(query), false)[0].id,
  candidate: rank(termsOf(query), true)[0].id,
}));

function result({ expected, baseline, candidate }: Pair) {
  if (baseline === expected) return candidate === expected ? '둘 다 정답' : '하락';
  return candidate === expected ? '개선' : '둘 다 오답';
}

function Summary({ rows, fallback }: { rows: Pair[]; fallback?: number }) {
  const baseline = rows.filter(row => row.baseline === row.expected).length;
  const candidate = rows.filter(row => row.candidate === row.expected).length;
  return <div className="trial-output data-summary" role="status">
    <strong>정답 {baseline}/{rows.length} → {candidate}/{rows.length}</strong>
    <span>개선 {rows.filter(row => result(row) === '개선').length}건</span>
    <span>하락 {rows.filter(row => result(row) === '하락').length}건</span>
    {fallback !== undefined && <span>제목만 {fallback}건</span>}
  </div>;
}

const columns = ['id', 'expected', 'baseline', 'candidate'] as const;
const toTable = (rows: Pair[]) => [columns.join(','), ...rows.map(row => columns.map(key => row[key]).join(','))].join('\n');
const initial = { cutoff: 60, query: queries[0][0], depth: 3, pasted: toTable(examples), source: '기본 예제' };

export type DataDraft = { cutoff: number; query: string; depth: number; pasted: string; source?: string };
type Props = {
  initialDraft?: DataDraft;
  tool: 'runs' | 'benchmarks' | 'replay';
  onDraft?: (draft: DataDraft) => void;
  onNavigate?: (tool: 'runs' | 'replay') => void;
};

function parsePairs(input: string): Pair[] | string {
  if (input.length > 16000) return '표는 16,000자까지 붙여넣을 수 있습니다.';
  const [head, ...lines] = input.replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '').split(/\r\n?|\n/);
  const delimiter = head.includes('\t') ? '\t' : ',';
  const header = head.split(delimiter);
  if (header[0]?.startsWith('회차')) return '회차별 정답률 표에는 질문별 예측이 없습니다. 이곳에는 질문 ID와 정답, 두 예측을 한 행씩 넣으세요.';
  if (header.includes('query_id') && header.includes('dataset_version')) {
    return '프로젝트용 파일입니다. 프로젝트의 파일 재평가에서 정답과 예측 파일을 각각 선택하세요.';
  }
  if (header.length !== columns.length || columns.some((col, i) => header[i].trim() !== col)) {
    return '첫 줄에 id,expected,baseline,candidate를 순서대로 적으세요.';
  }
  if (!lines.length || lines.length > 50) return '첫 줄 아래에 1~50행을 입력하세요.';
  const ids = new Set<string>();
  const rows: Pair[] = [];
  for (const [i, line] of lines.entries()) {
    if (line.includes('"')) return (i + 2) + '행에 따옴표가 있습니다. 단순한 ID만 입력하세요.';
    const cells = line.split(delimiter).map(cell => cell.trim().normalize('NFC'));
    if (cells.length !== 4 || cells.some(value => !value || /[\t,]/.test(value))) {
      return (i + 2) + '행의 값 4개와 구분자를 확인하세요.';
    }
    const [id, expected, baseline, candidate] = cells;
    if (Array.from(id).length > 128) return (i + 2) + '행의 질문 ID는 128자까지 입력하세요.';
    if (cells.some(v => Array.from(v).length > 4000 || /[\p{C}\p{Zl}\p{Zp}]/u.test(v)) || /[^\S ]/u.test(id)) {
      return (i + 2) + '행의 제어 문자와 입력 길이(최대 4,000자)를 확인하세요.';
    }
    if (ids.has(id)) return (i + 2) + '행의 질문 ID가 중복됩니다.';
    ids.add(id);
    rows.push({ id, expected, baseline, candidate });
  }
  return rows;
}

function Results({ rows }: { rows: Pair[] }) {
  return <>
    <Summary rows={rows} />
    <div className="trial-scroll"><table aria-label="질문별 정답 대조">
      <thead><tr><th>질문</th><th>정답</th><th>기준</th><th>비교</th><th>변화</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
        <th scope="row">{row.id}</th><td>{row.expected}</td><td>{row.baseline}</td><td>{row.candidate}</td>
        <td>{result(row)}</td>
      </tr>)}</tbody>
    </table></div>
  </>;
}

function Match({ item }: { item?: ReturnType<typeof rank>[number] }) {
  return <td>{item ? <>{item.title}<small>일치 · {item.matches.join(', ')}</small></> : '—'}</td>;
}

// Separate JSON files preserve literal IDs (including leading zeroes), with no
// spreadsheet evaluation. A changed table must never reuse the old pair's version.
function download(rows: Pair[], version: string, reference: boolean) {
  const payload = rows.map(({ id, expected, baseline, candidate }) => ({
    query_id: id, dataset_version: version, split: 'example',
    ...(reference ? { question_type: 'example', reference: expected } : { baseline, candidate }),
  }));
  const file = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = version + (reference ? '-reference.json' : '-predictions.json');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

type Transfer = { label: string; apply: () => void };

function ReplaceTable({ edited, actions }: { edited: boolean; actions: Transfer[] }) {
  const [pending, setPending] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const action = edited && actions.find(item => item.label === pending);
  function cancel() {
    setPending('');
    trigger.current?.focus();
  }
  return <>
    {actions.map(({ label, apply }) => <button key={label} type="button"
      aria-expanded={edited ? pending === label : undefined}
      onClick={e => {
        if (!edited) return apply();
        trigger.current = e.currentTarget;
        setPending(label);
      }}>{label}</button>)}
    {action && <div className="trial-row data-confirm" role="group" aria-label="편집한 표 교체">
      <span role="alert">{action.label} 시 직접 편집한 표가 사라집니다. 바꾸시겠어요?</span>
      <button type="button" onClick={cancel}>취소</button>
      <button type="button" onClick={() => { cancel(); action.apply(); }}>표 교체</button>
    </div>}
  </>;
}

export default function LabDataTrial({ initialDraft, tool, onDraft, onNavigate }: Props) {
  const [draft, setDraft] = useState<DataDraft>(initialDraft ?? initial);
  const [version, setVersion] = useState('');
  const description = useId();
  const { cutoff, query, depth, pasted, source } = draft;
  const edited = source === '직접 편집';
  function update(change: Partial<DataDraft>) {
    const next = { ...draft, ...change };
    if (next.pasted !== pasted) setVersion('');
    setDraft(next);
    onDraft?.(next);
  }

  const rows = examples.map(row => row.score >= cutoff ? row : { ...row, candidate: row.baseline });
  const policy = '임계값 ' + cutoff + ' 적용';
  function useRouting() {
    if (source !== policy) update({ pasted: toTable(rows), source: policy });
    if (tool === 'runs') onNavigate?.('replay');
  }

  if (tool === 'replay') {
    const pairs = parsePairs(pasted);
    const actions: Transfer[] = [];
    if (source !== policy) actions.push({ label: policy, apply: useRouting });
    if (source !== initial.source) actions.push({
      label: '기본 예제 복원', apply: () => update({ pasted: initial.pasted, source: initial.source }),
    });
    function save(reference: boolean) {
      if (typeof pairs === 'string') return;
      const batch = version || 'lab-example-' + crypto.randomUUID();
      setVersion(batch);
      download(pairs, batch, reference);
    }
    return <div className="data-trial">
      <div className="data-origin">
        <strong>{source}</strong>
        <span>{edited ? '현재 입력한 정답과 두 예측을 대조합니다.'
          : source === initial.source ? '모든 질문에서 초록을 포함한 결과입니다. 반복 실험의 임계값은 적용하지 않았습니다.'
            : '가져온 시점의 결과입니다. 임계값을 바꾼 뒤에는 다시 적용하세요.'}</span>
      </div>
      <div className="trial-row data-transfer">
        <ReplaceTable edited={edited} actions={actions} />
      </div>
      <p className="trial-caption" id={description}>질문 ID, 정답, 기준 예측, 비교 예측을 한 행씩 넣으세요. 첫 줄은 그대로 두고 쉼표나 탭으로 구분합니다. 최대 50행.</p>
      <textarea wrap="off" aria-label="정답과 예측 표" rows={5} spellCheck={false} value={pasted}
        aria-invalid={typeof pairs === 'string'} aria-describedby={typeof pairs === 'string' ? description + '-error' : description}
        onChange={event => update({ pasted: event.target.value, source: '직접 편집' })} />
      {typeof pairs === 'string' ? <p id={description + '-error'} role="alert">{pairs}</p> : <>
        <Results rows={pairs} />
        <details>
          <summary>프로젝트용 파일 받기</summary>
          <p>현재 표를 연습용 정답과 예측 파일로 나눕니다. 회차별 정답률 CSV와는 형식이 다릅니다. 실측 시간은 포함하지 않습니다.</p>
          <div className="trial-row">
            <button type="button" onClick={() => save(true)}>정답 JSON</button>
            <button type="button" onClick={() => save(false)}>예측 JSON</button>
          </div>
          <p className="trial-caption">표를 수정했다면 두 파일 모두 다시 받으세요. 프로젝트의 파일 재평가에서 직접 선택해야 합니다.</p>
        </details>
      </>}
    </div>;
  }

  if (tool === 'runs') {
    return <div className="data-trial">
      <p className="trial-caption">가상 질문 5개를 제목만 검색한 결과와 비교합니다. 점수가 임계값 이상일 때만 초록도 검색합니다.</p>
      <label className="data-slider">초록 포함 임계값
        <input type="range" min="0" max="100" step="5" value={cutoff} onChange={e => update({ cutoff: Number(e.target.value) })} />
        <strong aria-hidden="true">{cutoff}</strong>
      </label>
      <Summary rows={rows} fallback={rows.filter(row => row.score < cutoff).length} />
      {onNavigate && <div className="trial-row data-transfer">
        <ReplaceTable key={cutoff} edited={edited} actions={[{ label: '재평가로 가져가기', apply: useRouting }]} />
        <span className="trial-caption">현재 임계값 {cutoff}의 결과만 복사합니다.</span>
      </div>}
      <div className="trial-scroll"><table aria-label="임계값별 검색 결과">
        <thead><tr><th>검색어</th><th>점수</th><th>검색 범위</th><th>변화</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}>
          <th scope="row">{row.query}</th><td>{row.score}</td>
          <td>{row.score >= cutoff ? '제목 + 초록' : '제목만'}</td><td>{result(row)}</td>
        </tr>)}</tbody>
      </table></div>
    </div>;
  }

  const terms = termsOf(query);
  const titles = rank(terms, false);
  const full = rank(terms, true);
  const count = Math.min(depth, Math.max(titles.length, full.length));
  return <div className="data-trial">
    <p className="trial-caption">가상 문헌 5편에서 서로 다른 검색어가 많이 일치하는 순으로 정렬합니다. 동점이면 문헌 순서를 따릅니다.</p>
    <div className="trial-row data-query">
      <label>검색어<input type="text" maxLength={160} value={query} onChange={e => update({ query: e.target.value })} /></label>
      <label>상위 문헌 수<select value={depth} onChange={e => update({ depth: Number(e.target.value) })}>
        {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}편</option>)}
      </select></label>
    </div>
    <p className="trial-output" role="status">{!terms.length ? '검색어를 입력하세요.' : !count
      ? '일치하는 문헌이 없습니다.' : '일치 문헌 · 제목만 ' + titles.length + '편 / 제목과 초록 ' + full.length + '편'}</p>
    {count > 0 && <div className="trial-scroll"><table aria-label="검색 범위별 순위">
      <thead><tr><th>순위</th><th>제목만</th><th>제목 + 초록</th></tr></thead>
      <tbody>{Array.from({ length: count }, (_, i) => <tr key={i}>
        <th scope="row">{i + 1}</th><Match item={titles[i]} /><Match item={full[i]} />
      </tr>)}</tbody>
    </table></div>}
    <details><summary>가상 문헌 5편 보기</summary>
      {papers.map(p => <p key={p.id}><strong>{p.id} · {p.title}</strong> {' '}{p.abstract}</p>)}
    </details>
  </div>;
}
