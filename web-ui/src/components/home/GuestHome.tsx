import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { trackSampleView } from '../../analytics/events';
import type { SampleSummary } from '../../types';
import { Icon } from './HomeRow';
import MascotFace from './MascotFace';
import TrendsBlock from './TrendsBlock';

interface GuestHomeProps {
  /** The guest composer, built by the home so it shares the login gate and draft state. */
  composer: ReactNode;
  samples: SampleSummary[];
  draftSuggestion?: ReactNode;
}

/**
 * Signed-out research home: direct sample links keep the user's draft intact.
 */
function GuestHome({ composer, samples, draftSuggestion }: GuestHomeProps) {
  return (
    <main id="main" className="research-home-main" aria-labelledby="home-title">
      <div className="research-home-inner">
        <section className="home-guest-intro" aria-labelledby="home-title">
          <MascotFace size={76} className="research-home-mascot" />
          <h1 id="home-title" className="home-title">오늘은 <span className="home-title-accent">어떤 논문</span>부터 볼까요?</h1>
          <p className="home-lead">질문을 적거나, 공개 예시에서 답변과 근거를 먼저 살펴보세요.</p>

          <div className="home-guest-ask">
            {composer}
            {draftSuggestion}
            <p className="home-composer-note">내 질문은 로그인 후 무료로 검색·대화해요. PDF는 이 기기에서만 열립니다.</p>
          </div>

          {samples.length > 0 && (
            <section className="home-samples" aria-labelledby="home-samples">
              <div className="home-samples-head">
                <h2 id="home-samples">샘플 질문</h2>
                <span>로그인 없이 바로 보기</span>
              </div>
              <ul className="home-sample-cards">
                {samples.map(sample => (
                    <li key={sample.slug}>
                      <Link className="home-sample-card" to={`/samples/${sample.slug}`}
                        onClick={() => trackSampleView('home_card', sample.slug)}>
                        <span className="ws-sample-symbol"><Icon name={sample.slug.includes('memory') ? 'course' : sample.slug.includes('vs-') ? 'compare' : 'book'} /></span>
                        <span className="home-sample-card-text">
                          <span className="home-sample-card-title">{sample.question}</span>
                          <span className="home-sample-card-meta">{sample.title}</span>
                        </span>
                        <span className="home-sample-card-icon" aria-hidden="true">↗</span>
                      </Link>
                    </li>
                ))}
              </ul>
            </section>
          )}
          <TrendsBlock />
        </section>

        <p className="home-disclaimer">AI 리뷰도 틀릴 수 있어요. 중요한 주장은 원문 근거를 한 번 더 확인해 주세요.</p>
      </div>
    </main>
  );
}

export default GuestHome;
