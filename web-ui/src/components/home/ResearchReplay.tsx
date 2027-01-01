import { useState } from 'react';
import type { Replay, ReplayInput } from '../../api/researchAgent';
import type { Notebook } from '../../api/projectWorkspace';
import { verdictLabels } from '../../utils/experimentPlan';
import { Mark } from './EvidenceArt';

const samples = {
  reference: 'query_id,dataset_version,split,question_type,reference\nq1,demo-v1,test,Temporal,서울\nq2,demo-v1,test,Null,NO_ANSWER\nq3,demo-v1,test,Temporal,부산\nq4,demo-v1,test,Other,대구\n',
  predictions: 'query_id,dataset_version,split,baseline,candidate,baseline_ms,candidate_ms\nq1,demo-v1,test,인천,서울,100,106\nq2,demo-v1,test,NO_ANSWER,NO_ANSWER,80,80\nq3,demo-v1,test,부산,부산,95,96\nq4,demo-v1,test,광주,광주,92,93\n',
};
const files = ['reference', 'predictions'] as const;
const fileLabels = { reference: '정답 파일', predictions: '예측 파일' };
const limits = [
  ['minimum_gain', '최소 정확도 개선', '%p'],
  ['max_null_drop', 'Null 하락 한도', '%p'],
  ['max_latency_increase', 'p95 증가 한도', '%'],
] as const;

function SampleFiles() {
  return <details className="ra-guide">
    <summary>파일 형식과 예시 받기 <Mark name="down" size={15} /></summary>
    <p>같은 질문 ID와 데이터 판본, 분할을 사용하세요. 첫 줄이 열 이름인 CSV 또는 같은 이름의 필드를 가진 JSON 배열을 지원합니다.</p>
    <p>정답의 question_type에 근거 없는 질문은 Null로, 답이 없는 경우 빈칸 대신 NO_ANSWER처럼 같은 문자열로 표시하세요. 두 지연 시간 열은 함께 생략할 수 있으며 이때 p95 판정을 보류합니다.</p>
    <div className="ew-actions">{files.map(key => <a key={key} download={key + '.csv'}
      href={'data:text/csv;charset=utf-8,' + encodeURIComponent('\uFEFF' + samples[key])}>
      <Mark name="save" size={15} /> {fileLabels[key]} 예시
    </a>)}</div>
  </details>;
}

async function readFile(file: File) {
  if (!file.size || file.size > 1_048_576) throw new Error('파일당 1 MiB 이내의 내용이 있는 파일을 선택하세요.');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('파일을 UTF-8 형식으로 저장한 뒤 다시 선택하세요.');
  }
}

export function ReplayForm({ book, blocked, submit }: {
  book: Notebook; blocked: boolean; submit: (input: ReplayInput) => Promise<void>;
}) {
  const [names, setNames] = useState({ baseline: book.baseline.slice(0, 140), candidate: book.experiment?.candidate.slice(0, 140) ?? '' });
  const [thresholds, setThresholds] = useState({ minimum_gain: '1', max_null_drop: '1', max_latency_increase: '10' });
  const [uploads, setUploads] = useState<Partial<Record<typeof files[number], File>>>({});
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const invalid = !names.baseline.trim() || !names.candidate.trim() || names.baseline.trim() === names.candidate.trim()
    || !uploads.reference || !uploads.predictions || Object.values(thresholds).some(v => !v);
  async function evaluate() {
    if (reading || invalid || !uploads.reference || !uploads.predictions) return;
    setError('');
    setReading(true);
    try {
      const [reference, predictions] = await Promise.all([readFile(uploads.reference), readFile(uploads.predictions)]);
      await submit({ ...names, ...thresholds, reference, predictions });
    } catch (e) {
      setError(e instanceof Error ? e.message : '파일을 읽을 수 없습니다.');
    } finally { setReading(false); }
  }
  return <>
    <h3 className="ew-title">기존 결과 재평가</h3>
    <p className="ra-intro">같은 질문의 두 예측을 정답과 대조해 정확도와 응답 시간을 확인합니다.</p>
    <SampleFiles />
    <div className="ra-fields">{(['baseline', 'candidate'] as const).map(key =>
      <label key={key}>{key === 'baseline' ? '기준 방법' : '후보 방법'}
        <input type="text" maxLength={140} value={names[key]} placeholder={key === 'baseline' ? '기존 방법' : '비교할 방법'}
          onChange={e => setNames({ ...names, [key]: e.target.value })} /></label>)}</div>
    <div className="ra-fields">{files.map(key =>
      <label key={key} className="ra-file">
        <Mark name="upload" /><b>{fileLabels[key]}</b><span>{uploads[key]?.name || 'CSV 또는 JSON 선택'}</span>
        <input type="file" aria-label={fileLabels[key]} accept=".csv,.json,text/csv,application/json"
          onChange={e => { setError(''); setUploads({ ...uploads, [key]: e.target.files?.[0] }); }} />
      </label>)}</div>
    <p className="ew-caption">UTF-8 · 파일당 1 MiB, 최대 5,000문항. 서버에서 일치 여부를 계산하고 집계와 파일 식별값만 저장합니다. AI에는 보내지 않습니다.</p>
    <div className="ra-fields ra-trio">{limits.map(([key, label, unit]) =>
      <label key={key}>{label}<span className="xp-with-unit">
        <input type="text" aria-label={label} inputMode="decimal" maxLength={29} value={thresholds[key]}
          onChange={e => setThresholds({ ...thresholds, [key]: e.target.value })} />{unit}
      </span></label>)}</div>
    <p className="ew-caption">초기 한도는 예시입니다. Null은 근거 없는 질문, p95는 95백분위 응답 시간입니다.</p>
    {error && <p role="alert">{error}</p>}
    <div className="ra-end"><button className="ew-primary" type="button" disabled={blocked || reading || invalid}
      onClick={evaluate}><Mark name="grid" size={16} />결과 재평가</button></div>
  </>;
}

export function ReplayResult({ details }: { details: Replay }) {
  const { result: r } = details;
  return <>
    <h3 className="ew-title">{details.baseline} → {details.candidate}</h3>
    <p className="ra-intro">{r.dataset_version} · {r.split} · 동일한 질문 {r.count.toLocaleString()}개</p>
    <div className="ra-metric">
      <div><span>정확도 차이</span><strong>{r.overall.delta}</strong></div>
      <div><span>p95 변화</span><strong>{r.latency?.relative ?? '미확인'}</strong></div>
      <span className="xp-status" data-verdict={r.verdict}>{verdictLabels[r.verdict]}</span>
    </div>
    {r.reasons.map(reason => <p key={reason} className="ra-warning">{reason}</p>)}
    <div className="ra-table"><table aria-label="질문 유형별 정확도">
      <thead><tr><th>질문 유형</th><th>기준</th><th>후보</th><th>차이</th></tr></thead>
      <tbody>{[r.overall, ...r.slices].map((row, i) => <tr key={i}>
        <th scope="row">{row.question_type} <span>({row.count})</span></th>
        <td>{row.baseline}<small>{row.baseline_correct} / {row.count}</small></td>
        <td>{row.candidate}<small>{row.candidate_correct} / {row.count}</small></td><td>{row.delta}</td>
      </tr>)}</tbody>
    </table></div>
    {r.latency && <p className="ew-caption">p95 응답 시간 · 기준 {r.latency.baseline_ms}ms → 후보 {r.latency.candidate_ms}ms</p>}
    <p className="ew-caption">전체 +{r.limits.minimum_gain}%p 이상 · Null 하락 {r.limits.max_null_drop}%p 이내 · p95 증가 {r.limits.max_latency_increase}% 이내</p>
    <details className="ra-guide"><summary>평가 방식과 파일 식별값<Mark name="down" size={15} /></summary>
      <p>앞뒤 공백을 제거한 뒤 문자열이 정확히 일치한 답을 셉니다. 각 방법의 응답 시간을 정렬해 95%에 해당하는 순번을 올림한 값을 사용합니다. 반올림 전 값으로 판정하며 실제 서비스 성능과 통계적 유의성은 별도로 검증하세요.</p>
      <p>정답 SHA-256 · {r.reference_sha256}</p><p>예측 SHA-256 · {r.predictions_sha256}</p>
    </details>
  </>;
}
