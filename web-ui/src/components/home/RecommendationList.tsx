import { useState } from 'react';
import { mutateRecommendation, type RecommendationNotification } from '../../api/recommendations';
import { Row } from './HomeRow';

const feedback = { interested: '관심 있어요', already_seen: '이미 읽었어요', hide: '숨기기' };
type Action = keyof typeof feedback;
type Change = { item: RecommendationNotification; action: Action };

function externalLink(item: RecommendationNotification) {
  for (const value of [item.url, item.pdf_url]) {
    if (value && /^https?:\/\//i.test(value)) return value;
  }
  const doi = item.doi?.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '').trim();
  if (doi && /^10\.\d{4,9}\/\S+$/.test(doi)) return 'https://doi.org/' + doi;
  if (item.arxiv_id) return 'https://arxiv.org/abs/' + encodeURIComponent(item.arxiv_id);
  return undefined;
}

export function RecommendationList({ items, run, reload, ask }: {
  items: RecommendationNotification[]; run?: string | null; reload: () => void; ask: (text: string) => void;
}) {
  const [last, setLast] = useState<Change>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async ({ item, action }: Change, undo = false) => {
    if (!run || busy) return;
    setBusy(true);
    setError('');
    try {
      await mutateRecommendation({
        canonical_key: item.canonical_key, run_id: run, request_id: crypto.randomUUID(),
        ...(undo ? { action: 'undo', undo_action: action } : { action }),
      });
      setLast(undo ? undefined : { item, action });
      reload();
    } catch {
      setError('추천 설정을 저장하지 못했어요. 다시 시도해 주세요.');
    } finally {
      setBusy(false);
    }
  };
  return <>
    {last && <div className="home-pick-notice" role="status">
      <span>{last.item.title} · {feedback[last.action]} 반영됨</span>
      <button type="button" disabled={busy} onClick={() => void change(last, true)}>실행 취소</button>
    </div>}
    {error && <p className="home-empty" role="alert">{error}</p>}
    <ol className="home-list">
      {items.map((item, index) => (
        <Row key={item.canonical_key} lead={index + 1} label={item.title}
          meta={<>
            {item.reason && <span className="home-row-why">{item.reason}</span>}
            {[item.year, item.venue ?? item.candidate_sources?.[0]].filter(Boolean).join(' · ')}
          </>}
          to={externalLink(item)} external arrow={false}
          action={<div className="home-pick-actions">
            <button type="button" onClick={() => ask(`「${item.title}」 논문을 찾아서 연구 방법과 한계를 설명해 줘.`)}>질문 작성</button>
            {run && <details>
              <summary aria-label={`${item.title} 추천 조정`}>추천 조정</summary>
              <div>{(Object.keys(feedback) as Action[]).map(action => (
                <button type="button" key={action} disabled={busy}
                  onClick={() => void change({ item, action })}>{feedback[action]}</button>
              ))}</div>
            </details>}
          </div>}
        />
      ))}
    </ol>
  </>;
}
