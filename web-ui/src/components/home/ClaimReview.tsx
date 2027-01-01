import type { Notebook } from '../../api/projectWorkspace';
import { stances, type ClaimDraft, type claimReview } from '../../utils/claimReview';
import { CardExcerpt } from './WorkspaceSources';
import './ClaimReview.css';

export default function ClaimReview({ book, draft, review, change, back, edited, discard }: {
  book: Notebook; draft: ClaimDraft; review: ReturnType<typeof claimReview>;
  change: (next: ClaimDraft) => void; back: () => void; edited: boolean; discard?: () => void;
}) {
  const { cards, selected, missing, pairMissing } = review;
  return <section aria-label="가설과 원문 대조" className="ew-split ew-plan cr-review">
    <div className="ew-rail">
      <h3 className="ew-title">대조할 원문 <span className="ew-total">{selected.length} / 4</span></h3>
      <p className="ew-caption">저장한 PDF 발췌와 원문에서 확인된 문장·표만 표시합니다.</p>
      {!cards.length && <p className="xp-warning">근거 노트에 원문을 담고 근거표를 먼저 저장하세요.</p>}
      {missing && <div role="alert">연결할 수 없는 원문이 있습니다.
        <button className="ew-secondary" type="button" onClick={() => change({ ...draft, keys: selected.map(c => c.key) })}>
          만료된 선택 해제
        </button>
      </div>}
      <div className="cr-sources">{cards.map((c, i) => {
        const checked = draft.keys.includes(c.key);
        return <article className="ew-card" key={c.key} data-selected={checked}>
          <label className="ew-check">
            <input type="checkbox" checked={checked} disabled={!checked && draft.keys.length >= 4}
              aria-label={(i + 1) + '번 원문 선택'} aria-describedby={'cr-title-' + i}
              onChange={() => change({ ...draft, keys: checked
                ? draft.keys.filter(k => k !== c.key) : [...draft.keys, c.key] })} />
            <span id={'cr-title-' + i}>{i + 1}. {c.title || '연결한 원문'}</span>
          </label>
          {book.experiment?.source_keys.includes(c.key) && <small>실험에 연결된 근거</small>}
          <CardExcerpt card={c} />
        </article>;
      })}</div>
    </div>
    <div className="ew-main">
      <div className="ew-row">
        <h3 className="ew-title">가설과 원문 대조</h3>
        <button className="ew-secondary" type="button" onClick={back}>실험 설계로 돌아가기</button>
      </div>
      <p className="ew-caption">선택한 원문을 읽고 직접 판단하세요. 실험 계획과 일반 판단 초안은 그대로 유지됩니다.</p>
      {edited && <p className="xp-warning">실험 설계로 돌아가 근거표 변경 사항을 먼저 저장하세요.</p>}
      {pairMissing && <p className="xp-warning">현재 실험에 연결된 두 근거를 모두 선택하세요.</p>}
      <label className="ew-field">검토할 가설
        <textarea maxLength={600} rows={2} placeholder="검토할 주장을 한 문장으로 적으세요." value={draft.claim}
          onChange={e => change({ ...draft, claim: e.target.value })} /></label>
      {!draft.claim && book.hypothesis.trim() && book.hypothesis.length <= 600 &&
        <button type="button" className="ew-next" onClick={() => change({ ...draft, claim: book.hypothesis })}>현재 가설 불러오기</button>}
      <fieldset className="cr-stance">
        <legend>원문과 가설의 관계</legend>
        <div className="ew-actions">{stances.map(stance => <label key={stance}>
          <input name="evidence-stance" type="radio" checked={draft.stance === stance}
            onChange={() => change({ ...draft, stance })} />{stance}
        </label>)}</div>
      </fieldset>
      <label className="ew-field">판단 근거
        <textarea rows={3} maxLength={800} placeholder="어느 문장이나 수치가 가설과 어떻게 연결되나요?" value={draft.basis}
          onChange={e => change({ ...draft, basis: e.target.value })} /></label>
      <label className="ew-field">해석의 한계
        <textarea rows={2} maxLength={500} placeholder="대상, 조건, 표본의 차이나 추가로 필요한 근거를 적으세요." value={draft.limit}
          onChange={e => change({ ...draft, limit: e.target.value })} /></label>
      <p className="ew-caption">모든 항목과 원문 선택이 필요합니다. 가설 지지와 반대 근거는 검토 제안으로, 근거 부족은 보류로 판단 이력에 추가됩니다.</p>
      {discard && <button type="button" className="ew-next" onClick={discard}>검토 초안 지우기</button>}
    </div>
  </section>;
}
