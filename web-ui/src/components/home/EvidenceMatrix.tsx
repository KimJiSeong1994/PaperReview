import { useState } from 'react';
import { evidenceColumn, type EvidenceCard } from '../../utils/projectEvidence';
import { Mark } from './EvidenceArt';

export function Excerpt({ text, shorten = true }: { text: string; shorten?: boolean }) {
  const [open, setOpen] = useState(false);
  const characters = Array.from(text);
  const fold = shorten && characters.length > 100;
  const preview = characters.slice(0, 82).join('').replace(/\s\S{0,16}$/u, '').trimEnd();
  return <>
    <p className="ew-quote">{fold && !open ? preview + '…' : text}</p>
    {fold && <button type="button" className="ew-expand" aria-expanded={open}
      onClick={() => setOpen(!open)}>{open ? '발췌 접기' : '발췌 더 보기'}</button>}
  </>;
}

export default function EvidenceMatrix({ cards }: { cards: EvidenceCard[] }) {
  const [all, setAll] = useState(false);
  if (cards.length < 2) return <div className="ew-welcome ew-need-two"><Mark name="grid" size={34} />
    <h3>비교할 근거를 2개 이상 선택하세요.</h3>
    <p>선택한 순서대로 같은 표의 보고값과 실험 조건을 대조합니다.</p></div>;
  const columns = cards.map((card, index) => evidenceColumn(card, index ? cards[0] : null, true));
  const rows = columns[0].fields.map(([label], row) => ({
    label, cells: columns.map(column => column.fields[row][1]),
  }));
  // Keep the result, its measure and its unit together, without changing export order.
  const priority = (field: string) => field === '보고값' ? 0 : field === '지표' ? 1 : 2;
  rows.sort((a, b) => priority(a.label) - priority(b.label));
  const present = (row: typeof rows[number]) => row.cells.some(v => v !== '—' && v !== '미확인');
  const hidden = rows.filter(row => !present(row)).length;
  return <section className="ew-matrix" aria-label="원문 근거 비교">
    {cards.length > 2 && <p className="ew-caption">옆으로 스크롤해 나머지 근거를 확인하세요.</p>}
    <div className="ew-matrix-scroll" role="region" aria-label="근거별 실험 조건" tabIndex={0}>
      <table className="ew-matrix-table" aria-label="연구 근거 비교표" data-columns={cards.length}>
        <thead><tr>
          <th scope="col">비교 항목</th>
          {columns.map(({ title }, index) => <th scope="col" key={cards[index].key}>{index + 1}. {title}</th>)}
        </tr></thead>
        <tbody>
          <tr><th scope="row">첫 자료 대비</th>
            {columns.map(({ result }, i) =>
              <td className="ew-matrix-result" key={cards[i].key}>
                <span data-status={result.status}>{result.text}</span>
              </td>)}
          </tr>
          {rows.filter(row => all || present(row)).map(({ label, cells }) =>
            <tr key={label} data-field={label}>
              <th scope="row">{label}</th>
              {cells.map((value, index) => <td key={cards[index].key}>
                {label === '근거 문장' ? <Excerpt text={value} /> : value}
              </td>)}
            </tr>)}
        </tbody>
      </table>
    </div>
    {hidden > 0 && <button className="ew-more" type="button" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? '빈 항목 접기' : '값이 없는 항목 ' + hidden + '개 보기'}<Mark name="down" size={15} />
    </button>}
    <p className="ew-caption ew-scope"><Mark name="grid" size={16} />같은 표에서 조건과 단위가 일치할 때만 계산합니다. 재현성과 통계적 유의성은 따로 확인하세요.</p>
  </section>;
}
