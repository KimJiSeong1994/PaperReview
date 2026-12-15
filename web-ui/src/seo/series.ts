// Ordered blog series (pillar pages). Shared contract with the Python SSR
// builder — keep ids, titles, descriptions, and slug order in byte-sync with
// routers/seo.py::BLOG_SERIES.

/** Optional hero image shown at the top of the series pillar page. */
export interface BlogSeriesHero {
  src: string;
  alt: string;
}

export interface BlogSeries {
  title: string;
  description: string;
  slugs: string[];
  hero?: BlogSeriesHero;
}

export const BLOG_SERIES: Record<string, BlogSeries> = {
  'jiphyeonjeon-build': {
    title: '집현전 개발 시리즈',
    description:
      '집현전을 만들며 남긴 개발 기록을 시간순으로 읽습니다. '
      + '검색 에이전트에서 출발해 논문 관계 그래프, 자동 하이라이트, 읽기 커리큘럼으로 '
      + '이어집니다. 이어 MCP 도구 확장, 연구자 페르소나 기반 추천, 검색 프롬프트 선택을 '
      + '다루며 논문을 찾는 기능이 읽기와 개인화로 넓어지는 흐름을 살펴봅니다.',
    slugs: [
      'search-agent-beyond-single-query-65bcbe5c30fd',
      'paper-network-graph-hidden-connections-f954b2866fb4',
      'auto-highlight-ai-scholarly-annotation-f6a5ccb4ce6b',
      'curriculum-generator-jiphyeonjeon-9fdf6c688749',
      'jiphyeonjeon-agent-mcp-tool-surface-a7c9e3d4b821',
      'daily-recommendations-research-persona-dailyrec2026',
      'skillopt-search-policy-training-90c0bb4ee568',
    ],
  },
  gnn: {
    title: 'GNN 논문 리뷰 시리즈',
    description:
      '그래프 표현 학습과 그래프 신경망(GNN)의 핵심 논문을 읽는 시리즈입니다. '
      + '노드를 벡터로 표현하는 기초에서 이웃 정보 집계와 새 노드로의 일반화, '
      + '이종 그래프와 예측 설명, 정규화와 공정한 기준선 비교로 이어집니다. '
      + '성능 순위가 아니라 개념을 연결하는 읽기 순서입니다.',
    slugs: [
      'deepwalk-online-learning-social-representations-review-2026',
      'structural-deep-network-embedding-sdne-review-2026',
      'semi-supervised-classification-graph-convolutional-networks-review-2026',
      'graphsage-inductive-representation-learning-large-graphs-review-2026',
      'graph-attention-networks-gat-review-2026',
      'how-powerful-are-graph-neural-networks-gin-review-2026',
      'heterogeneous-graph-neural-network-hetgnn-review-2026',
      'heterogeneous-graph-attention-network-han-review-2026',
      'gnnexplainer-gnn-subgraph-feature-mask-review-2026',
      'explaining-temporal-graph-neural-networks-feature-induced-information-flow-review-2026',
      'graphnorm',
      'classic-gnns-strong-baselines-graph-level-tasks-gnnplus-review-2026',
    ],
  },
  dwe: {
    title: 'DWE 논문 리뷰 시리즈',
    description:
      '단어 의미의 시간적 변화를 추적하는 동적 단어 임베딩의 핵심 논문을 읽습니다. '
      + '변화의 통계적 탐지에서 출발해 시간 구간 사이의 임베딩 정렬과 동적 모델을 살펴보고, '
      + '문맥화 표현과 용법 분석, 체계 비교로 이어집니다. 각 단계에서 무엇을 의미 변화로 '
      + '측정하고 서로 다른 시점의 표현을 어떻게 비교하는지에 초점을 맞춥니다.',
    slugs: [
      'statistically-significant-detection-linguistic-change-review-2026',
      'diachronic-word-embeddings-statistical-laws-semantic-change-review-2026',
      'dynamic-word-embeddings-dsg-review-2026',
      'dynamic-word-embeddings-evolving-semantic-discovery-review-2026',
      'dynamic-bernoulli-embeddings-language-evolution-review-2026',
      'training-temporal-word-embeddings-compass-twec-review-2026',
      'survey-computational-approaches-lexical-semantic-change-review-2026',
      'how-contextual-are-contextualized-word-representations-review-2026',
      'analysing-lexical-semantic-change-contextualised-word-representations-review-2026',
      'dynamic-contextualized-word-embeddings-dcwe-review-2026',
      'contextualised-semantic-shift-detection-survey-review-2026',
      'a-systematic-comparison-contextualized-word-embeddings-lexical-semantic-change',
    ],
  },
  graphrag: {
    title: 'GraphRAG 논문 리뷰 시리즈',
    description:
      'LLM 검색증강생성에 그래프를 결합하는 GraphRAG 계열의 방법론을 '
      + '기초 연구부터 최초 공개 순서로 읽고, 마지막에 종합 평가를 살펴봅니다. '
      + '문서 그래프 탐색과 전역 요약에서 '
      + '연상 기억, 이중 검색, 인과·계층 검색과 다단계 파이프라인으로 이어집니다. '
      + '문서 간 관계를 어떻게 색인하고 무엇을 검색하며, 답변의 근거를 어디까지 '
      + '확인할 수 있는지 비교합니다.',
    slugs: [
      'knowledge-graph-prompting-multi-document-qa',
      'ms-graphrag-global-query-focused-summarization',
      'hipporag-neurobiologically-inspired-long-term-memory',
      'lightrag-dual-level-graph-rag',
      'hipporag2-from-rag-to-memory',
      'causalrag-causal-graph-retrieval',
      'leanrag-semantic-aggregation-hierarchical-retrieval',
      'linearrag-linear-graph-retrieval-augmented-generation',
      'deep-graphrag',
      'causalrag2-hugrag-hierarchical-causal-gating',
      'ragu',
      'rag-vs-graphrag-systematic-evaluation',
    ],
  },
  'graph-causality': {
    title: 'Graph causality 논문 리뷰 시리즈',
    description:
      '그래프와 동역학 시계열에서 인과 구조를 복원하려는 핵심 논문을 '
      + '공개·기초 흐름 순서로 읽습니다. PCM의 간접 인과 구분에서 CIC의 잠재 교란자 '
      + '분해, IC2의 개입 동역학 인과 추정으로 이어집니다. 직접 인과, 간접 인과, '
      + '잠재 교란자를 각 방법이 어떻게 구분하려는지 살펴봅니다.',
    slugs: [
      'pcm-partial-cross-mapping-eliminates-indirect-causal-influences',
      'cic-dynamical-causality-under-invisible-confounders',
      'ic2-interventional-dynamical-causality-under-latent-confounders',
    ],
  },
  'agent-skills': {
    title: '가중치를 바꾸지 않는 에이전트 개선',
    description:
      '모델 가중치 대신 경험·스킬·도구를 개선해 다음 작업에 재사용하는 방법을 읽습니다. '
      + '교사의 실행 경험을 외부 자산으로 표현하는 데서 출발해 스킬 문서 수정, '
      + '실패 근거의 축적, 절차 그래프, 스킬 선택과 재사용 평가로 이어집니다. '
      + '서로 다른 자산과 평가 조건을 구분하며 모델 가중치 학습과 혼동하지 않습니다.',
    slugs: [
      'agent-memory-distillation',
      'skillopt-executive-strategy-self-evolving-agent-skills-deep-review-2026',
      'wikiskill-compiling-agent-experience-persistent-knowledge-skill-evolution',
      'procedural-graphs',
      'skill-plus-plus',
      'agent-plasticity',
    ],
  },
  'agent-harness': {
    title: '에이전트 실행 하네스',
    description:
      '에이전트의 실행 구조와 검증 절차를 설계하고 개선하는 방법을 읽습니다. '
      + '추론의 전체 지도에서 실행 의존성, 행동 직전 선택, 완료 산출물 검증을 거쳐 '
      + '실행 구성 개선과 기능·보안의 다목적 평가로 이어집니다. '
      + '설계 제안과 실험 결과, 검증 시점과 비용의 차이를 구분합니다.',
    slugs: [
      'agentic-reasoning-survey',
      'from-agent-loops-to-structured-graphs-scheduler-theoretic-framework',
      'mid-harness',
      'veriharness',
      'harness-squared',
      'harmony-harness',
    ],
  },
  'agent-memory': {
    title: '에이전트 기억과 문맥 설계',
    description:
      '과거 기록에서 근거를 찾고, 다음 실행에 필요한 문맥을 유지·편집하는 방법을 읽습니다. '
      + '원문 보존과 검색에서 능동적인 기억 재구성, 실행 상태 압축, 직접 문맥 편집으로 '
      + '이어집니다. 외부 기록과 활성 문맥, 선택적 읽기와 압축을 구분하며 '
      + '서로 다른 평가 조건을 하나의 성능 순위로 합치지 않습니다.',
    slugs: [
      'raw-rag',
      'memory-is-reconstructed-not-retrieved-graph-memory-llm-agents',
      'you-dont-need-long-context',
      'context-language-models',
    ],
  },
  'efficient-attention': {
    title: '효율적 어텐션: 공유·압축·상태 표현',
    description:
      '어텐션의 K/V 공유, 잠재 압축, 하이브리드 상태 표현을 비교합니다. '
      + 'GQA의 head 공유에서 DeepSeek-V2의 MLA, Kimi Linear의 상태 기반 계산과 '
      + '전체 어텐션 결합으로 이어집니다. 캐시 저장량과 활성 연산량, 처리량과 지연을 '
      + '구분하며 서로 다른 장비·문맥·배치 조건의 수치를 속도 순위로 비교하지 않습니다.',
    slugs: [
      'gqa',
      'deepseek-v2',
      'kimi-linear',
    ],
  },
  'upstage-solar': {
    title: 'Upstage Solar 논문 리뷰 시리즈',
    description:
      'Upstage가 Solar 이름으로 공개한 논문을 공개 순서로 읽습니다. '
      + 'SOLAR 10.7B의 깊이 확장(DUS)과 그 모델 위에서 실험한 sDPO에서 출발해, '
      + '한국어 중심 MoE인 Solar Open, 하이브리드 선형 어텐션으로 바꾼 Solar Open 2, '
      + '감쇠 게이트를 채널 묶음으로 바꾼 Solar Delta Attention으로 이어집니다. '
      + '저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 모델 사이의 계통은 주장하지 않습니다.',
    slugs: [
      'solar-10-7b',
      'sdpo',
      'solar-open',
      'solar-open-2',
      'solar-delta-attention',
    ],
    hero: {
      src: '/series/upstage-solar.webp',
      alt: 'Solar 모델 로고',
    },
  },
  minimax: {
    title: 'MiniMax 논문 리뷰 시리즈',
    description:
      'MiniMax가 공개한 기술 보고서를 공개 순서로 읽습니다. '
      + 'lightning attention 7층마다 소프트맥스 1층을 둔 MiniMax-01과 그 위에서 CISPO로 강화학습을 한 M1에서 출발해, '
      + '모든 층에 전체 어텐션을 쓴 M2 시리즈, GQA 위에서 블록을 골라 보는 MiniMax Sparse Attention과 그 후속 MSA2, '
      + 'MSA2를 모든 어텐션 층에 쓴 M4를 거쳐 MiniMax-Code와 Tree-MSA 보고서로 이어집니다. '
      + '저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 설계 전환의 동기는 주장하지 않습니다.',
    slugs: [
      'minimax-01',
      'minimax-m1',
      'minimax-m2',
      'minimax-sparse-attention',
      'minimax-sparse-attention-2',
      'minimax-m4',
      'minimax-code',
      'tree-msa',
    ],
    hero: {
      src: '/series/minimax.webp',
      alt: 'MiniMax 로고',
    },
  },
  qwen: {
    title: 'Qwen 논문 리뷰 시리즈',
    description:
      'Qwen 팀이 공개한 언어 모델 보고서를 공개 순서로 읽습니다. '
      + '첫 Qwen에서 출발해 Qwen2·Qwen2.5, 1M 토큰 문맥으로 늘린 Qwen2.5-1M, 사고·비사고 모드를 한 모델에 합친 Qwen3, '
      + 'SDPA 출력에 게이트를 단 Gated Attention을 거쳐 Qwen3.8-Next 구조 보고서로 이어집니다. '
      + 'Qwen 계열과 별도로 Alibaba의 Tongyi DeepResearch 연구 보고서와 '
      + 'Tongyi가 공동으로 수행한 모바일 에이전트 메모리 연구인 Recall or Recheck도 살펴봅니다. '
      + '저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 모델 사이의 계통은 주장하지 않습니다.',
    slugs: [
      'qwen',
      'qwen2',
      'qwen2-5',
      'qwen2-5-1m',
      'qwen3',
      'gated-attention',
      'qwen3-8-next',
      'tongyi-deepresearch',
      'recall-or-recheck',
    ],
    hero: {
      src: '/series/qwen.webp',
      alt: 'Qwen 로고',
    },
  },
  deepseek: {
    title: 'DeepSeek 논문 리뷰 시리즈',
    description:
      'DeepSeek이 공개한 언어 모델 논문을 공개 순서로 읽습니다. '
      + '스케일링 법칙을 다시 잰 DeepSeek LLM과 전문가를 잘게 나눈 DeepSeekMoE, GRPO를 처음 제안한 DeepSeekMath에서 출발해 '
      + 'FP8 학습과 MTP의 DeepSeek-V3, 강화학습만으로 추론을 끌어낸 DeepSeek-R1을 지나 '
      + 'NSA·DSA 희소 어텐션, mHC 잔차 연결, Engram 조건부 메모리를 거쳐 100만 토큰 문맥의 DeepSeek-V4와 V4.1-Flash로 이어집니다. '
      + '마지막으로 수학 추론을 다룬 DeepSeekMath-V2를 살펴봅니다. '
      + '저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 모델 사이의 계통은 주장하지 않습니다. '
      + 'MLA를 다룬 DeepSeek-V2 리뷰는 효율적 어텐션 시리즈에 있습니다.',
    slugs: [
      'deepseek-llm',
      'deepseekmoe',
      'deepseekmath',
      'deepseek-v3',
      'deepseek-r1',
      'native-sparse-attention',
      'deepseek-v3-2',
      'mhc',
      'engram',
      'deepseek-v4',
      'deepseek-v4-1-flash',
      'deepseekmath-v2',
    ],
    hero: {
      src: '/series/deepseek.webp',
      alt: 'DeepSeek 로고',
    },
  },
  'google-research': {
    title: 'LLM 에이전트와 RAG 논문 리뷰 시리즈',
    description:
      'LLM 에이전트와 검색 증강 생성(RAG)의 설계와 평가를 다룬 연구를 읽습니다. '
      + 'Google 연구진의 근거 선택, 지리공간 도구 활용, 웹 검색 평가와 FACTS Grounding을 차례로 살펴보고, '
      + '에이전트의 자기 개선을 위한 메모리 연구로 이어집니다.',
    slugs: [
      'recast',
      'earth-ai-gra',
      'deepsearchqa',
      'facts-grounding',
      'self-improvement-memory',
    ],
    hero: {
      src: '/series/google-research.webp',
      alt: 'Google 로고',
    },
  },
  'sakana-ai': {
    title: 'Sakana AI GNN·LLM·에이전트 논문 리뷰 시리즈',
    description:
      '그래프 신경망(GNN)과 대규모 언어 모델(LLM), 에이전트를 포함한 Sakana AI의 연구를 살펴봅니다. '
      + '진화적 모델 병합부터 Transformer Squared와 HiLB-Nets까지, 모델 조합과 구조를 바꾸는 접근을 순서대로 비교합니다. '
      + '이어 Evolutionary Context Search, Agentic Scientist, AutoSim, Darwin Gödel Machine, CoffeeBench를 차례로 읽으며 '
      + '에이전트의 문맥 탐색, 자동화된 과학 연구, 시뮬레이션과 자기 개선, 연구 평가를 다룹니다.',
    slugs: [
      'evolutionary-model-merge',
      'transformer-squared',
      'hilbnets',
      'evolutionary-context-search',
      'agentic-scientist',
      'autosim',
      'darwin-godel-machine',
      'coffeebench',
    ],
    hero: {
      src: '/series/sakana-ai.webp',
      alt: 'Sakana AI 로고',
    },
  },
  'moonshot-ai': {
    title: 'Moonshot AI LLM 에이전트·어텐션 논문 리뷰 시리즈',
    description:
      'Moonshot AI의 대규모 언어 모델과 어텐션 연구를 살펴봅니다. '
      + 'Kimi K2는 도구 사용을 바탕으로 에이전트 능력을 확장하고, Kimi K2.5는 여러 에이전트가 작업을 병렬로 나누어 수행하는 방식을 다룹니다. '
      + 'Attention Residuals는 토큰 위치 사이에서 가중치를 계산하는 일반 어텐션과 달리, 층의 깊이 방향으로 이전 표현을 선택해 더하는 잔차 연결을 제안합니다. '
      + '도구를 쓰는 에이전트, 병렬 협업, 토큰 축과 깊이 축의 정보 전달을 구분하고 '
      + 'Kimi-Dev의 코드 연구와 Kimi K3 기술 보고서도 살펴봅니다.',
    slugs: [
      'kimi-k2',
      'kimi-k2-5',
      'attention-residuals',
      'kimi-dev',
      'kimi-k3',
    ],
    hero: {
      src: '/series/moonshot-ai.webp',
      alt: 'Moonshot AI 로고',
    },
  },
  'deepmind-gnn': {
    title: 'Google DeepMind GNN 논문 리뷰 시리즈',
    description:
      'Google DeepMind의 그래프 신경망(GNN) 연구를 물리 시뮬레이션, 전 지구 기상 예보, 결정 소재 탐색에 걸쳐 살펴봅니다. '
      + 'MeshGraphNets는 메시의 에지를 따라 이웃 노드의 정보를 모아 물리 상태를 한 단계씩 예측합니다. '
      + 'GraphCast는 여러 해상도의 메시에서 메시지를 전달해 하나의 결정론적 예보 경로를 만들고, '
      + 'GenCast는 확산 모델로 가능한 미래 경로를 여러 개 생성해 확률적 앙상블 예보를 만듭니다. '
      + 'GNoME는 결정 구조를 그래프로 표현해 안정할 가능성이 높은 후보를 선별합니다. '
      + '시뮬레이션 궤적의 오차, HRES와 비교한 결정론적 예보 정확도, '
      + 'ECMWF ENS와 비교한 확률적 예보 성능, '
      + '밀도 범함수 이론(DFT) 계산으로 평가한 결정의 열역학적 안정성을 구분해 읽습니다.',
    slugs: [
      'meshgraphnets',
      'graphcast',
      'gencast',
      'gnome',
    ],
    hero: {
      src: '/series/google-research.webp',
      alt: 'Google 로고',
    },
  },
  'gnn-llm': {
    title: 'GNN과 언어 모델 논문 리뷰 시리즈',
    description:
      '그래프 신경망(GNN)과 언어 모델을 결합할 때 노드 분류에서 그래프 질의응답까지 예측 대상이 어떻게 달라지는지 살펴봅니다. '
      + 'GLEM은 노드 텍스트를 벡터로 바꾸는 인코더 언어 모델(LM)과 GNN을 번갈아 학습해 노드의 범주를 예측합니다. '
      + 'TAPE는 생성형 대규모 언어 모델(LLM)이 만든 설명을 인코더 LM으로 벡터화해 GNN의 입력을 보강하지만, '
      + '최종 목표는 여전히 노드 분류입니다. '
      + 'GraphGPT와 LLaGA는 그래프 정보를 입력받은 생성형 LLM으로 노드 분류와 링크 예측의 결과를 텍스트로 출력하며, '
      + 'LLaGA는 노드 설명도 생성합니다. '
      + 'G-Retriever는 질문에 맞는 부분 그래프를 검색하고, 그 내용을 바탕으로 자연어 답변을 생성합니다.',
    slugs: [
      'glem',
      'tape-gnn',
      'graphgpt',
      'llaga',
      'g-retriever',
      'gfm-rag',
      'qa-gnn',
      'greaselm',
    ],
  },
};

/** Return the series id containing a slug, else null. */
export function seriesOf(slug: string): string | null {
  for (const [id, series] of Object.entries(BLOG_SERIES)) {
    if (series.slugs.includes(slug)) return id;
  }
  return null;
}
