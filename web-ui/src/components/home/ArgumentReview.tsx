import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Notebook } from '../../api/projectWorkspace';
import type { Benchmark } from '../../api/researchBenchmarks';
import { checkLogic, logicHistory, savedCheck, recordLogic,
  type ArgumentInput, type CheckedArgument, type LogicHistory } from '../../api/researchLogic';
import { message } from '../../utils/researchInputs';
import { Mark } from './EvidenceArt';
import './ArgumentReview.css';

const names = { entailed: '결론이 따라옴', refuted: '결론의 부정이 따라옴', undetermined: '전제 부족', inconsistent: '전제 모순' };
const signs = { ge: '≥', gt: '>', le: '≤', lt: '<' };
const guidance = {
  entailed: '전제가 모두 참이면 결론도 참입니다. 각 전제가 실제로 성립하는지 따로 확인하세요.',
  refuted: '전제가 모두 참일 때 결론은 반드시 거짓입니다. 아래 표에서 어떤 조건이 충족되지 않았는지 확인하세요.',
  undetermined: '전제를 모두 만족해도 결론이 달라집니다. 아래 두 경우를 구분할 근거가 더 필요합니다.',
  inconsistent: '모든 전제를 동시에 만족할 수 없어 가설에 대한 판단을 보류합니다.',
};
const examples = [
  { name: '충분조건', premises: ['A -> B', 'A'], conclusion: 'B' },
  { name: '반증', premises: ['A -> B', '!B'], conclusion: 'A' },
  { name: '후건 긍정 오류', premises: ['A -> B', 'B'], conclusion: 'A' },
  { name: '모순', premises: ['A', '!A'], conclusion: 'B' },
];
const atoms = ['A', 'B', 'C', 'D', 'E', 'F'];
type Props = {
  id: string; book: Notebook; selected: Benchmark | null; seed: string; criterion?: string; dirty: boolean;
  bar: HTMLElement | null; rail: HTMLElement | null; onBusy: (v: boolean) => void;
  updated: (next: Notebook, notice: string) => void; openPlan: () => void;
};

function download(r: CheckedArgument, lean: boolean) {
  const a = document.createElement('a');
  const content = lean ? r.source : JSON.stringify(r, null, 2);
  a.href = URL.createObjectURL(new Blob([content], { type: lean ? 'text/plain;charset=utf-8' : 'application/json' }));
  a.download = 'argument-' + r.check_id.slice(0, 12) + (lean ? '.lean' : '.json');
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function ReviewResult({ result: r }: { result: CheckedArgument }) {
  const verified = r.lean_status === 'verified';
  const fact = new Map(r.facts.map(f => [f.symbol, f]));
  return <>
    <div className="ew-row la-head"><span className="ra-eyebrow">논증 검토 결과</span>
      <span className="xp-status" data-verdict={verified ? 'met' : 'missed'}>
        {verified ? 'Lean ' + r.lean_version + ' 검증 완료' : '진리표만 확인 · Lean 미검증'}</span></div>
    <h3 className="ew-title">{r.title}</h3>
    <div className="la-outcome" data-satisfied={r.status === 'entailed'}>
      <strong>{names[r.status]}</strong><code>{r.conclusion}</code>
      <p>{guidance[r.status]}</p>
    </div>
    <p className="ew-caption">형식화된 전제와 결론의 관계를 확인합니다. 논문 원문의 진위, 인과관계, 표본의 독립성은 별도 검토가 필요합니다.</p>
    <div className="ra-table la-table"><table aria-label="명제별 진리값">
      <thead><tr><th>명제와 의미</th>{r.witness && <th>결론 참</th>}{r.counterexample && <th>반례</th>}</tr></thead>
      <tbody>{r.variables.map(v => {
        const f = fact.get(v);
        return <tr key={v}><th scope="row"><b>{v}</b> {r.labels[v]}
          {f && <small>정수 비교 · {f.left} {signs[f.op]} {f.right}</small>}</th>
          {[r.witness, r.counterexample].map((m, i) => m && <td key={i} data-value={m[v]}>{m[v] ? '참' : '거짓'}</td>)}
        </tr>;
      })}</tbody>
    </table></div>
    {!!r.premises.length && <div className="la-reasons">
      <b>입력 전제</b>
      {r.premises.map((premise, i) => <div key={i}>
        <code>{i + 1}. {premise}</code>
        {r.used_premises.includes(i + 1) && <span>{r.status === 'inconsistent' ? '모순에 관여' : '판정 근거'}</span>}
      </div>)}
    </div>}
    {r.benchmark_id && r.status === 'refuted' && r.conclusion === r.facts.map(f => f.symbol).join(' & ') &&
      <p className="la-failed">미충족 조건 · {r.variables.filter(v => !r.counterexample?.[v]).join(', ')}</p>}
    {r.warnings.map(w => <p key={w} className="ew-caption">{w}</p>)}
    {r.benchmark_id && <p className="ew-caption">기록된 수치의 분모를 맞춘 정수 비교입니다. 95% 구간은 저장된 하한을 사용합니다. 실측 ID · {r.benchmark_id}</p>}
    <details className="ra-guide"><summary>증명 코드와 검증 자료 <Mark name="down" size={15} /></summary>
      <p>Lean 파일에는 기호와 형식식만 들어갑니다. JSON은 명제의 의미와 제목도 포함하므로 공유 전에 확인하세요.</p>
      <div className="ew-actions">
        <button type="button" className="ew-secondary" onClick={() => download(r, true)}><Mark name="save" />Lean 파일</button>
        <button type="button" className="ew-secondary" onClick={() => download(r, false)}><Mark name="save" />검토 기록 JSON</button>
      </div>
      <pre>{r.source}</pre><p>SHA-256 · {r.source_sha256}</p>
    </details>
  </>;
}

function fromStudy(book: Notebook, seed: string, item: Benchmark | null, criterion?: string): ArgumentInput {
  const title = (item?.details.program.title || seed || book.hypothesis || '').slice(0, 140);
  return {
    revision: book.revision, title, benchmark_id: item?.id || null,
    labels: item ? {} : { A: title, B: (criterion ?? book.success_criteria).slice(0, 140) },
    premises: [], conclusion: item ? (item.details.result?.audit ? 'A & B & C & D & E' : 'A & B & C & D') : '',
  };
}

export default function ArgumentReview({ id, book, selected, seed, criterion, dirty, bar, rail, onBusy, updated, openPlan }: Props) {
  const [draft, setDraft] = useState(() => fromStudy(book, seed, selected, criterion));
  const [result, setResult] = useState<CheckedArgument>();
  const [history, setHistory] = useState<LogicHistory>();
  const [refresh, setRefresh] = useState(0);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const top = useRef<HTMLDivElement>(null);
  const archive = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    logicHistory(id, controller.signal).then(rows => {
      if (!controller.signal.aborted) setHistory(rows);
    }).catch(() => { if (!controller.signal.aborted) setError('검증 기록을 불러오지 못했습니다.'); });
    return () => controller.abort();
  }, [id, refresh]);

  function focus() {
    if (window.innerWidth <= 820) archive.current?.removeAttribute('open');
    const el = top.current?.closest(window.innerWidth <= 820 ? '.ew-body' : '.ew-main');
    if (el) el.scrollTop = 0;
    top.current?.focus({ preventScroll: true });
  }
  function reset() {
    setError(''); setResult(undefined); setSaved(false); setDraft(fromStudy(book, '', null)); focus();
  }
  async function perform(task: () => Promise<CheckedArgument>, isRecord = false) {
    if (lock.current) return;
    lock.current = true;
    onBusy(true); setBusy(true); setError('');
    try {
      setResult(await task()); setSaved(isRecord);
    } catch (err) { setError(message(err)); }
    finally { lock.current = false; setBusy(false); onBusy(false); focus(); }
  }
  function input() {
    return { ...draft, revision: book.revision, premises: draft.premises.filter(s => s.trim()),
      labels: Object.fromEntries(Object.entries(draft.labels).filter(([, v]) => v.trim())) };
  }
  function save() {
    if (!result || dirty) return;
    void perform(async () => {
      const record = await recordLogic(id, input(), result.check_id);
      updated(record.workspace, '검증 기록을 판단 이력에 추가했습니다.');
      setRefresh(v => v + 1);
      return record.check;
    }, true);
  }
  const linked = draft.benchmark_id && selected?.id === draft.benchmark_id ? selected : undefined;
  const symbols = linked ? ['F'] : atoms.slice(0, Math.max(2, Object.keys(draft.labels).length));
  const numberFacts = linked ? [
    '관측 정확도 개선 폭이 ' + linked.details.program.minimum_gain + '%p 이상',
    '검색 p95 증가율이 ' + linked.details.program.max_latency_increase + '% 이하',
    '95% 구간 하한이 양수이며 최소 개선 폭 이상',
    '정확 양측 McNemar p값이 0.05 미만',
    ...(linked.details.result?.audit ? ['정답 문서가 2종 이상이고 실제 재정렬이 이뤄짐'] : []),
  ] : [];
  const ready = !!draft.title.trim() && !!draft.conclusion.trim();
  return <div className="la-panel rs-shell" tabIndex={-1} ref={top}>
    {rail && createPortal(<>
      <div className="ew-row rs-rail">
        <button type="button" disabled={busy} onClick={reset}><Mark name="add" size={15} />새 논증</button>
        <button type="button" aria-label="논증 기록 새로고침" onClick={() => setRefresh(v => v + 1)}><Mark name="refresh" size={15} /></button>
      </div>
      <details className="ra-history rs-history" ref={archive} open={window.matchMedia?.('(min-width:821px)').matches ?? true}>
        <summary>검증 기록 <span className="ew-total">{history?.checks.length ?? 0}</span><Mark name="down" size={15} /></summary>
        {history?.checks.map(item => <button key={item.id} type="button" aria-pressed={result?.check_id === item.id}
          onClick={() => perform(() => savedCheck(id, item.id), true)}>
          <span>{item.title}</span><small>{names[item.status]} · {new Date(item.created_at).toLocaleDateString('ko-KR')}</small>
        </button>)}
        {!history?.checks.length && <p className="ew-caption">직접 기록한 논증과 검증 자료를 다시 볼 수 있습니다.</p>}
      </details>
    </>, rail)}
    {error && <p role="alert">{error}</p>}
    {result ? <ReviewResult result={result} /> : <>
      <div className="ew-row la-head"><h3 className="ew-title">가설과 논증 검증</h3>
        <span className="xp-status" data-verdict={history?.available ? 'met' : 'pending'}>{history?.available ? 'Lean 4 사용 가능' : '진리표 검토'}</span>
      </div>
      <p className="ra-intro">명제의 의미를 정하고 전제에서 결론이 따라오는지 확인하세요. 반례가 있으면 어떤 조합에서 결론이 달라지는지 보여 줍니다.</p>
      <div className="rs-group"><label>검토 제목<input type="text" value={draft.title} maxLength={140}
        onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder="예시 · 성능 향상만으로 도입할 수 있는가?" /></label></div>
      {linked ? <>
        <p className="la-caption">연결된 실측 조건 · 서버 기록으로 고정</p>
        <div className="la-facts">{numberFacts.map((v, i) => <p key={v}><b>{atoms[i]}</b>{v}</p>)}</div>
        <p className="ew-caption">기본 결론은 모든 수치 기준의 충족 여부입니다. 별개 가설은 F로 정의하세요. 수치 기준만으로 새 가설이 증명되지는 않습니다.</p>
      </> : <div className="la-examples">
        <span>논증 예시</span>{examples.map(ex => <button type="button" key={ex.name}
          onClick={() => setDraft({
            ...draft, title: draft.title || '검색 정확도와 채택 근거',
            labels: { ...draft.labels, A: draft.labels.A || '새 검색 방식이 채택 조건을 충족한다', B: draft.labels.B || '검색 정확도가 높아진다' },
            premises: ex.premises, conclusion: ex.conclusion,
          })}>{ex.name}</button>)}
      </div>}
      {symbols.map(v => <label className="la-atom" key={v}><b>{v}</b>
        <input type="text" aria-label={'명제 ' + v} placeholder={linked ? '추가로 검토할 가설 (선택)' : '참 또는 거짓으로 판단할 문장'} value={draft.labels[v] || ''} maxLength={140}
          onChange={e => setDraft({ ...draft, labels: { ...draft.labels, [v]: e.target.value } })} /></label>)}
      {!linked && symbols.length < 6 && <button type="button" onClick={() => setDraft({
        ...draft, labels: { ...draft.labels, [atoms[symbols.length]]: '' },
      })}>+ 명제 추가</button>}
      <label className="ra-goal">전제 · 한 줄에 하나, 최대 8개
        <textarea aria-label="논증 전제" rows={3} maxLength={968} value={draft.premises.join('\n')}
          placeholder={'A -> B\nA'} onChange={e => setDraft({ ...draft, premises: e.target.value.split('\n') })} /></label>
      <label className="ra-goal">결론<input type="text" placeholder="B" maxLength={120} value={draft.conclusion}
        onChange={e => setDraft({ ...draft, conclusion: e.target.value })} /></label>
      <p className="ew-caption">A~F · ! 부정 · &amp; 그리고 · | 또는 · -&gt; 이면 · 괄호 사용 가능</p>
      <p className="ew-caption">{!linked && '예시는 전제와 결론을 바꿉니다. '}가설의 의미와 논리식이 일치하는지 확인하세요. 입력한 문장의 진위는 검증 대상에서 제외됩니다.</p>
    </>}
    {bar && createPortal(<>
      <div className="ew-state"><span role="status"><Mark name="lock" size={15} />{busy ? '검증 중…' : saved ? '판단 이력에 기록됨' : '외부 전송 없음'}</span></div>
      {result ? saved ? <button type="button" className="ew-secondary" onClick={openPlan}>판단 이력 보기</button> : <>
        <button type="button" disabled={busy} onClick={() => { setResult(undefined); setError(''); focus(); }}>수정</button>
        <button type="button" className="ew-primary" disabled={busy || result.lean_status !== 'verified'} onClick={save}>검증 결과 기록</button>
      </> : <button className="ew-primary" type="button" disabled={busy || !ready || dirty} onClick={() => perform(() => checkLogic(id, input()))}>
        {history?.available ? 'Lean으로 검증' : '진리표 확인'}</button>}
    </>, bar)}
  </div>;
}
