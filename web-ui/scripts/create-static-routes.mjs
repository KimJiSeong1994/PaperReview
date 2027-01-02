import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const webUiDirectory = resolve(scriptDirectory, '..');
const sourcePath = resolve(webUiDirectory, 'dist/index.html');
const destinationPath = resolve(webUiDirectory, 'dist/introduce/index.html');
const koreanDestinationPath = resolve(webUiDirectory, 'dist/ko/introduce/index.html');

const title = 'AI Paper Search & Review | About Jiphyeonjeon';
// Same text as INTRODUCE_META in src/seo/structuredData.ts (structuredData.test checks).
const description =
  'Find relevant papers with Jiphyeonjeon, follow citations from an answer to its sources, and check claims against the text in a full review.';
const canonical = 'https://jiphyeonjeon.kr/introduce/';
const robots = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

// Same questions and answers as src/seo/introduceFaq.ts, word for word (structuredData.test
// checks): the static FAQ and its FAQPage JSON-LD are both built from these.
const faq = {
  en: [
    ['What kind of AI paper search tool is Jiphyeonjeon?', 'Ask a research question to find relevant papers. Follow numbered citations to check sources. The research panel separates cited papers from the full list and shows a graph when relationships are available.'],
    ['What can I use without signing in?', 'Sample answers and public paper reviews are open without an account. Sign in, free of charge, to ask your own questions and keep your conversations.'],
    ['How are claims in an AI paper review verified?', 'In a full review. Each key claim is checked against the paper and marked as verified, partially verified, unverified, or contradicted. A fast review summarizes the paper without checking claims.'],
    ['Which sources does it search?', 'Sources include arXiv, Google Scholar, OpenAlex, DBLP and Connected Papers. Korean research can also be found through KCI and the Korean-language filter in OpenAlex. Coverage depends on the question and source availability.'],
    ['Who is Jiphyeonjeon for?', 'Researchers and graduate students entering a new field, research engineers comparing methods, and readers who need to test a paper’s claims against its evidence.'],
  ],
  ko: [
    ['집현전은 어떤 AI 논문 검색 도구인가요?', '연구 질문에 맞는 논문을 찾고 인용 번호로 근거를 확인할 수 있는 AI 연구 도우미입니다. 연구 자료에서 답변 근거와 전체 목록을 나눠 보고, 논문 간 연결이 있으면 관계 그래프도 살펴볼 수 있습니다.'],
    ['로그인 없이 무엇을 사용할 수 있나요?', '샘플 답변과 공개 논문 리뷰는 로그인 없이 볼 수 있습니다. 직접 질문하고 대화를 저장하려면 로그인하세요. 로그인 후 무료로 이용합니다.'],
    ['AI 논문 리뷰의 주장은 어떻게 검증하나요?', '정밀 리뷰에서 검증합니다. 주요 주장을 원문과 대조하고 근거와 함께 확인·부분·미확인·반박 상태를 표시합니다. 빠른 리뷰는 핵심 내용을 요약하며 주장 검증 단계는 없습니다.'],
    ['어떤 출처에서 논문을 찾나요?', 'arXiv, Google Scholar, OpenAlex, DBLP, Connected Papers 등을 검색합니다. 국내 연구는 KCI와 OpenAlex의 한국어 논문 필터도 활용합니다. 검색 범위는 질문과 출처의 응답에 따라 달라집니다.'],
    ['누구에게 적합한 연구 도구인가요?', '새 주제의 핵심 논문을 찾는 연구자와 대학원생, 여러 방법론을 비교하는 리서치 엔지니어, 논문의 주장을 실제 근거와 대조해야 하는 독자에게 맞습니다.'],
  ],
};

const faqHtml = locale => faq[locale]
  .map(([question, answer]) => `          <h3>${question}</h3>\n          <p>${answer}</p>`)
  .join('\n');

const faqPage = (locale, url) => ({
  '@type': 'FAQPage',
  '@id': `${url}#faq`,
  url,
  inLanguage: locale,
  isPartOf: { '@id': `${url}#about` },
  mainEntity: faq[locale].map(([question, answer]) => ({
    '@type': 'Question',
    name: question,
    acceptedAnswer: { '@type': 'Answer', text: answer },
  })),
});

// Keep this small excerpt in sync with the public conversation via tests/test_introduce_claims.py.
const sample = JSON.parse(await readFile(resolve(webUiDirectory, 'src/seo/introduceSample.json'), 'utf8'));
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function sampleHtml(locale) {
  const ko = locale === 'ko';
  const papers = sample.papers.map(paper => `
          <li value="${paper.rank}">${escapeText(paper[locale])} ·
            <a lang="en" href="${escapeText(paper.url)}">${escapeText(paper.title)}</a>
            (${escapeText(paper.author)} ${ko ? '외' : 'et al.'} · ${paper.year} · ${escapeText(paper.venue)})
          </li>`).join('');
  return `
        <section id="sample">
          <h2>${escapeText(sample[locale].question)}</h2>
          <p>${ko ? '공개 답변 요약' : 'Public answer translated from Korean'} · ${sample.asof}</p>
          <p>${escapeText(sample[locale].answer)}</p>
          <h3>${ko ? '이 문장의 인용 논문' : 'Cited papers for this sentence'}</h3>
          <ol>${papers}</ol>
        </section>`;
}

const staticContent = `
      <main id="main" data-static-route="introduce">
        <header>
          <p>AI for paper research · free after sign-in</p>
          <h1>Find the papers. Read the evidence.</h1>
          <p>Ask about a topic or a paper. Follow citations to the papers behind the answer, then use a full review to check claims against the text.</p>
          <p><a href="/">Ask in Korean</a> · <a href="#sample">View sample answer</a></p>
          <p>Read sample answers and public reviews without signing in.</p>
          <nav><a href="#outputs">Evidence check</a> · <a href="#faq">FAQ</a></nav>
        </header>
        ${sampleHtml('en')}
        <section id="outputs">
          <h2>What does the paper support?</h2>
          <h3>Separate example · Full review · CausalRAG2 · arXiv:2602.05143v2</h3>
          <p><strong>Review claim</strong> The paper’s “causal gate” is not a validated directed causal edge. It is an undirected binary connection that opens a retrieval path.</p>
          <p>In Algorithm 1, lines 6–7 create an undirected binary gate when the module pair passes the LLM check. <a href="https://arxiv.org/pdf/2602.05143v2#page=4">Open paper at page 4, Algorithm 1</a></p>
          <p><strong>Verdict</strong> The gate opens a retrieval path between modules. This alone does not establish causal direction or effect size.</p>
          <p><a href="/blog/causalrag2-hugrag-hierarchical-causal-gating">Read the full evidence review (in Korean)</a></p>
          <p><a href="/blog/category/paper-review">Browse all public reviews (in Korean)</a></p>
        </section>
        <section id="workflow">
          <h2>What happens in one conversation</h2>
          <ol>
            <li><strong>Ask</strong> — In your own words. Write dates and conditions as part of the sentence.</li>
            <li><strong>Find</strong> — Relevant papers are gathered from multiple scholarly sources and deduplicated. Coverage varies with the question and source availability.</li>
            <li><strong>Read</strong> — Tap a citation number to open its paper. When the source text is available, you can ask Jiphyeonjeon to highlight key sentences in the PDF.</li>
            <li><strong>Go deeper</strong> — A fast review summarizes the main points. A full review checks important claims against the paper and reports the result.</li>
          </ol>
          <p>Bookmarks, curricula, and daily recommendations decide what to read next.</p>
        </section>
        <section id="faq">
          <h2>Questions about AI paper search and review</h2>
${faqHtml('en')}
        </section>
        <p><a href="/">Ask in Korean</a> · <a href="#sample">View sample answer</a></p>
        <section id="claude">
          <h2>Use Jiphyeonjeon with Claude</h2>
          <p>Jiphyeonjeon Agent is an optional open-source extension installed separately from the web app.</p>
          <p>On a new machine, install uv and Claude Code first. The terminal setup asks you to sign in and then registers the MCP server.</p>
          <p><a href="https://github.com/KimJiSeong1994/jiphyeonjeon-agent">View installation instructions and source</a></p>
        </section>
        <p id="maker">Built and run by Jiseong (AI Researcher @ BIGVALUE) · <a href="https://github.com/KimJiSeong1994" rel="me noopener noreferrer">GitHub</a> · <a href="https://www.linkedin.com/in/jiseong-kim-868218193/" rel="me noopener noreferrer">LinkedIn</a></p>
        <nav aria-label="Main pages">
          <a href="/">Home</a> · <a href="/blog">Research blog</a> · <a href="/blog/category/paper-review">Public paper reviews</a>
        </nav>
        <footer>
          <span>© Jiphyeonjeon</span>
          <a href="https://www.youtube.com/channel/UC_MT1i-VXfY9Mbocwd3qGSw" rel="me noopener noreferrer">YouTube</a> ·
          <a href="https://github.com/KimJiSeong1994" rel="me noopener noreferrer">GitHub</a>
          · <a href="https://www.linkedin.com/in/jiseong-kim-868218193/" rel="me noopener noreferrer">LinkedIn</a>
        </footer>
      </main>
`;

const koreanTitle = 'AI 논문 검색·리뷰 도구 | 집현전 소개';
const koreanDescription =
  '집현전은 관련 논문을 찾고 답변의 인용 근거를 확인할 수 있는 AI 연구 도우미입니다. 정밀 리뷰에서는 주요 주장을 원문과 대조합니다.';
const koreanCanonical = 'https://jiphyeonjeon.kr/ko/introduce/';
const koreanStaticContent = `
      <main id="main" data-static-route="introduce-ko">
        <header>
          <p>논문 연구 AI · 로그인 후 무료</p>
          <h1>논문을 찾은 뒤, 근거까지 읽습니다.</h1>
          <p>주제나 논문 제목을 물어보세요. 답변의 인용 번호를 누르면 근거가 된 논문을 볼 수 있어요. 정밀 리뷰에서는 주요 주장을 원문과 대조합니다.</p>
          <p><a href="/">내 질문 작성하기</a> · <a href="#sample">샘플 답변 보기</a></p>
          <p>샘플 답변과 공개 리뷰는 로그인 없이 볼 수 있어요.</p>
          <nav><a href="#outputs">원문 검토 예시</a> · <a href="#faq">자주 묻는 질문</a></nav>
        </header>
        ${sampleHtml('ko')}
        <section id="outputs">
          <h2>논문 원문은 어디까지 뒷받침할까요?</h2>
          <h3>별도 사례 · 정밀 리뷰 · CausalRAG2 · arXiv:2602.05143v2</h3>
          <p><strong>리뷰 주장</strong> 논문이 말하는 “인과 게이트”는 검증된 방향성 인과 간선이 아니라, 검색 경로를 여는 무방향 이진 연결입니다.</p>
          <p>알고리즘 1의 6~7행은 LLM 판정을 통과한 모듈 쌍에 무방향 이진 게이트를 생성합니다. <a href="https://arxiv.org/pdf/2602.05143v2#page=4">원문 4쪽 · 알고리즘 1 열기</a></p>
          <p><strong>판정</strong> 이 게이트는 모듈 사이의 검색 경로를 엽니다. 이 연결만으로 인과의 방향이나 효과 크기를 알 수는 없습니다.</p>
          <p><a href="/blog/causalrag2-hugrag-hierarchical-causal-gating">검토 과정이 담긴 리뷰 읽기</a></p>
          <p><a href="/blog/category/paper-review">공개 리뷰 전체 보기</a></p>
        </section>
        <section id="workflow">
          <h2>대화 한 번에 일어나는 일</h2>
          <ol>
            <li><strong>묻기</strong> — 평소 말투 그대로. 기간·조건도 문장으로 적으면 됩니다.</li>
            <li><strong>찾기</strong> — 여러 학술 출처에서 관련 논문을 찾아 중복을 정리합니다. 검색 범위는 질문과 출처의 응답에 따라 달라집니다.</li>
            <li><strong>읽기</strong> — 답변의 인용 번호를 누르면 해당 논문을 볼 수 있습니다. 원문을 읽어 올 수 있으면 핵심 문장 표시를 요청할 수 있습니다.</li>
            <li><strong>깊이</strong> — 빠른 리뷰는 핵심 내용을 요약합니다. 정밀 리뷰는 중요한 주장을 논문 원문과 대조하고 판정 결과를 보여 줍니다.</li>
          </ol>
          <p>북마크·커리큘럼·일일 추천으로 다음 읽기를 정합니다.</p>
        </section>
        <section id="faq">
          <h2>AI 논문 검색과 리뷰, 자주 묻는 질문</h2>
${faqHtml('ko')}
        </section>
        <p><a href="/">내 질문 작성하기</a> · <a href="#sample">공개 답변 보기</a></p>
        <section id="claude">
          <h2>Claude에서 집현전 활용하기</h2>
          <p>집현전 Agent는 웹 서비스와 별도로 설치하는 오픈소스 확장입니다.</p>
          <p>새 환경에서는 uv와 Claude Code를 먼저 설치하세요. 터미널 설치 중 집현전 로그인을 진행하고 MCP 서버를 등록합니다.</p>
          <p><a href="https://github.com/KimJiSeong1994/jiphyeonjeon-agent">집현전 Agent 설치와 소스 보기</a></p>
        </section>
        <p id="maker">만들고 운영하는 사람: Jiseong (AI Researcher @ BIGVALUE) · <a href="https://github.com/KimJiSeong1994" rel="me noopener noreferrer">GitHub</a> · <a href="https://www.linkedin.com/in/jiseong-kim-868218193/" rel="me noopener noreferrer">LinkedIn</a></p>
        <nav aria-label="주요 페이지">
          <a href="/">홈</a> · <a href="/blog">연구 블로그</a> · <a href="/blog/category/paper-review">공개 논문 리뷰</a>
        </nav>
        <footer>
          <span>© Jiphyeonjeon (집현전)</span>
          <a href="https://www.youtube.com/channel/UC_MT1i-VXfY9Mbocwd3qGSw" rel="me noopener noreferrer">YouTube</a> ·
          <a href="https://github.com/KimJiSeong1994" rel="me noopener noreferrer">GitHub</a>
          · <a href="https://www.linkedin.com/in/jiseong-kim-868218193/" rel="me noopener noreferrer">LinkedIn</a>
        </footer>
      </main>
`;

const replacements = [
  [/<html lang="ko">/, '<html lang="en">'],
  [/(<meta\s+name="robots"\s+content=")[^"]*("\s*\/?>)/, `$1${robots}$2`],
  [/(<meta\s+name="description"\s+content=")[^"]*("\s*\/?>)/, `$1${description}$2`],
  [/(<link\s+rel="canonical"\s+href=")[^"]*("\s*\/?>)/, `$1${canonical}$2`],
  [/(<meta\s+property="og:title"\s+content=")[^"]*("\s*\/?>)/, `$1${title}$2`],
  [/(<meta\s+property="og:description"\s+content=")[^"]*("\s*\/?>)/, `$1${description}$2`],
  [/(<meta\s+property="og:url"\s+content=")[^"]*("\s*\/?>)/, `$1${canonical}$2`],
  [/(<meta\s+property="og:locale"\s+content=")[^"]*("\s*\/?>)/, '$1en_US$2'],
  [/(<meta\s+property="og:locale:alternate"\s+content=")[^"]*("\s*\/?>)/, '$1ko_KR$2'],
  [/(<meta\s+name="twitter:title"\s+content=")[^"]*("\s*\/?>)/, `$1${title}$2`],
  [/(<meta\s+name="twitter:description"\s+content=")[^"]*("\s*\/?>)/, `$1${description}$2`],
  [/(<meta\s+property="og:image:alt"\s+content=")[^"]*("\s*\/?>)/, `$1${title}$2`],
  [/(<meta\s+name="twitter:image"[^>]*>)/, `$1\n    <meta name="twitter:image:alt" content="${title}" />`],
  [/<title>[^<]*<\/title>/, `<title>${title}</title>`],
];

const shell = await readFile(sourcePath, 'utf8');
let document = shell;

for (const [pattern, replacement] of replacements) {
  if (!pattern.test(document)) {
    throw new Error(`Static route generation failed: expected markup was not found: ${pattern}`);
  }
  document = document.replace(pattern, replacement);
}

const homeGraphPattern = /<script type="application\/ld\+json" id="home-json-ld">\s*([\s\S]*?)\s*<\/script>/;
const homeGraphMatch = document.match(homeGraphPattern);
if (!homeGraphMatch) {
  throw new Error('Static route generation failed: home JSON-LD graph was not found');
}

const introduceGraph = JSON.parse(homeGraphMatch[1]);
introduceGraph['@graph'].push(
  {
    '@type': 'AboutPage',
    '@id': `${canonical}#about`,
    url: canonical,
    name: title,
    description,
    inLanguage: 'en',
    isPartOf: { '@id': 'https://jiphyeonjeon.kr/#website' },
    about: { '@id': 'https://jiphyeonjeon.kr/#app' },
    mainEntity: { '@id': 'https://jiphyeonjeon.kr/#app' },
    publisher: { '@id': 'https://jiphyeonjeon.kr/#organization' },
  },
  {
    '@type': 'BreadcrumbList',
    '@id': `${canonical}#breadcrumb`,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Jiphyeonjeon', item: 'https://jiphyeonjeon.kr/' },
      { '@type': 'ListItem', position: 2, name: 'About', item: canonical },
    ],
  },
  faqPage('en', canonical),
);
document = document.replace(
  homeGraphPattern,
  `<script type="application/ld+json" id="seo-json-ld">\n${JSON.stringify(introduceGraph, null, 2)}\n    </script>`,
);

const rootPattern = /<div id="root">[\s\S]*?<\/div>\s*(?=<\/body>)/;
if (!rootPattern.test(document)) {
  throw new Error('Static route generation failed: SPA fallback content was not found');
}
document = document.replace(rootPattern, `<div id="root">${staticContent}    </div>\n    `);
document = document.replace(
  '</head>',
  `    <link rel="alternate" hreflang="en" href="${canonical}" />\n`
  + `    <link rel="alternate" hreflang="ko" href="${koreanCanonical}" />\n`
  + `    <link rel="alternate" hreflang="x-default" href="${canonical}" />\n  </head>`,
);

await mkdir(dirname(destinationPath), { recursive: true });
await writeFile(destinationPath, document, 'utf8');

console.log(`Created static SPA entry: ${destinationPath}`);

const koreanReplacements = [
  [/(<meta\s+name="robots"\s+content=")[^"]*("\s*\/?>)/, `$1${robots}$2`],
  [/(<meta\s+name="description"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanDescription}$2`],
  [/(<link\s+rel="canonical"\s+href=")[^"]*("\s*\/?>)/, `$1${koreanCanonical}$2`],
  [/(<meta\s+property="og:title"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanTitle}$2`],
  [/(<meta\s+property="og:description"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanDescription}$2`],
  [/(<meta\s+property="og:url"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanCanonical}$2`],
  [/(<meta\s+property="og:locale"\s+content=")[^"]*("\s*\/?>)/, '$1ko_KR$2'],
  [/(<meta\s+property="og:locale:alternate"\s+content=")[^"]*("\s*\/?>)/, '$1en_US$2'],
  [/(<meta\s+name="twitter:title"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanTitle}$2`],
  [/(<meta\s+name="twitter:description"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanDescription}$2`],
  [/(<meta\s+property="og:image:alt"\s+content=")[^"]*("\s*\/?>)/, `$1${koreanTitle}$2`],
  [/(<meta\s+name="twitter:image"[^>]*>)/, `$1\n    <meta name="twitter:image:alt" content="${koreanTitle}" />`],
  [/<title>[^<]*<\/title>/, `<title>${koreanTitle}</title>`],
];

let koreanDocument = shell;
for (const [pattern, replacement] of koreanReplacements) {
  if (!pattern.test(koreanDocument)) {
    throw new Error(`Korean static route generation failed: expected markup was not found: ${pattern}`);
  }
  koreanDocument = koreanDocument.replace(pattern, replacement);
}

const koreanHomeGraphMatch = koreanDocument.match(homeGraphPattern);
if (!koreanHomeGraphMatch) {
  throw new Error('Korean static route generation failed: home JSON-LD graph was not found');
}
const koreanGraph = JSON.parse(koreanHomeGraphMatch[1]);
koreanGraph['@graph'].push(
  {
    '@type': 'AboutPage',
    '@id': `${koreanCanonical}#about`,
    url: koreanCanonical,
    name: koreanTitle,
    description: koreanDescription,
    inLanguage: 'ko',
    isPartOf: { '@id': 'https://jiphyeonjeon.kr/#website' },
    about: { '@id': 'https://jiphyeonjeon.kr/#app' },
    mainEntity: { '@id': 'https://jiphyeonjeon.kr/#app' },
    publisher: { '@id': 'https://jiphyeonjeon.kr/#organization' },
  },
  {
    '@type': 'BreadcrumbList',
    '@id': `${koreanCanonical}#breadcrumb`,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '집현전', item: 'https://jiphyeonjeon.kr/' },
      { '@type': 'ListItem', position: 2, name: '소개', item: koreanCanonical },
    ],
  },
  faqPage('ko', koreanCanonical),
);
koreanDocument = koreanDocument.replace(
  homeGraphPattern,
  `<script type="application/ld+json" id="seo-json-ld">\n${JSON.stringify(koreanGraph, null, 2)}\n    </script>`,
);
koreanDocument = koreanDocument.replace(rootPattern, `<div id="root">${koreanStaticContent}    </div>\n    `);
koreanDocument = koreanDocument.replace(
  '</head>',
  `    <link rel="alternate" hreflang="en" href="${canonical}" />\n`
  + `    <link rel="alternate" hreflang="ko" href="${koreanCanonical}" />\n`
  + `    <link rel="alternate" hreflang="x-default" href="${canonical}" />\n  </head>`,
);

await mkdir(dirname(koreanDestinationPath), { recursive: true });
await writeFile(koreanDestinationPath, koreanDocument, 'utf8');
console.log(`Created static SPA entry: ${koreanDestinationPath}`);

// Existing nginx installations also serve directory indexes. Preserve query
// parameters on a direct visit before any server config rollout.
for (const [route, title] of [['curriculum', '커리큘럼'], ['trends', '연구 동향'], ['mypage/memory', '내 기억']]) {
  const destination = resolve(webUiDirectory, `dist/${route}/index.html`);
  const page = shell
    .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/, '<meta name="robots" content="noindex, follow" />')
    .replace(/<link\s+rel="canonical"[^>]*>/, '')
    .replace(/<title>[^<]*<\/title>/, `<title>${title} | 집현전</title>`)
    .replace(homeGraphPattern, '')
    .replace(rootPattern, '<div id="root"></div>');
  if (!page.includes('content="noindex, follow"') || page.includes('rel="canonical"')) {
    throw new Error(`${route} shell must be noindex and noncanonical`);
  }
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, page, 'utf8');
}
