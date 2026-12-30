import { useState } from 'react';
import { Link } from 'react-router-dom';
import LandingSections from './LandingSections';
import MascotFace from './home/MascotFace';
import { INTRODUCE_SAMPLE_PATH } from '../seo/introduceFaq';
import sample from '../seo/introduceSample.json';
import './IntroducePage.css';

export type IntroduceLocale = 'en' | 'ko';

const COPY = {
  en: {
    pill: 'AI for paper research · free after sign-in',
    title: 'Find the papers.',
    titleAccent: 'Read the evidence.',
    lead: 'Ask about a topic or a paper. Follow citations to the papers behind the answer, then use a full review to check claims against the text.',
    ask: 'Ask in Korean',
    sample: 'View sample in Korean',
    note: 'Read sample answers and public reviews without signing in.',
    nav: 'On this page',
    proof: 'Evidence check',
    faq: 'FAQ',
    sampleLabel: 'Sample answer from Jiphyeonjeon',
    sampleMeta: 'Public answer · translated from Korean',
    citations: 'Cited papers for this sentence',
    source: 'View paper',
    fullAnswer: `Full answer with ${sample.cited} citations (Korean)`,
    coverage: `${sample.cited} of ${sample.total} papers cited`,
  },
  ko: {
    pill: '논문 연구 AI · 로그인 후 무료',
    title: '논문을 찾은 뒤,',
    titleAccent: '근거까지 읽습니다.',
    lead: '주제나 논문 제목을 물어보세요. 답변의 인용 번호를 누르면 근거가 된 논문을 볼 수 있어요. 정밀 리뷰에서는 주요 주장을 원문과 대조합니다.',
    ask: '내 질문 작성하기',
    sample: '샘플 답변 보기',
    note: '샘플 답변과 공개 리뷰는 로그인 없이 볼 수 있어요.',
    nav: '소개 바로가기',
    proof: '원문 검토 예시',
    faq: '자주 묻는 질문',
    sampleLabel: '집현전 샘플 답변',
    sampleMeta: '공개 답변 요약',
    citations: '이 문장의 인용 논문',
    source: '논문 출처 열기',
    fullAnswer: `전체 답변과 근거 ${sample.cited}편 보기`,
    coverage: `검색 결과 ${sample.total}편 중 ${sample.cited}편 인용`,
  },
};

function IntroducePage({ locale = 'en' }: { locale?: IntroduceLocale }) {
  const copy = COPY[locale];
  const [paper, setPaper] = useState(sample.papers[1]);
  const ko = locale === 'ko';

  return (
    <main id="main" tabIndex={-1} className="main-content introduce-shell" lang={locale}>
      <div className="introduce-page">
        <header className="introduce-hero">
          <div className="introduce-hero-copy">
            <p className="introduce-pill">{copy.pill}</p>
            <h1 className="introduce-title">
              {copy.title}
              <span>{copy.titleAccent}</span>
            </h1>
            <div className="introduce-mascot">
              <MascotFace size={80} className="introduce-face" />
              <p className="introduce-lead">{copy.lead}</p>
            </div>
            <div className="intro-cta-group">
              <div className="introduce-cta">
                <Link className="intro-btn" to="/">{copy.ask}</Link>
                <Link className="intro-btn intro-btn--ghost" to={INTRODUCE_SAMPLE_PATH}>{copy.sample}</Link>
              </div>
              <p className="introduce-hero-note">{copy.note}</p>
              <nav className="introduce-jumps" aria-label={copy.nav}>
                <a href="#outputs">{copy.proof} <span aria-hidden="true">↓</span></a>
                <a href="#faq">{copy.faq} <span aria-hidden="true">↓</span></a>
              </nav>
            </div>
          </div>

          <section className="introduce-sample" id="sample" aria-label={copy.sampleLabel}>
            <p className="introduce-sample-meta">
              {copy.sampleMeta} · <time dateTime={sample.asof}>{sample.asof}</time>
            </p>
            <h2 className="introduce-sample-question">{sample[locale].question}</h2>
            <p className="introduce-sample-answer">{sample[locale].answer}</p>
            <div className="introduce-citations" role="group" aria-label={copy.citations}>
              {sample.papers.map(item => (
                <button
                  key={item.rank}
                  type="button"
                  aria-pressed={paper.rank === item.rank}
                  aria-controls="sample-paper"
                  onClick={() => setPaper(item)}
                >
                  {item.rank} · {item[locale]}
                </button>
              ))}
            </div>
            <div id="sample-paper" className="introduce-paper" aria-live="polite" aria-atomic="true">
              <p className="introduce-paper-label">
                {ko ? `${paper.rank}번 논문` : `Paper ${paper.rank}`} · {paper[locale]}
              </p>
              <h3 lang="en">{paper.title}</h3>
              <p className="introduce-paper-byline">
                {paper.author} {ko ? '외' : 'et al.'} · {paper.year} · {paper.venue}
              </p>
              <a href={paper.url} target="_blank" rel="noopener noreferrer">
                {copy.source} <span aria-hidden="true">↗</span>
              </a>
            </div>
            <div className="introduce-sample-foot">
              <Link className="intro-btn" to={INTRODUCE_SAMPLE_PATH}>{copy.fullAnswer} <span aria-hidden="true">→</span></Link>
              <span>{copy.coverage}</span>
            </div>
          </section>
        </header>

        <LandingSections locale={locale} />
      </div>
    </main>
  );
}

export default IntroducePage;
