import { useState } from 'react';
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
const demo = [columns.join(','), ...examples.map(row => columns.map(key => row[key]).join(','))].join('\n');

function parsePairs(input: string): Pair[] | string {
  if (input.length > 16000) return '표는 16,000자까지 붙여넣을 수 있습니다.';
  const [head, ...lines] = input.replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '').split(/\r\n?|\n/);
  const delimiter = head.includes('\t') ? '\t' : ',';
  const header = head.split(delimiter);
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
    if (ids.has(id)) return (i + 2) + '행의 질문 ID가 중복됩니다.';
    ids.add(id);
    rows.push({ id, expected, baseline, candidate });
  }
  return rows;
}

function Results({ rows }: { rows: Pair[] | string }) {
  if (typeof rows === 'string') return <p role="alert">{rows}</p>;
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

export default function LabDataTrial({ tool }: { tool: 'runs' | 'benchmarks' | 'replay' }) {
  const [cutoff, setCutoff] = useState(60);
  const [query, setQuery] = useState<string>(queries[0][0]);
  const [depth, setDepth] = useState(3);
  const [pasted, setPasted] = useState(demo);

  if (tool === 'replay') return <div className="data-trial">
    <p className="trial-caption">첫 줄을 유지하고 질문 ID, 정답, 기준 예측, 비교 예측을 붙여넣으세요. 쉼표 또는 탭 구분 · 최대 50행</p>
    <textarea wrap="off" aria-label="정답과 예측 표" rows={5} spellCheck={false} value={pasted}
      onChange={event => setPasted(event.target.value)} />
    <Results rows={parsePairs(pasted)} />
  </div>;

  if (tool === 'runs') {
    const rows = examples.map(row => row.score >= cutoff ? row : { ...row, candidate: row.baseline });
    return <div className="data-trial">
      <p className="trial-caption">가상 질문 5개에서 점수가 임계값 이상일 때만 초록을 검색에 포함합니다.</p>
      <label className="data-slider">초록 포함 임계값
        <input type="range" min="0" max="100" step="5" value={cutoff} onChange={e => setCutoff(Number(e.target.value))} />
        <strong aria-hidden="true">{cutoff}</strong>
      </label>
      <Summary rows={rows} fallback={rows.filter(row => row.score < cutoff).length} />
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
      <label>검색어<input type="text" maxLength={160} value={query} onChange={e => setQuery(e.target.value)} /></label>
      <label>상위 문헌 수<select value={depth} onChange={e => setDepth(Number(e.target.value))}>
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
