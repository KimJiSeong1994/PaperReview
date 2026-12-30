import type { Paper } from '../../types';
import { shortLabel } from '../graph/graphPresentation';

interface ReadingPrompt {
  question: string;
  hint: string;
}

const KOREAN = /[가-힣]/;
const SENTENCE_END = /(?<=[.!?。！？])\s+/;
const LABEL_CONNECTORS = ['for', 'of', 'the', 'and', 'with', 'using', 'toward', 'towards'];

const normalized = (value: unknown): string => String(value ?? '').toLowerCase();

function clipWords(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max + 1);
  const boundary = Math.max(head.lastIndexOf(' '), head.lastIndexOf('，'), head.lastIndexOf(','));
  return `${head.slice(0, boundary >= max * 0.6 ? boundary : max).trimEnd()}…`;
}

function firstSentence(text: string): string {
  return text.replace(/\s+/g, ' ').trim().split(SENTENCE_END)[0] ?? '';
}

function methodPrefix(title: string): string | null {
  const colon = title.indexOf(':');
  if (colon <= 0) return null;
  const prefix = title.slice(0, colon).trim();
  const words = prefix.split(/\s+/).filter(Boolean);
  if (!prefix || words.length > 4 || prefix.length > 34) return null;
  // A colon prefix is commonly the paper's named method. Descriptive prefixes
  // such as "A systematic evaluation" are better represented by their topic.
  if (/^(a|an|the|toward|towards|comparing|comparative|evaluation|development)\b/i.test(prefix)) return null;
  return prefix;
}

/** Prefer the subject of the title over incidental words in a background paragraph. */
export function paperLabel(paper: Paper, commonTerms: string[] = []): string {
  const title = paper.title?.replace(/\s+/g, ' ').trim() || '';
  if (!title) return '제목 없음';
  const text = normalized(title);
  if (/agentic search/.test(text)) return '에이전트 검색';
  if (/textbook/.test(text) && /question answering/.test(text)) return '교재 질의응답';
  if (/clinical cases/.test(text)) return '임상 사례';
  if (/manufactur/.test(text) && /document|manual/.test(text)) return '제조 문서';
  if (/knowledge filtering/.test(text)) return '지식 필터링';
  if (/performance/.test(text) && /evaluat|benchmark/.test(text + ' ' + normalized(paper.abstract))) return '성능 검증';
  if (/\brag\s*(?:vs\.?|versus|and)\s*graphrag|graphrag\s*(?:vs\.?|versus|and)\s*rag\b/.test(text)) return 'RAG 비교';
  if (/graphrag/.test(text) && /survey|overview/.test(normalized(paper.abstract))) return 'GraphRAG 개론';
  if (/human-inspired.*memory/.test(text)) return '인간의 기억 구조';
  if (/cognitive.*memory architecture/.test(text)) return '인지 기억 구조';
  if (/memory access/.test(text)) return '기억 접근';
  if (/knowledge graph/.test(text) && /graph rag/.test(text)) return '지식 그래프 검색';
  if (/shared.*memory/.test(text)) return '공유 기억';
  if (/memory construction and retrieval/.test(text)) return '기억 저장과 검색';
  return methodPrefix(title) ?? shortLabel(title, [...commonTerms, ...LABEL_CONNECTORS], 3).replace(/…$/, '');
}

const goals = [
  { ask: /비용|효율|속도|지연|cost|efficien|latency|token/, evidence: /efficien|cost|token|latency|비용|효율|지연/,
    question: '어디에서 비용이 들까?', hint: '같은 조건에서 처리 시간과 자원 사용량을 비교할 수 있는지 확인합니다.' },
  { evaluation: true, ask: /검증|평가|성능|benchmark|evaluat|performance/, evidence: /evaluat|benchmark|metric|평가|성능/,
    question: '어떤 기준으로 평가했을까?', hint: '평가 지표와 데이터가 내 질문의 조건에 맞는지 확인합니다.' },
  { ask: /한계|실패|오류|limitation|failure/, evidence: /limitation|failure|error|실패|한계/,
    question: '어떤 경우에 실패할까?', hint: '저자가 밝힌 한계와 실제로 관찰한 실패 사례를 구분해 읽습니다.' },
];

function matchingGoal(paper: Paper, question: string) {
  const ask = normalized(question);
  const text = normalized([paper.title, paper.abstract, paper.summary].join(' '));
  return goals.find(goal => goal.ask.test(ask) && goal.evidence.test(text));
}

// Use the conversation only to choose between existing direct links. It must
// never change the graph's similarity scores or create a new connection.
export function matchesQuestion(paper: Paper, sharedTerms: string[], question: string): boolean {
  return Boolean(matchingGoal(paper, question)) || sharedTerms.some(term =>
    term.length > 2 && normalized(question).includes(normalized(term)));
}

const queryGraph = (text: string) => /query-aware|query-driven/.test(text) && /evidence (?:graph|path)/.test(text);

export function readingPrompt(paper: Paper, question: string): ReadingPrompt {
  const title = normalized(paper.title);
  const text = title + ' ' + normalized(paper.abstract);
  const goal = matchingGoal(paper, question);
  if (goal && !goal.evaluation) return goal;
  if (/performance/.test(title) && /evaluation|benchmark/.test(text)) {
    return {
      question: '성능 향상을 어떻게 검증할까?',
      hint: /bias/.test(text) && /question/.test(text)
        ? '질문 구성과 평가 편향이 성능 비교에 미치는 영향을 살펴봅니다.'
        : '평가 기준과 실험 조건이 성능 결론을 어떻게 바꾸는지 살펴봅니다.',
    };
  }
  if (/knowledge filtering/.test(title) && /noisy|noise|irrelevant|distractor/.test(text)) {
    return {
      question: '검색 잡음을 어떻게 줄일까?',
      hint: /intrinsic reasoning/.test(text)
        ? '불필요한 지식을 걸러내고, 검색 근거와 모델의 자체 추론을 결합하는 방법을 다룹니다.'
        : '관련성이 낮은 검색 근거를 어떤 기준으로 걸러내는지 살펴봅니다.',
    };
  }
  if (goal) return goal;
  if (queryGraph(title)) return {
    question: '질문에 맞는 근거를 어떻게 구성할까?',
    hint: '질문이 바뀔 때 어떤 근거를 고르고 어떻게 연결하는지 살펴봅니다.',
  };
  if (/agentic search/.test(title)) return {
    question: '여러 번 검색하면 무엇이 달라질까?',
    hint: '에이전트가 다음 검색을 결정할 때 그래프가 어떤 역할을 하는지 살펴봅니다.',
  };
  if (/graphrag/.test(title) && /survey|overview/.test(text)) return {
    question: '그래프는 검색의 어느 단계에 쓰일까?',
    hint: '논문에서 분류한 접근법에 따라 검색 과정이 어떻게 달라지는지 살펴봅니다.',
  };
  if (/human-inspired.*memory/.test(title)) return {
    question: '사람의 기억 방식을 어떻게 본떴을까?',
    hint: '대화 내용을 저장하고 다시 불러오는 과정을 사람의 기억과 비교해 봅니다.',
  };
  if (/memory/.test(title) && /agent|conversation|dialog/.test(title)) return {
    question: '지난 대화에서 무엇을 기억할까?',
    hint: '어떤 정보를 저장하고 다음 대화에서 언제 다시 사용하는지 확인합니다.',
  };
  if (/\brag\b/.test(title) && /graphrag/.test(title)) return {
    question: '두 검색 방식은 어디에서 차이가 날까?',
    hint: 'RAG와 GraphRAG를 비교한 작업과 실험 조건을 구분해 읽습니다.',
  };
  if (/multi-hop|다중 홉/.test(title)) return {
    question: '여러 단서를 어떻게 연결할까?',
    hint: '앞 단계에서 찾은 근거가 다음 단계의 검색에 어떻게 쓰이는지 살펴봅니다.',
  };
  return {
    question: '이 논문은 무엇을 해결할까?',
    hint: '제목과 초록에서 문제 설정, 제안 방법, 평가 범위를 확인합니다.',
  };
}

/** Prefer existing Korean text. Use a reading suggestion for unfamiliar topics. */
export function readingSummary(paper: Paper): string {
  for (const value of [paper.summary, paper.abstract]) {
    if (typeof value === 'string' && KOREAN.test(firstSentence(value))) return clipWords(firstSentence(value), 92);
  }
  const title = normalized(paper.title);
  if (queryGraph(title) || (/evidence graph/.test(title) && queryGraph(normalized(paper.abstract)))) {
    return '질문에 맞춰 필요한 근거를 골라 그래프로 연결하는 방법을 살펴봅니다.';
  }
  if (/knowledge graph/.test(title) && /retrieval/.test(title)) {
    return '검색 과정에서 지식 그래프가 어떤 정보를 보태는지 살펴봅니다.';
  }
  return readingPrompt(paper, '').hint;
}
