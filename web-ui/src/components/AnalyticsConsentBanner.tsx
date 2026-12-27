import { useState } from 'react';
import {
  getStoredAnalyticsConsentState,
  isGA4Configured,
  setAnalyticsConsent,
  type AnalyticsConsent,
} from '../analytics/ga4';

function readStoredConsent(): AnalyticsConsent | null {
  if (typeof window === 'undefined') return 'denied';
  return getStoredAnalyticsConsentState(window.localStorage);
}

export default function AnalyticsConsentBanner() {
  const [consent, setConsent] = useState<AnalyticsConsent | null>(() => {
    if (!isGA4Configured()) return 'denied';
    return readStoredConsent();
  });

  if (!isGA4Configured() || consent !== null) return null;

  const chooseConsent = (nextConsent: AnalyticsConsent) => {
    setAnalyticsConsent(nextConsent);
    setConsent(nextConsent);
  };

  return (
    <aside className="analytics-choice" aria-label="사용 통계 수집 동의">
      <div>
        <strong>사용 통계 수집 안내</strong>{' '}
        집현전을 개선하는 데 쓰이는 사용 통계를 수집합니다. 검색어, 논문 제목, 비공개 URL은
        보내지 않습니다. 로그인한 상태에서는 통계가 계정의 사용자 이름과 함께 저장됩니다.
      </div>
      <div className="analytics-choice-actions">
        <button type="button" onClick={() => chooseConsent('denied')}>동의 안 함</button>
        <button type="button" onClick={() => chooseConsent('granted')}>수집 허용</button>
      </div>
    </aside>
  );
}
