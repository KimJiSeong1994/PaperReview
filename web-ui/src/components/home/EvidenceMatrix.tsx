import { evidenceColumn, type EvidenceCard } from '../../utils/projectEvidence';

export default function EvidenceMatrix({ cards }: { cards: EvidenceCard[] }) {
  if (cards.length < 2) return <p className="ew-matrix-note">비교할 근거를 2개 이상 선택하세요.</p>;
  const columns = cards.map((card, index) => evidenceColumn(card, index ? cards[0] : null, true));
  return <section className="ew-matrix" aria-label="원문 근거 비교">
    {cards.length > 2 && <p className="ew-matrix-note">표를 옆으로 밀어 다른 근거 열을 확인하세요.</p>}
    <div className="ew-matrix-scroll" role="region" aria-label="근거별 실험 조건" tabIndex={0}>
      <table className="ew-matrix-table" data-columns={cards.length} aria-label="연구 근거 비교표">
        <thead><tr>
          <th scope="col">비교 항목</th>
          {columns.map(({ title }, index) => <th scope="col" key={index}>{index + 1}. {title}</th>)}
        </tr></thead>
        <tbody>
          <tr><th scope="row">첫 자료 대비</th>
            {columns.map(({ result }, index) =>
              <td className="ew-matrix-result" data-status={result.status} key={index}>{result.text}</td>)}
          </tr>
          {columns[0].fields.map(([label], row) => <tr key={label}>
            <th scope="row">{label}</th>
            {columns.map(({ fields }, index) => <td key={index}>{fields[row][1]}</td>)}
          </tr>)}
        </tbody>
      </table>
    </div>
    <p className="ew-matrix-note">같은 원문 표에서 실험 조건과 단위가 일치할 때만 각 보고값에서 첫 값을 뺍니다. 재현 여부와 통계적 유의성은 별도로 확인하세요.</p>
  </section>;
}
