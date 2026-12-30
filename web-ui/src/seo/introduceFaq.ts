/**
 * The introduce page's FAQ, in one place: the page renders it, the runtime
 * FAQPage JSON-LD repeats it, and `scripts/create-static-routes.mjs` keeps a
 * byte-identical static copy (structuredData.test checks the static copy).
 */

/**
 * The sample the introduce hero excerpt is cut from (data/samples/conversations/graphrag-vs-rag.json).
 * Linked in-app only: a direct load of /samples needs the production nginx route.
 */
export const INTRODUCE_SAMPLE_PATH = '/samples/graphrag-vs-rag';

export interface IntroduceFaqItem {
  question: string;
  answer: string;
}

export const INTRODUCE_FAQ: Record<'en' | 'ko', IntroduceFaqItem[]> = {
  en: [
    {
      question: 'What kind of AI paper search tool is Jiphyeonjeon?',
      answer: 'Ask a research question to find relevant papers. Follow numbered citations to check sources. The research panel separates cited papers from the full list and shows a graph when relationships are available.',
    },
    {
      question: 'What can I use without signing in?',
      answer: 'Sample answers and public paper reviews are open without an account. Sign in, free of charge, to ask your own questions and keep your conversations.',
    },
    {
      question: 'How are claims in an AI paper review verified?',
      answer: 'In a full review. Each key claim is checked against the paper and marked as verified, partially verified, unverified, or contradicted. A fast review summarizes the paper without checking claims.',
    },
    {
      question: 'Which sources does it search?',
      answer: 'Sources include arXiv, Google Scholar, OpenAlex, DBLP and Connected Papers. Korean research can also be found through KCI and the Korean-language filter in OpenAlex. Coverage depends on the question and source availability.',
    },
    {
      question: 'Who is Jiphyeonjeon for?',
      answer: 'Researchers and graduate students entering a new field, research engineers comparing methods, and readers who need to test a paper’s claims against its evidence.',
    },
  ],
  ko: [
    {
      question: '집현전은 어떤 AI 논문 검색 도구인가요?',
      answer: '연구 질문에 맞는 논문을 찾고 인용 번호로 근거를 확인할 수 있는 AI 연구 도우미입니다. 연구 자료에서 답변 근거와 전체 목록을 나눠 보고, 논문 간 연결이 있으면 관계 그래프도 살펴볼 수 있습니다.',
    },
    {
      question: '로그인 없이 무엇을 사용할 수 있나요?',
      answer: '샘플 답변과 공개 논문 리뷰는 로그인 없이 볼 수 있습니다. 직접 질문하고 대화를 저장하려면 로그인하세요. 로그인 후 무료로 이용합니다.',
    },
    {
      question: 'AI 논문 리뷰의 주장은 어떻게 검증하나요?',
      answer: '정밀 리뷰에서 검증합니다. 주요 주장을 원문과 대조하고 근거와 함께 확인·부분·미확인·반박 상태를 표시합니다. 빠른 리뷰는 핵심 내용을 요약하며 주장 검증 단계는 없습니다.',
    },
    {
      question: '어떤 출처에서 논문을 찾나요?',
      answer: 'arXiv, Google Scholar, OpenAlex, DBLP, Connected Papers 등을 검색합니다. 국내 연구는 KCI와 OpenAlex의 한국어 논문 필터도 활용합니다. 검색 범위는 질문과 출처의 응답에 따라 달라집니다.',
    },
    {
      question: '누구에게 적합한 연구 도구인가요?',
      answer: '새 주제의 핵심 논문을 찾는 연구자와 대학원생, 여러 방법론을 비교하는 리서치 엔지니어, 논문의 주장을 실제 근거와 대조해야 하는 독자에게 맞습니다.',
    },
  ],
};
