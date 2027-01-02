import { Link } from 'react-router-dom';

export interface ReviewState {
  savedId?: string;
  running: boolean;
  blocked: boolean;
  saveStatus?: 'reading' | 'reportError' | 'saving' | 'saved' | 'failed' | 'startError';
  onSave: () => void;
}

interface ReviewActionProps {
  review: ReviewState;
  label: string;
  onStart: (rerun: boolean) => void;
  /** Asked before a first run that costs more than one paper. */
  confirmStart?: string;
}

export default function ReviewAction({ review, label, onStart, confirmStart }: ReviewActionProps) {
  const { running, blocked, savedId, saveStatus, onSave } = review;
  if (saveStatus === 'reportError' || saveStatus === 'reading') {
    return <span className="curriculum-review-status">
      {saveStatus === 'reading' ? '완료된 리포트를 불러오는 중…' : '분석 완료 · 리포트 확인 필요'}
    </span>;
  }
  if (running || saveStatus === 'saving') {
    return <span className="curriculum-review-status" role="status">
      {running ? '논문을 분석하고 있습니다…' : '분석을 마쳤습니다. 리뷰를 저장하고 있습니다…'}
    </span>;
  }
  if (saveStatus === 'failed') {
    return <button className="curriculum-detail-action-btn" onClick={onSave}>분석 없이 저장만 다시 시도</button>;
  }
  if (savedId) {
    return (
      <div className="curriculum-review-result">
        <Link className="curriculum-detail-action-btn" to={'/mypage?bookmark=' + encodeURIComponent(savedId)} state={{ fromLibrary: 'saved' }}>
          분석 완료 · 저장한 리뷰 열기
        </Link>
        <button className="curriculum-review-rerun" disabled={blocked} onClick={() => {
          if (window.confirm('새로 분석하면 이용량이 다시 차감될 수 있습니다. 다시 분석할까요?')) onStart(true);
        }}>다시 분석</button>
      </div>
    );
  }
  return <button className="curriculum-detail-action-btn deep-review" disabled={blocked} onClick={() => {
    if (!confirmStart || window.confirm(confirmStart)) onStart(false);
  }}>
    {saveStatus === 'startError' ? '분석 다시 시도' : label}
  </button>;
}
