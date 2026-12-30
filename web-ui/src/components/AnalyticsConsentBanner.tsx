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

interface AnalyticsConsentBannerProps {
  locale?: 'ko' | 'en';
}

const COPY = {
  ko: {
    label: '사용 통계 수집 동의',
    title: '사용 통계 수집 안내',
    body: '집현전을 개선하는 데 쓰이는 사용 통계를 수집합니다. 검색어, 논문 제목, 비공개 URL은 보내지 않습니다. 로그인한 상태에서는 통계가 계정의 사용자 이름과 함께 저장됩니다.',
    deny: '동의 안 함',
    allow: '수집 허용',
  },
  en: {
    label: 'Analytics consent',
    title: 'Analytics notice',
    body: 'We collect usage statistics to improve Jiphyeonjeon. Search queries, paper titles, and private URLs are not sent. When you are signed in, analytics are stored with your account username.',
    deny: 'Decline',
    allow: 'Allow analytics',
  },
} as const;

export default function AnalyticsConsentBanner({ locale = 'ko' }: AnalyticsConsentBannerProps) {
  const [consent, setConsent] = useState<AnalyticsConsent | null>(() => {
    if (!isGA4Configured()) return 'denied';
    return readStoredConsent();
  });

  if (!isGA4Configured() || consent !== null) return null;

  const copy = COPY[locale];

  const chooseConsent = (nextConsent: AnalyticsConsent) => {
    setAnalyticsConsent(nextConsent);
    setConsent(nextConsent);
  };

  return (
    <aside className="analytics-choice" aria-label={copy.label}>
      <div>
        <strong>{copy.title}</strong>{' '}
        {copy.body}
      </div>
      <div className="analytics-choice-actions">
        <button type="button" onClick={() => chooseConsent('denied')}>{copy.deny}</button>
        <button type="button" onClick={() => chooseConsent('granted')}>{copy.allow}</button>
      </div>
    </aside>
  );
}
