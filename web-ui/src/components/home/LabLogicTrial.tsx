import { useState } from 'react';
import './LabLogicTrial.css';

const propositions = {
  A: '1위다',
  B: '5위 안에 든다',
  '¬A': '1위가 아니다',
  '¬B': '5위 안에 없다',
};
type Term = keyof typeof propositions;
const values = [true, false];
const assignments = values.flatMap(A => values.map(B => ({ A, B, '¬A': !A, '¬B': !B })));
const mark = (value: boolean) => value ? '참' : '거짓';

function Proposition({ label, term, change }: { label: string; term: Term; change: (term: Term) => void }) {
  return <label>{label}
    <select value={term} onChange={event => change(event.target.value as Term)}>
      {Object.entries(propositions).map(([key, text]) =>
        <option value={key} key={key}>{key} · {text}</option>)}
    </select>
  </label>;
}

export type LogicDraft = { premise: Term; conclusion: Term };
export default function LabLogicTrial({ onDraft, initialDraft }: { initialDraft?: LogicDraft; onDraft?: (draft: LogicDraft) => void }) {
  const [premise, setPremise] = useState<Term>(initialDraft?.premise ?? 'B');
  const [conclusion, setConclusion] = useState<Term>(initialDraft?.conclusion ?? 'A');
  const rows = assignments.map(model => {
    const conditional = !model.A || model.B;
    const matches = conditional && model[premise];
    return { model, conditional, matches, counterexample: matches && !model[conclusion] };
  });
  const valid = rows.filter(row => row.matches);
  const counter = valid.find(row => row.counterexample);
  const refuted = valid.every(row => row.counterexample);
  const verdict = !counter ? '결론이 따라옴' : refuted ? '결론과 모순' : '전제 부족';
  const explanation = !counter ? '두 전제가 모두 참인 경우에는 결론도 항상 참입니다.'
    : refuted ? '두 전제가 모두 참인 경우에는 결론이 항상 거짓입니다.'
    : '정답 논문이 ' + (counter.model.A ? '1위' : counter.model.B ? '2~5위' : '6위 이하')
      + '라면 두 전제가 참이어도 결론은 거짓입니다.';

  return <div className="logic-trial">
    <p>첫 전제는 “정답 논문이 1위(A)라면 5위 안에 든다(B)”입니다.</p>
    <div className="logic-terms">
      <Proposition label="두 번째 전제" term={premise} change={value => { setPremise(value); onDraft?.({ premise: value, conclusion }); }} />
      <Proposition label="결론" term={conclusion} change={value => { setConclusion(value); onDraft?.({ premise, conclusion: value }); }} />
    </div>
    <div className="trial-scroll">
      <table aria-label="논증 진리표">
        <thead><tr>
          <th scope="col">A</th><th scope="col">B</th><th scope="col">A → B</th>
          <th scope="col">전제 2<br />{premise}</th><th scope="col">결론<br />{conclusion}</th><th scope="col">판정</th>
        </tr></thead>
        <tbody>{rows.map(({ model, conditional, matches, counterexample }) =>
          <tr key={Number(model.A) * 2 + Number(model.B)} data-counter={counterexample}>
            <td>{mark(model.A)}</td><td>{mark(model.B)}</td><td>{mark(conditional)}</td>
            <td>{mark(model[premise])}</td><td>{mark(model[conclusion])}</td>
            <td>{matches ? counterexample ? '반례' : '성립' : '제외'}</td>
          </tr>)}</tbody>
      </table>
    </div>
    <div className="trial-output" role="status" aria-atomic="true">
      <strong>{verdict}</strong> {explanation}
    </div>
    <p className="trial-caption">두 전제가 모두 참인 행만 살핍니다. 진리표만 계산하며 Lean 검증은 실행하지 않습니다.</p>
  </div>;
}
