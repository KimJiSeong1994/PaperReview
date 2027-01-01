import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type Learning, setLearning, type Vote, type createRecorder } from '../api/searchFeedback';
import { relations, type Followup } from '../api/graphFollowup';
import { useModalDialog } from './home/useModalDialog';

export function LearningSettings({ value, update, dismiss }: {
  value: Learning; update: (next: Learning) => void; dismiss: () => void;
}) {
  const ref = useModalDialog();
  const [session] = useState(() => {
    try { return localStorage.getItem('access_token'); } catch { return null; }
  });
  const [status, setStatus] = useState<'ready' | 'busy' | 'failed' | 'saved'>('ready');
  const enabled = !!value.grant;
  async function save() {
    setStatus('busy');
    try {
      update(await setLearning(value, session));
      setStatus('saved');
    } catch { setStatus('failed'); }
  }
  return createPortal(<dialog ref={ref} className="gr-pane gr-dialog ag-settings" aria-label="검색 맞춤 설정"
    onCancel={e => { e.preventDefault(); dismiss(); }}>
    <header className="gr-head">
      <h2>검색 맞춤 설정</h2>
      <button className="gr-close" type="button" data-autofocus onClick={dismiss}>닫기</button>
    </header>
    <div className="ag-settings-body">
      <strong>{!value.available ? '평가 반영 일시 중지' : enabled ? '내 평가 반영 중' : '내 평가 반영 꺼짐'}</strong>
      {value.preferred && <p>우선 탐색하는 관계 · {relations[value.preferred]}</p>}
      <p>동의하면 새 후보의 노출·열기·평가와 탐색 유형을 계정에 기록합니다. 최근 30일의 직접 평가로 다음 검색에서 먼저 살펴볼 논문 관계를 정합니다.</p>
      <p>선행·후속 연구를 직접 지정하면 그 방향을 따릅니다. 클릭만으로 선호가 바뀌지 않습니다.</p>
      <details>
        <summary>기록 범위와 삭제 방법</summary>
        <p>일반 주제와 관련 논문 검색에서 같은 관계에 대해 ‘도움 됨’이 ‘관련 없음’보다 3회 이상 많고 단독 1위이면 우선합니다. 검색 한 건당 관계별로 한 번만 계산합니다.</p>
        <p>탐색 시간, 경로와 후보 순서도 기록합니다. 검색어·논문 제목·원문·대화는 이 기록에 저장하지 않습니다.</p>
        <p>최근 30일의 기록으로 선호를 계산하고, 만료 기록은 다음 기록 조회나 정리 작업 때 삭제합니다. 동의를 철회하면 기록과 선호를 함께 삭제합니다.</p>
      </details>
      <p className="gr-muted">선택 사항입니다. 동의하지 않아도 기본 검색과 자동 탐색을 이용할 수 있습니다.</p>
      {status === 'failed' && <p role="alert">설정을 저장하지 못했습니다. 다시 시도해 주세요.</p>}
      {status === 'saved' && <p role="status">{enabled ? '다음 검색부터 평가할 수 있습니다.' : '검색 평가 기록과 선호를 삭제했습니다.'}</p>}
      <button type="button" className={enabled ? 'ag-revoke' : 'gr-primary'} disabled={status === 'busy' || (!enabled && !value.available)}
        onClick={() => void save()}>{enabled ? '동의 철회 및 기록 삭제' : '기록에 동의하고 평가 반영'}</button>
    </div>
  </dialog>, document.body);
}

type Candidate = Followup['additions'][number];
export function FeedbackCandidate({ item, slot, record, onPreference }: {
  item: Candidate; slot: number; record?: ReturnType<typeof createRecorder>;
  onPreference: (preferred: Learning['preferred']) => void;
}) {
  const node = useRef<HTMLElement>(null);
  const [vote, setVote] = useState<Vote>('clear');
  const [status, setStatus] = useState<'ready' | 'busy' | 'failed'>('ready');
  useEffect(() => {
    if (!record || !node.current || typeof IntersectionObserver !== 'function') return;
    let visible = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let counted = false;
    const schedule = () => {
      clearTimeout(timer);
      if (!visible || document.hidden || counted) return;
      timer = setTimeout(() => {
        counted = true;
        void record({ kind: 'viewed', slot });
      }, 1000);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      schedule();
    }, { threshold: 0.5 });
    observer.observe(node.current);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [record, slot]);

  async function rate(next: Vote) {
    if (!record) return;
    const kind = vote === next ? 'clear' : next;
    setStatus('busy');
    try {
      const { preferred } = await record({ kind, slot });
      setVote(kind);
      setStatus('ready');
      onPreference(preferred);
    } catch { setStatus('failed'); }
  }
  return <section ref={node}>
    <span>{item.seed_rank}번의 {relations[item.via]} 후보{item.year && ' · ' + item.year}</span>
    <a href={item.url} target="_blank" rel="noopener noreferrer"
      onClick={() => { if (record) void record({ kind: 'opened', slot }); }}>{item.title} ↗</a>
    {item.excerpt && <blockquote>{item.excerpt}</blockquote>}
    {record && <div className="ag-votes" role="group" aria-label={item.title + ' 후보 평가'}>
      <button type="button" disabled={status === 'busy'} aria-pressed={vote === 'helpful'} onClick={() => void rate('helpful')}>도움 됨</button>
      <button type="button" disabled={status === 'busy'} aria-pressed={vote === 'irrelevant'} onClick={() => void rate('irrelevant')}>관련 없음</button>
      {status === 'failed' && <span role="alert">평가를 저장하지 못했습니다.</span>}
    </div>}
  </section>;
}
