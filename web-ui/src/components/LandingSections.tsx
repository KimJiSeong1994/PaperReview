import { useState } from 'react';
import { Link } from 'react-router-dom';
import { copyToClipboard } from '../utils/clipboard';
import { INTRODUCE_FAQ, INTRODUCE_SAMPLE_PATH } from '../seo/introduceFaq';
import { GITHUB_PROFILE_URL, LINKEDIN_PROFILE_URL } from './siteFooterData';
import './LandingSections.css';

type Locale = 'en' | 'ko';

interface LandingSectionsProps {
  locale?: Locale;
}

const GIT_INSTALL = [
  'git clone https://github.com/KimJiSeong1994/jiphyeonjeon-agent.git',
  'cd jiphyeonjeon-agent',
  'bash scripts/setup.sh',
].join('\n');

const WORKFLOW = {
  en: {
    kicker: 'How it works',
    title: 'What happens in one conversation',
    steps: [
      ['Ask', 'In your own words. Write dates and conditions as part of the sentence.'],
      ['Find', 'Relevant papers are gathered from multiple scholarly sources and deduplicated. Coverage varies with the question and source availability.'],
      ['Read', 'Tap a citation number to open its paper. When the source text is available, you can ask Jiphyeonjeon to highlight key sentences in the PDF.'],
      ['Go deeper', 'A fast review summarizes the main points. A full review checks important claims against the paper and reports the result.'],
    ],
    next: 'Bookmarks, curricula, and daily recommendations decide what to read next.',
  },
  ko: {
    kicker: '어떻게 동작하나요',
    title: '대화 한 번에 일어나는 일',
    steps: [
      ['묻기', '평소 말투 그대로. 기간·조건도 문장으로 적으면 됩니다.'],
      ['찾기', '여러 학술 출처에서 관련 논문을 찾아 중복을 정리합니다. 검색 범위는 질문과 출처의 응답에 따라 달라집니다.'],
      ['읽기', '답변의 인용 번호를 누르면 해당 논문을 볼 수 있습니다. 원문을 읽어 올 수 있으면 핵심 문장 표시를 요청할 수 있습니다.'],
      ['깊이', '빠른 리뷰는 핵심 내용을 요약합니다. 정밀 리뷰는 중요한 주장을 논문 원문과 대조하고 판정 결과를 보여 줍니다.'],
    ],
    next: '북마크·커리큘럼·일일 추천으로 다음 읽기를 정합니다.',
  },
} as const;

const OUTPUTS = {
  en: {
    kicker: 'Evidence in practice',
    title: 'What does the paper support?',
    exampleKicker: 'Separate example · Full review',
    claimLabel: 'Review claim',
    claim: 'The paper’s “causal gate” is not a validated directed causal edge. It is an undirected binary connection that opens a retrieval path.',
    sourceLabel: 'Where to verify it',
    source: 'In Algorithm 1, lines 6–7 create an undirected binary gate when the module pair passes the LLM check.',
    sourceLink: 'Open paper at page 4, Algorithm 1',
    verdictLabel: 'Verdict',
    verdict: 'The gate opens a retrieval path between modules. This alone does not establish causal direction or effect size.',
    readReview: 'Read the full evidence review (in Korean)',
    allReviews: 'Browse all public reviews (in Korean)',
  },
  ko: {
    kicker: '실제 근거 확인',
    title: '논문 원문은 어디까지 뒷받침할까요?',
    exampleKicker: '별도 사례 · 정밀 리뷰',
    claimLabel: '리뷰 주장',
    claim: '논문이 말하는 “인과 게이트”는 검증된 방향성 인과 간선이 아니라, 검색 경로를 여는 무방향 이진 연결입니다.',
    sourceLabel: '원문에서 확인할 위치',
    source: '알고리즘 1의 6~7행은 LLM 판정을 통과한 모듈 쌍에 무방향 이진 게이트를 생성합니다.',
    sourceLink: '원문 4쪽 · 알고리즘 1 열기',
    verdictLabel: '판정',
    verdict: '이 게이트는 모듈 사이의 검색 경로를 엽니다. 이 연결만으로 인과의 방향이나 효과 크기를 알 수는 없습니다.',
    readReview: '검토 과정이 담긴 리뷰 읽기',
    allReviews: '공개 리뷰 전체 보기',
  },
} as const;

const NEXT_ACTIONS = {
  en: {
    title: 'Choose what to do next',
    body: 'Write your own question, or inspect a public answer and its cited papers first.',
    ask: 'Write a question (Korean interface)',
    sample: 'View a public answer (in Korean)',
  },
  ko: {
    title: '이제 직접 질문하거나 공개 답변을 살펴보세요',
    body: '내 질문을 작성하거나, 로그인 없이 공개 답변과 연결된 근거를 먼저 확인할 수 있습니다.',
    ask: '내 질문 작성하기',
    sample: '공개 답변 보기',
  },
} as const;

const SKILLS = [
  { skill: 'jh-review-paper', en: ['Read one paper in depth', 'Deep-review this paper by arXiv ID or title'], ko: ['논문 하나를 깊게 읽고 싶다', 'arXiv ID 또는 논문 제목으로 딥리뷰해줘'] },
  { skill: 'jh-daily-digest', en: ['Decide what to read today', 'Brief me on today’s papers for this topic'], ko: ['오늘 무엇을 읽을지 정하고 싶다', '오늘 주제 기준으로 논문 브리핑 해줘'] },
  { skill: 'jh-explore', en: ['Expand from one paper', 'Find related work that follows from this paper'], ko: ['한 논문에서 관련 연구를 넓히고 싶다', '선택한 논문에서 이어지는 관련 연구를 찾아줘'] },
  { skill: 'jh-build-curriculum', en: ['Learn a topic in order', 'Build a study curriculum for this topic'], ko: ['주제를 처음부터 순서대로 배우고 싶다', '주제 기반 학습 커리큘럼을 짜줘'] },
];

const CLAUDE = {
  en: {
    kicker: 'Optional Claude extension',
    title: 'Bring your Jiphyeonjeon workflow into Claude',
    body: 'Jiphyeonjeon Agent is an optional open-source extension installed separately from the web app.',
    install: 'If the Jiphyeonjeon setup skill is already available, ask Claude:',
    installPrompt: 'Install the Jiphyeonjeon agent',
    requirements: 'On a new machine, install uv and Claude Code first. The terminal setup asks you to sign in and then registers the MCP server.',
    more: 'New-machine setup and research skills',
    terminal: 'After installing uv and Claude Code, run these commands in a terminal:',
    skills: 'Research skills',
    outroBefore: 'After installation, open ',
    outroAfter: ' in Claude Code and confirm that jiphyeonjeon appears as Connected.',
    repo: 'Agent GitHub repository (all MCP tools)',
  },
  ko: {
    kicker: '선택형 Claude 확장',
    title: '웹에서 하던 연구를 Claude로 확장합니다',
    body: '집현전 Agent는 웹 서비스와 별도로 설치하는 오픈소스 확장입니다.',
    install: '집현전 설치 스킬이 이미 준비돼 있다면 Claude에게 요청하세요.',
    installPrompt: '집현전 agent 설치해줘',
    requirements: '새 환경에서는 uv와 Claude Code를 먼저 설치하세요. 터미널 설치 중 집현전 로그인을 진행하고 MCP 서버를 등록합니다.',
    more: '새 환경 설치와 연구 스킬',
    terminal: 'uv와 Claude Code를 준비한 뒤 터미널에서 실행하세요.',
    skills: '연구 스킬',
    outroBefore: '설치 후 Claude Code의 ',
    outroAfter: ' 화면에서 jiphyeonjeon이 Connected로 표시되는지 확인하세요.',
    repo: 'Agent GitHub 저장소 (MCP 도구 전체)',
  },
} as const;

function CopySnippet({ text, locale }: { text: string; locale: Locale }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const multiline = text.includes('\n');

  const handleCopy = () => {
    setCopyState('idle');
    copyToClipboard(text)
      .then(() => {
        setCopyState('copied');
        window.setTimeout(() => setCopyState('idle'), 1500);
      })
      .catch(() => setCopyState('error'));
  };

  return (
    <div className={`landing-snippet-wrap${copyState === 'error' ? ' has-error' : ''}`}>
      <div className={`landing-snippet${multiline ? ' landing-snippet--block' : ''}`}>
        {multiline ? (
          <pre className="landing-snippet-text">{text}</pre>
        ) : (
          <code className="landing-snippet-text">{text}</code>
        )}
        <button
          type="button"
          className="landing-copy-btn"
          data-copied={copyState === 'copied'}
          onClick={handleCopy}
          aria-live="polite"
          aria-label={copyState === 'copied'
            ? (locale === 'ko' ? '클립보드에 복사했습니다' : 'Copied to clipboard')
            : (locale === 'ko' ? `“${text}” 복사` : `Copy “${text}”`)}
        >
          {copyState === 'copied' ? (locale === 'ko' ? '복사됨' : 'Copied') : (locale === 'ko' ? '복사' : 'Copy')}
        </button>
      </div>
      {copyState === 'error' && (
        <p className="landing-copy-error" role="alert">
          {locale === 'ko' ? '복사하지 못했습니다. 텍스트를 직접 선택해 주세요.' : 'Could not copy. Select the text manually.'}
        </p>
      )}
    </div>
  );
}

function SectionHeading({ kicker, title, body }: { kicker: string; title: string; body?: string }) {
  return (
    <header className="landing-section-header">
      <p className="intro-eyebrow">{kicker}</p>
      <h2 className="landing-section-title">{title}</h2>
      {body && <p className="landing-section-lead">{body}</p>}
    </header>
  );
}

// Mirrored in web-ui/scripts/create-static-routes.mjs and, as the Organization's
// founder, in seo/structuredData.ts; tests/test_introduce_claims.py compares them.
const MAKER = {
  en: 'Built and run by Jiseong (AI Researcher @ BIGVALUE)',
  ko: '만들고 운영하는 사람: Jiseong (AI Researcher @ BIGVALUE)',
} as const;

function LandingSections({ locale = 'en' }: LandingSectionsProps) {
  const workflow = WORKFLOW[locale];
  const outputs = OUTPUTS[locale];
  const claude = CLAUDE[locale];
  const next = NEXT_ACTIONS[locale];

  return (
    <div className="landing">
      <section className="intro-section" id="outputs">
        <SectionHeading kicker={outputs.kicker} title={outputs.title} />

        <article className="intro-evidence" aria-labelledby="evidence-example-title">
          <div className="landing-evidence-head">
            <p className="intro-chip intro-chip--accent">{outputs.exampleKicker}</p>
            <p className="landing-evidence-paper">CausalRAG2 · arXiv:2602.05143v2</p>
          </div>
          <div className="landing-evidence-grid">
            <div className="landing-evidence-cell">
              <p className="landing-evidence-label">{outputs.claimLabel}</p>
              <h3 id="evidence-example-title">{outputs.claim}</h3>
            </div>
            <div className="landing-evidence-cell">
              <p className="landing-evidence-label">{outputs.sourceLabel}</p>
              <p>{outputs.source}</p>
              <a
                className="landing-link landing-evidence-source"
                href="https://arxiv.org/pdf/2602.05143v2#page=4"
                target="_blank"
                rel="noreferrer noopener"
              >
                {outputs.sourceLink} ↗
              </a>
            </div>
          </div>
          <div className="intro-verdict">
            <span className="intro-chip intro-chip--accent">{outputs.verdictLabel}</span>
            <p>{outputs.verdict}</p>
            <Link className="landing-link intro-verdict-link" to="/blog/causalrag2-hugrag-hierarchical-causal-gating">{outputs.readReview} →</Link>
          </div>
        </article>

        <Link className="landing-link landing-output-more" to="/blog/category/paper-review">
          {outputs.allReviews} →
        </Link>
      </section>

      <section className="intro-section" id="workflow">
        <SectionHeading kicker={workflow.kicker} title={workflow.title} />
        <ol className="intro-steps">
          {workflow.steps.map(([label, body], index) => (
            <li className="intro-step" key={label}>
              <div className="intro-step-head">
                <span className="intro-step-num">0{index + 1}</span>
                <h3 className="intro-step-title">{label}</h3>
              </div>
              <p className="intro-step-body">{body}</p>
            </li>
          ))}
        </ol>
        <p className="intro-eyebrow landing-workflow-next">{workflow.next}</p>
      </section>

      <section className="intro-section" id="faq">
        <SectionHeading
          kicker={locale === 'ko' ? '자주 묻는 질문' : 'Frequently asked questions'}
          title={locale === 'ko' ? 'AI 논문 검색과 리뷰, 자주 묻는 질문' : 'Questions about AI paper search and review'}
        />
        {/* Collapsed on the page; the static copy and the FAQPage JSON-LD keep every answer. */}
        <div className="intro-faq-list">
          {INTRODUCE_FAQ[locale].map(item => (
            <details className="intro-faq-item" key={item.question}>
              <summary><h3>{item.question}</h3></summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </div>
        <div className="landing-next-actions">
          <div>
            <h3>{next.title}</h3>
            <p>{next.body}</p>
          </div>
          <div className="landing-next-links">
            <Link className="intro-btn" to="/">{next.ask}</Link>
            <Link className="intro-btn intro-btn--ghost" to={INTRODUCE_SAMPLE_PATH}>{next.sample}</Link>
          </div>
        </div>
      </section>

      <section className="intro-section intro-claude" id="claude" tabIndex={-1}>
        <SectionHeading kicker={claude.kicker} title={claude.title} body={claude.body} />

        <div className="landing-install">
          <p className="landing-install-label">{claude.install}</p>
          <CopySnippet locale={locale} text={claude.installPrompt} />
          <p className="landing-install-requirements">{claude.requirements}</p>

          <details className="landing-details">
            <summary className="landing-summary">{claude.more}</summary>
            <p className="landing-install-note">{claude.terminal}</p>
            <CopySnippet locale={locale} text={GIT_INSTALL} />
            <h3 className="landing-sub-title">{claude.skills}</h3>
            <ul className="landing-skill-map">
              {SKILLS.map(item => (
                <li className="landing-skill" key={item.skill}>
                  <div className="landing-skill-head">
                    <span className="landing-skill-situation">{item[locale][0]}</span>
                    <code className="landing-skill-name">{item.skill}</code>
                  </div>
                  <CopySnippet locale={locale} text={item[locale][1]} />
                </li>
              ))}
            </ul>
            <p className="landing-mcp-outro">
              {claude.outroBefore}
              <code className="landing-code">/mcp</code>
              {claude.outroAfter}
            </p>
            <a className="landing-link" href="https://github.com/KimJiSeong1994/jiphyeonjeon-agent" target="_blank" rel="noreferrer noopener">
              {claude.repo} →
            </a>
          </details>
        </div>
      </section>

      <p className="landing-maker" id="maker">
        {MAKER[locale]}
        {' · '}
        <a className="landing-link" href={GITHUB_PROFILE_URL} target="_blank" rel="me noopener noreferrer">GitHub</a>
        {' · '}
        <a className="landing-link" href={LINKEDIN_PROFILE_URL} target="_blank" rel="me noopener noreferrer">LinkedIn</a>
      </p>
    </div>
  );
}

export default LandingSections;
