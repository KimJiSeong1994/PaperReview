"""
Server-side SEO/GEO rendering endpoints (no API prefix).

These routes are proxied directly by Nginx so non-JS crawlers and AI engines
(ChatGPT / Perplexity / Claude) receive fully-rendered HTML, a sitemap, and an
RSS feed for the blog. Real users still boot the React SPA on top of the
server-rendered markup via the hashed asset tags extracted from the build.

Endpoints:
  GET /blog            — blog index (HTML, JSON-LD Blog graph)
  GET /blog/{slug}     — single post (HTML, JSON-LD BlogPosting graph)
  GET /sitemap.xml     — XML sitemap of public URLs
  GET /feed.xml        — RSS 2.0 feed of published posts
  GET /llms-full.txt   — full-text published blog corpus for AI/search retrieval
"""

import html
import importlib.util
import json
import logging
import re
from datetime import datetime
from email.utils import format_datetime
from pathlib import Path
from typing import Annotated
from urllib.parse import quote, urlencode

from fastapi import APIRouter, Header
from fastapi.responses import HTMLResponse, Response
from markdown_it import MarkdownIt

from .blog import (
    PostDetail,
    _effective_thumbnail,
    _estimate_reading_time,
    _load_deleted,
    _load_posts,
    _merged_tag_counts,
    _posts_lock,
    _sort_posts_by_publication,
    valid_post_videos,
    figure_sizes,
)
from .geo_comparisons import load_geo_comparisons

logger = logging.getLogger(__name__)

router = APIRouter(tags=["seo"])

# Hangul detection: syllables (U+AC00–U+D7A3), Jamo (U+1100–U+11FF),
# compatibility Jamo (U+3130–U+318F). Must match the frontend TS rule.
_HANGUL = re.compile(r"[가-힣ᄀ-ᇿ㄰-㆏]")


def _detect_lang(text: str) -> str:
    """Return ``"ko"`` if the text contains any Hangul char, else ``"en"``."""
    return "ko" if _HANGUL.search(text or "") else "en"


def _locale(lang: str) -> str:
    """Map a language code to its Open Graph locale string."""
    return "ko_KR" if lang == "ko" else "en_US"


def _absolute_url(url: str | None) -> str:
    """Return an absolute public URL for crawler-facing metadata.

    Stored blog media often uses root-relative paths such as
    ``/api/blog/figures/foo.png``. Browsers resolve those fine, but Google
    structured-data and social-card validators are stricter and more reliable
    when ``image``/``og:image`` values are absolute crawlable URLs.
    """
    value = (url or "").strip()
    if not value:
        return ""
    if value.startswith(("https://", "http://")):
        return value
    if value.startswith("//"):
        return f"https:{value}"
    if value.startswith("/"):
        return f"{SITE_URL}{value}"
    return f"{SITE_URL}/{value}"


# ── Constants ─────────────────────────────────────────────────────────

SITE_URL = "https://jiphyeonjeon.kr"
OG_DEFAULT_IMAGE = f"{SITE_URL}/og-default.jpg"
# Mirrored in web-ui/src/seo/structuredData.ts; tests/test_seo.py compares them.
BLOG_TITLE = "AI 논문 리뷰 블로그 | 집현전"
BLOG_DESCRIPTION = (
    "GraphRAG, GNN, LLM 에이전트 등 AI 논문을 쉬운 읽기와 상세 읽기로 풀어 쓴 "
    "한국어 논문 리뷰와 집현전 개발 기록입니다."
)
TAGS_TITLE = "태그별 논문 리뷰 | 집현전"
TAGS_DESCRIPTION = "집현전 블로그의 모든 태그를 한곳에서 모아봅니다. 관심 있는 주제를 골라 관련 글을 찾아보세요."
LLMS_DESCRIPTION = (
    "AI-powered academic paper search and multi-agent deep-review tool for "
    "researchers (Korean/English). Search arXiv, Google Scholar, OpenAlex and "
    "more; run deep multi-agent paper reviews; build study curricula; explore "
    "citation graphs."
)
DIST_INDEX = Path("web-ui/dist/index.html")

ORG_ID = "https://jiphyeonjeon.kr/#organization"

# Maintainer profile links shown site-wide for service credibility. Keep in
# sync with web-ui/src/components/SiteFooter.tsx and structuredData.ts.
GITHUB_PROFILE_URL = "https://github.com/KimJiSeong1994"
LINKEDIN_PROFILE_URL = "https://www.linkedin.com/in/jiseong-kim-868218193/"
# The channel-id URL is the one YouTube declares canonical; the @handle can be renamed.
YOUTUBE_CHANNEL_URL = "https://www.youtube.com/channel/UC_MT1i-VXfY9Mbocwd3qGSw"

# Pre-hydration footer appended inside #root on SSR pages so non-JS crawlers
# and users see the same links the React SiteFooter renders. Only Korean
# documents are built this way, hence the /ko/introduce/ href. Kept in sync
# with web-ui/src/components/SiteFooter.tsx by tests/test_site_footer_sync.py.
_SITE_FOOTER_HTML = (
    '<footer class="site-footer"><div class="site-footer-columns">'
    '<nav class="site-footer-column" aria-label="집현전">'
    '<p class="site-footer-heading">집현전</p><ul class="site-footer-list">'
    '<li><a href="/">논문 물어보기</a></li>'
    '<li><a href="/ko/introduce/">서비스 소개</a></li>'
    f'<li><a href="{YOUTUBE_CHANNEL_URL}" target="_blank" rel="me noopener noreferrer">YouTube</a></li>'
    '<li><a href="/privacy/">개인정보 처리방침</a></li>'
    "</ul></nav>"
    '<nav class="site-footer-column" aria-label="블로그">'
    '<p class="site-footer-heading">블로그</p><ul class="site-footer-list">'
    '<li><a href="/blog">전체 아티클</a></li>'
    '<li><a href="/blog#series-index">아티클 시리즈</a></li>'
    '<li><a href="/blog/tags">태그 전체 보기</a></li>'
    "</ul></nav>"
    '<nav class="site-footer-column" aria-label="만든 사람">'
    '<p class="site-footer-heading">만든 사람</p><ul class="site-footer-list">'
    f'<li><a href="{GITHUB_PROFILE_URL}" target="_blank" rel="me noopener noreferrer">GitHub</a></li>'
    f'<li><a href="{LINKEDIN_PROFILE_URL}" target="_blank" rel="me noopener noreferrer">LinkedIn</a></li>'
    "</ul></nav></div>"
    '<span class="site-footer-brand">© Jiphyeonjeon (집현전)</span>'
    "</footer>"
)

# Ordered blog series hubs (pillar pages). Keys are the /blog/series/{id}
# path segment; ``slugs`` is the recommended reading order. Keep in sync with
# web-ui/src/seo/series.ts (shared contract, like the JSON-LD builders).
BLOG_SERIES: dict[str, dict] = {
    "jiphyeonjeon-build": {
        "title": "집현전 개발 시리즈",
        "description": (
            "집현전을 만들며 남긴 개발 기록을 시간순으로 읽습니다. "
            "검색 에이전트에서 출발해 논문 관계 그래프, 자동 하이라이트, 읽기 커리큘럼으로 "
            "이어집니다. 이어 MCP 도구 확장, 연구자 페르소나 기반 추천, 검색 프롬프트 선택을 "
            "다루며 논문을 찾는 기능이 읽기와 개인화로 넓어지는 흐름을 살펴봅니다."
        ),
        "slugs": [
            "search-agent-beyond-single-query-65bcbe5c30fd",
            "paper-network-graph-hidden-connections-f954b2866fb4",
            "auto-highlight-ai-scholarly-annotation-f6a5ccb4ce6b",
            "curriculum-generator-jiphyeonjeon-9fdf6c688749",
            "jiphyeonjeon-agent-mcp-tool-surface-a7c9e3d4b821",
            "daily-recommendations-research-persona-dailyrec2026",
            "skillopt-search-policy-training-90c0bb4ee568",
        ],
    },
    "gnn": {
        "title": "GNN 논문 리뷰 시리즈",
        "description": (
            "그래프 표현 학습과 그래프 신경망(GNN)의 핵심 논문을 읽는 시리즈입니다. "
            "노드를 벡터로 표현하는 기초에서 이웃 정보 집계와 새 노드로의 일반화, "
            "이종 그래프와 예측 설명, 정규화와 공정한 기준선 비교로 이어집니다. "
            "성능 순위가 아니라 개념을 연결하는 읽기 순서입니다."
        ),
        "slugs": [
            "deepwalk-online-learning-social-representations-review-2026",
            "structural-deep-network-embedding-sdne-review-2026",
            "semi-supervised-classification-graph-convolutional-networks-review-2026",
            "graphsage-inductive-representation-learning-large-graphs-review-2026",
            "graph-attention-networks-gat-review-2026",
            "how-powerful-are-graph-neural-networks-gin-review-2026",
            "heterogeneous-graph-neural-network-hetgnn-review-2026",
            "heterogeneous-graph-attention-network-han-review-2026",
            "gnnexplainer-gnn-subgraph-feature-mask-review-2026",
            "explaining-temporal-graph-neural-networks-feature-induced-information-flow-review-2026",
            "graphnorm",
            "classic-gnns-strong-baselines-graph-level-tasks-gnnplus-review-2026",
        ],
    },
    "dwe": {
        "title": "DWE 논문 리뷰 시리즈",
        "description": (
            "단어 의미의 시간적 변화를 추적하는 동적 단어 임베딩의 핵심 논문을 읽습니다. "
            "변화의 통계적 탐지에서 출발해 시간 구간 사이의 임베딩 정렬과 동적 모델을 살펴보고, "
            "문맥화 표현과 용법 분석, 체계 비교로 이어집니다. 각 단계에서 무엇을 의미 변화로 "
            "측정하고 서로 다른 시점의 표현을 어떻게 비교하는지에 초점을 맞춥니다."
        ),
        "slugs": [
            "statistically-significant-detection-linguistic-change-review-2026",
            "diachronic-word-embeddings-statistical-laws-semantic-change-review-2026",
            "dynamic-word-embeddings-dsg-review-2026",
            "dynamic-word-embeddings-evolving-semantic-discovery-review-2026",
            "dynamic-bernoulli-embeddings-language-evolution-review-2026",
            "training-temporal-word-embeddings-compass-twec-review-2026",
            "survey-computational-approaches-lexical-semantic-change-review-2026",
            "how-contextual-are-contextualized-word-representations-review-2026",
            "analysing-lexical-semantic-change-contextualised-word-representations-review-2026",
            "dynamic-contextualized-word-embeddings-dcwe-review-2026",
            "contextualised-semantic-shift-detection-survey-review-2026",
            "a-systematic-comparison-contextualized-word-embeddings-lexical-semantic-change",
        ],
    },
    "graphrag": {
        "title": "GraphRAG 논문 리뷰 시리즈",
        "description": (
            "LLM 검색증강생성에 그래프를 결합하는 GraphRAG 계열의 방법론을 "
            "기초 연구부터 최초 공개 순서로 읽고, 마지막에 종합 평가를 살펴봅니다. "
            "문서 그래프 탐색과 전역 요약에서 "
            "연상 기억, 이중 검색, 인과·계층 검색과 다단계 파이프라인으로 이어집니다. "
            "문서 간 관계를 어떻게 색인하고 무엇을 검색하며, 답변의 근거를 어디까지 "
            "확인할 수 있는지 비교합니다."
        ),
        "slugs": [
            "knowledge-graph-prompting-multi-document-qa",
            "ms-graphrag-global-query-focused-summarization",
            "hipporag-neurobiologically-inspired-long-term-memory",
            "lightrag-dual-level-graph-rag",
            "hipporag2-from-rag-to-memory",
            "causalrag-causal-graph-retrieval",
            "leanrag-semantic-aggregation-hierarchical-retrieval",
            "linearrag-linear-graph-retrieval-augmented-generation",
            "deep-graphrag",
            "causalrag2-hugrag-hierarchical-causal-gating",
            "ragu",
            "rag-vs-graphrag-systematic-evaluation",
        ],
    },
    "graph-causality": {
        "title": "Graph causality 논문 리뷰 시리즈",
        "description": (
            "그래프와 동역학 시계열에서 인과 구조를 복원하려는 핵심 논문을 "
            "공개·기초 흐름 순서로 읽습니다. PCM의 간접 인과 구분에서 CIC의 잠재 교란자 "
            "분해, IC2의 개입 동역학 인과 추정으로 이어집니다. 직접 인과, 간접 인과, "
            "잠재 교란자를 각 방법이 어떻게 구분하려는지 살펴봅니다."
        ),
        "slugs": [
            "pcm-partial-cross-mapping-eliminates-indirect-causal-influences",
            "cic-dynamical-causality-under-invisible-confounders",
            "ic2-interventional-dynamical-causality-under-latent-confounders",
        ],
    },
    "agent-skills": {
        "title": "가중치를 바꾸지 않는 에이전트 개선",
        "description": (
            "모델 가중치 대신 경험·스킬·도구를 개선해 다음 작업에 재사용하는 방법을 읽습니다. "
            "교사의 실행 경험을 외부 자산으로 표현하는 데서 출발해 스킬 문서 수정, "
            "실패 근거의 축적, 절차 그래프, 스킬 선택과 재사용 평가로 이어집니다. "
            "서로 다른 자산과 평가 조건을 구분하며 모델 가중치 학습과 혼동하지 않습니다."
        ),
        "slugs": [
            "agent-memory-distillation",
            "skillopt-executive-strategy-self-evolving-agent-skills-deep-review-2026",
            "wikiskill-compiling-agent-experience-persistent-knowledge-skill-evolution",
            "procedural-graphs",
            "skill-plus-plus",
            "agent-plasticity",
        ],
    },
    "agent-harness": {
        "title": "에이전트 실행 하네스",
        "description": (
            "에이전트의 실행 구조와 검증 절차를 설계하고 개선하는 방법을 읽습니다. "
            "추론의 전체 지도에서 실행 의존성, 행동 직전 선택, 완료 산출물 검증을 거쳐 "
            "실행 구성 개선과 기능·보안의 다목적 평가로 이어집니다. "
            "설계 제안과 실험 결과, 검증 시점과 비용의 차이를 구분합니다."
        ),
        "slugs": [
            "agentic-reasoning-survey",
            "from-agent-loops-to-structured-graphs-scheduler-theoretic-framework",
            "mid-harness",
            "veriharness",
            "harness-squared",
            "harmony-harness",
        ],
    },
    "agent-memory": {
        "title": "에이전트 기억과 문맥 설계",
        "description": (
            "과거 기록에서 근거를 찾고, 다음 실행에 필요한 문맥을 유지·편집하는 방법을 읽습니다. "
            "원문 보존과 검색에서 능동적인 기억 재구성, 실행 상태 압축, 직접 문맥 편집으로 "
            "이어집니다. 외부 기록과 활성 문맥, 선택적 읽기와 압축을 구분하며 "
            "서로 다른 평가 조건을 하나의 성능 순위로 합치지 않습니다."
        ),
        "slugs": [
            "raw-rag",
            "memory-is-reconstructed-not-retrieved-graph-memory-llm-agents",
            "you-dont-need-long-context",
            "context-language-models",
        ],
    },
    "efficient-attention": {
        "title": "효율적 어텐션: 공유·압축·상태 표현",
        "description": (
            "어텐션의 K/V 공유, 잠재 압축, 하이브리드 상태 표현을 비교합니다. "
            "GQA의 head 공유에서 DeepSeek-V2의 MLA, Kimi Linear의 상태 기반 계산과 "
            "전체 어텐션 결합으로 이어집니다. 캐시 저장량과 활성 연산량, 처리량과 지연을 "
            "구분하며 서로 다른 장비·문맥·배치 조건의 수치를 속도 순위로 비교하지 않습니다."
        ),
        "slugs": [
            "gqa",
            "deepseek-v2",
            "kimi-linear",
        ],
    },
    "upstage-solar": {
        "title": "Upstage Solar 논문 리뷰 시리즈",
        "description": (
            "Upstage가 Solar 이름으로 공개한 논문을 공개 순서로 읽습니다. "
            "SOLAR 10.7B의 깊이 확장(DUS)과 그 모델 위에서 실험한 sDPO에서 출발해, "
            "한국어 중심 MoE인 Solar Open, 하이브리드 선형 어텐션으로 바꾼 Solar Open 2, "
            "감쇠 게이트를 채널 묶음으로 바꾼 Solar Delta Attention으로 이어집니다. "
            "저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 모델 사이의 계통은 주장하지 않습니다."
        ),
        "slugs": [
            "solar-10-7b",
            "sdpo",
            "solar-open",
            "solar-open-2",
            "solar-delta-attention",
        ],
        "hero": {
            "src": "/series/upstage-solar.webp",
            "alt": "Solar 모델 로고",
        },
    },
    "minimax": {
        "title": "MiniMax 논문 리뷰 시리즈",
        "description": (
            "MiniMax가 공개한 기술 보고서를 공개 순서로 읽습니다. "
            "lightning attention 7층마다 소프트맥스 1층을 둔 MiniMax-01과 그 위에서 CISPO로 강화학습을 한 M1에서 출발해, "
            "모든 층에 전체 어텐션을 쓴 M2 시리즈, GQA 위에서 블록을 골라 보는 MiniMax Sparse Attention과 그 후속 MSA2, "
            "MSA2를 모든 어텐션 층에 쓴 M4를 거쳐 MiniMax-Code와 Tree-MSA 보고서로 이어집니다. "
            "저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 설계 전환의 동기는 주장하지 않습니다."
        ),
        "slugs": [
            "minimax-01",
            "minimax-m1",
            "minimax-m2",
            "minimax-sparse-attention",
            "minimax-sparse-attention-2",
            "minimax-m4",
            "minimax-code",
            "tree-msa",
        ],
        "hero": {
            "src": "/series/minimax.webp",
            "alt": "MiniMax 로고",
        },
    },
    "qwen": {
        "title": "Qwen 논문 리뷰 시리즈",
        "description": (
            "Qwen 팀이 공개한 언어 모델 보고서를 공개 순서로 읽습니다. "
            "첫 Qwen에서 출발해 Qwen2·Qwen2.5, 1M 토큰 문맥으로 늘린 Qwen2.5-1M, 사고·비사고 모드를 한 모델에 합친 Qwen3, "
            "SDPA 출력에 게이트를 단 Gated Attention을 거쳐 Qwen3.8-Next 구조 보고서로 이어집니다. "
            "Qwen 계열과 별도로 Alibaba의 Tongyi DeepResearch 연구 보고서와 "
            "Tongyi가 공동으로 수행한 모바일 에이전트 메모리 연구인 Recall or Recheck도 살펴봅니다. "
            "저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 모델 사이의 계통은 주장하지 않습니다."
        ),
        "slugs": [
            "qwen",
            "qwen2",
            "qwen2-5",
            "qwen2-5-1m",
            "qwen3",
            "gated-attention",
            "qwen3-8-next",
            "tongyi-deepresearch",
            "recall-or-recheck",
        ],
        "hero": {
            "src": "/series/qwen.webp",
            "alt": "Qwen 로고",
        },
    },
    "deepseek": {
        "title": "DeepSeek 논문 리뷰 시리즈",
        "description": (
            "DeepSeek이 공개한 언어 모델 논문을 공개 순서로 읽습니다. "
            "스케일링 법칙을 다시 잰 DeepSeek LLM과 전문가를 잘게 나눈 DeepSeekMoE, GRPO를 처음 제안한 DeepSeekMath에서 출발해 "
            "FP8 학습과 MTP의 DeepSeek-V3, 강화학습만으로 추론을 끌어낸 DeepSeek-R1을 지나 "
            "NSA·DSA 희소 어텐션, mHC 잔차 연결, Engram 조건부 메모리를 거쳐 100만 토큰 문맥의 DeepSeek-V4와 V4.1-Flash로 이어집니다. "
            "마지막으로 수학 추론을 다룬 DeepSeekMath-V2를 살펴봅니다. "
            "저자 보고값과 대조 실험으로 확인된 결과를 구분하고, 논문이 밝히지 않은 모델 사이의 계통은 주장하지 않습니다. "
            "MLA를 다룬 DeepSeek-V2 리뷰는 효율적 어텐션 시리즈에 있습니다."
        ),
        "slugs": [
            "deepseek-llm",
            "deepseekmoe",
            "deepseekmath",
            "deepseek-v3",
            "deepseek-r1",
            "native-sparse-attention",
            "deepseek-v3-2",
            "mhc",
            "engram",
            "deepseek-v4",
            "deepseek-v4-1-flash",
            "deepseekmath-v2",
        ],
        "hero": {
            "src": "/series/deepseek.webp",
            "alt": "DeepSeek 로고",
        },
    },
    "google-research": {
        "title": "LLM 에이전트와 RAG 논문 리뷰 시리즈",
        "description": (
            "LLM 에이전트와 검색 증강 생성(RAG)의 설계와 평가를 다룬 연구를 읽습니다. "
            "Google 연구진의 근거 선택, 지리공간 도구 활용, 웹 검색 평가와 FACTS Grounding을 차례로 살펴보고, "
            "에이전트의 자기 개선을 위한 메모리 연구로 이어집니다."
        ),
        "slugs": [
            "recast",
            "earth-ai-gra",
            "deepsearchqa",
            "facts-grounding",
            "self-improvement-memory",
        ],
        "hero": {
            "src": "/series/google-research.webp",
            "alt": "Google 로고",
        },
    },
    "sakana-ai": {
        "title": "Sakana AI GNN·LLM·에이전트 논문 리뷰 시리즈",
        "description": (
            "그래프 신경망(GNN)과 대규모 언어 모델(LLM), 에이전트를 포함한 Sakana AI의 연구를 살펴봅니다. "
            "진화적 모델 병합부터 Transformer Squared와 HiLB-Nets까지, 모델 조합과 구조를 바꾸는 접근을 순서대로 비교합니다. "
            "이어 Evolutionary Context Search, Agentic Scientist, AutoSim, Darwin Gödel Machine, CoffeeBench를 차례로 읽으며 "
            "에이전트의 문맥 탐색, 자동화된 과학 연구, 시뮬레이션과 자기 개선, 연구 평가를 다룹니다."
        ),
        "slugs": [
            "evolutionary-model-merge",
            "transformer-squared",
            "hilbnets",
            "evolutionary-context-search",
            "agentic-scientist",
            "autosim",
            "darwin-godel-machine",
            "coffeebench",
        ],
        "hero": {
            "src": "/series/sakana-ai.webp",
            "alt": "Sakana AI 로고",
        },
    },
    "moonshot-ai": {
        "title": "Moonshot AI LLM 에이전트·어텐션 논문 리뷰 시리즈",
        "description": (
            "Moonshot AI의 대규모 언어 모델과 어텐션 연구를 살펴봅니다. "
            "Kimi K2는 도구 사용을 바탕으로 에이전트 능력을 확장하고, Kimi K2.5는 여러 에이전트가 작업을 병렬로 나누어 수행하는 방식을 다룹니다. "
            "Attention Residuals는 토큰 위치 사이에서 가중치를 계산하는 일반 어텐션과 달리, 층의 깊이 방향으로 이전 표현을 선택해 더하는 잔차 연결을 제안합니다. "
            "도구를 쓰는 에이전트, 병렬 협업, 토큰 축과 깊이 축의 정보 전달을 구분하고 "
            "Kimi-Dev의 코드 연구와 Kimi K3 기술 보고서도 살펴봅니다."
        ),
        "slugs": ["kimi-k2", "kimi-k2-5", "attention-residuals", "kimi-dev", "kimi-k3"],
        "hero": {
            "src": "/series/moonshot-ai.webp",
            "alt": "Moonshot AI 로고",
        },
    },
    "deepmind-gnn": {
        "title": "Google DeepMind GNN 논문 리뷰 시리즈",
        "description": (
            "Google DeepMind의 그래프 신경망(GNN) 연구를 물리 시뮬레이션, 전 지구 기상 예보, 결정 소재 탐색에 걸쳐 살펴봅니다. "
            "MeshGraphNets는 메시의 에지를 따라 이웃 노드의 정보를 모아 물리 상태를 한 단계씩 예측합니다. "
            "GraphCast는 여러 해상도의 메시에서 메시지를 전달해 하나의 결정론적 예보 경로를 만들고, "
            "GenCast는 확산 모델로 가능한 미래 경로를 여러 개 생성해 확률적 앙상블 예보를 만듭니다. "
            "GNoME는 결정 구조를 그래프로 표현해 안정할 가능성이 높은 후보를 선별합니다. "
            "시뮬레이션 궤적의 오차, HRES와 비교한 결정론적 예보 정확도, "
            "ECMWF ENS와 비교한 확률적 예보 성능, "
            "밀도 범함수 이론(DFT) 계산으로 평가한 결정의 열역학적 안정성을 구분해 읽습니다."
        ),
        "slugs": ["meshgraphnets", "graphcast", "gencast", "gnome"],
        "hero": {
            "src": "/series/google-research.webp",
            "alt": "Google 로고",
        },
    },
    "gnn-llm": {
        "title": "GNN과 언어 모델 논문 리뷰 시리즈",
        "description": (
            "그래프 신경망(GNN)과 언어 모델을 결합할 때 노드 분류에서 그래프 질의응답까지 예측 대상이 어떻게 달라지는지 살펴봅니다. "
            "GLEM은 노드 텍스트를 벡터로 바꾸는 인코더 언어 모델(LM)과 GNN을 번갈아 학습해 노드의 범주를 예측합니다. "
            "TAPE는 생성형 대규모 언어 모델(LLM)이 만든 설명을 인코더 LM으로 벡터화해 GNN의 입력을 보강하지만, "
            "최종 목표는 여전히 노드 분류입니다. "
            "GraphGPT와 LLaGA는 그래프 정보를 입력받은 생성형 LLM으로 노드 분류와 링크 예측의 결과를 텍스트로 출력하며, "
            "LLaGA는 노드 설명도 생성합니다. "
            "G-Retriever는 질문에 맞는 부분 그래프를 검색하고, 그 내용을 바탕으로 자연어 답변을 생성합니다."
        ),
        "slugs": [
            "glem",
            "tape-gnn",
            "graphgpt",
            "llaga",
            "g-retriever",
            "gfm-rag",
            "qa-gnn",
            "greaselm",
        ],
    },
}


def _series_membership(slug: str) -> tuple[str, int] | None:
    """Return ``(series_id, position)`` (1-based) for a slug, else ``None``."""
    for series_id, series in BLOG_SERIES.items():
        if slug in series["slugs"]:
            return series_id, series["slugs"].index(slug) + 1
    return None


# Search-facing <title> per category hub; the on-page labels stay as designed.
CATEGORY_TITLES: dict[str, str] = {
    "paper-review": "AI 논문 리뷰 모음 | 집현전",
    "engineering": "AI 연구 도구 개발 기록 | 집현전",
}

# Indexable blog category hubs: value -> (display label, hub description).
BLOG_CATEGORIES: dict[str, tuple[str, str]] = {
    "paper-review": (
        "Paper Reviews",
        "AI 논문을 한 편씩 읽고 방법, 실험 결과, 한계를 한국어로 정리한 집현전의 논문 리뷰입니다.",
    ),
    "engineering": (
        "Engineering",
        "논문 검색, 추천, 에이전트 기능을 만들며 남긴 집현전의 개발 기록입니다.",
    ),
}

# ``linkify`` requires optional linkify-it-py. Keep SSR crawler output
# available even when the optional package is absent in test/minimal deploys.
_LINKIFY_AVAILABLE = importlib.util.find_spec("linkify_it") is not None
_md = MarkdownIt("default", {"html": True, "linkify": _LINKIFY_AVAILABLE})

# Matches a single leading top-level ATX heading ("# ...") plus trailing blank
# lines, used to drop the duplicate H1 many posts repeat as their first line.
_LEADING_H1_RE = re.compile(r"\A\s*#[ \t]+[^\n]*\n+")


def _strip_leading_h1(content: str) -> str:
    """Remove a leading ``# `` heading so the page keeps a single (title) H1.

    The template already renders the post title as the ``<h1>``; posts that
    repeat it as the first markdown heading produce a duplicate — and sometimes
    conflicting — H1. Only a leading level-1 ATX heading is stripped; deeper
    headings and mid-body H1s are left untouched.
    """
    return _LEADING_H1_RE.sub("", content, count=1)


_LEADING_H1_TEXT_RE = re.compile(r"\A\s*#[ \t]+([^\n]+)")


def _leading_h1_text(content: str) -> str:
    """Return the (usually Korean) leading ``# `` heading text, else ``""``.

    The visible ``<h1>`` is the English ``post['title']`` and the markdown's own
    leading heading is stripped to avoid a duplicate H1 — but that heading is a
    Korean subtitle ("SDNE 심층 분석: … 논문 해설"). We surface it as a Korean
    ``<h2>`` dek so the page carries a Korean heading (the on-page signal Korean
    queries lack), without editing the post body.
    """
    m = _LEADING_H1_TEXT_RE.match(content or "")
    return m.group(1).strip() if m else ""


def _repair_corrupted_latex_escapes(content: str) -> str:
    r"""Repair common JSON escape damage in stored markdown math.

    A markdown fragment containing ``\tilde`` can be accidentally serialized as
    the JSON escape ``\t`` plus ``ilde``, which becomes a tab character and
    renders as ``ilde{A}``. Keep this narrow: only repair the exact tab+ilde
    sequence observed in blog math, without touching ordinary prose tabs.
    """
    return content.replace("\t" + "ilde", r"\tilde")


def _normalize_display_math_fences(content: str) -> str:
    r"""Put display-math dollar fences on their own lines.

    remark-math/KaTeX and other markdown math parsers are more reliable when
    ``$$`` opens/closes a flow block instead of sharing a line with content.
    Strip list indentation from both fences as one unit: retaining indentation
    on only the opening fence makes markdown-math pair its closing fence with a
    later equation and can consume the intervening article as invalid math.
    """
    return re.sub(
        r"^[ \t]*\$\$([\s\S]*?)\$\$[ \t]*$",
        lambda m: f"$$\n{m.group(1).strip()}\n$$",
        content,
        flags=re.MULTILINE,
    )


def _normalize_latex_delimiters(content: str) -> str:
    r"""Normalize LaTeX note delimiters to markdown-math dollar delimiters.

    PaperWiki/Notion-derived reviews often use ``\(...\)`` and ``\[...\]``.
    Plain Markdown treats those backslashes as escapes, producing broken text
    such as ``(\tilde A)`` in the SSR HTML. The React renderer uses
    remark-math/KaTeX, whose portable delimiter is ``$...$`` / ``$$...$$``.
    Keep the transformation narrow so ordinary prose is left untouched.
    """
    content = re.sub(r"\\\[([\s\S]*?)\\\]", lambda m: f"$${m.group(1).strip()}$$", content)
    return re.sub(r"\\\(([^\n]*?)\\\)", lambda m: f"${m.group(1).strip()}$", content)


def _render_ssr_math_fallback(content: str) -> str:
    r"""Render dollar-delimited math as crawlable fallback HTML.

    The browser bundle hydrates the same markdown with remark-math/KaTeX, but
    the server-side markdown-it renderer intentionally has no JS KaTeX pass.
    Without this fallback, SSR HTML exposes raw ``$\tilde A$`` delimiters in
    table cells and paragraphs.  Keep the fallback conservative and readable:
    fenced code blocks are left untouched, display equations become scrollable
    code blocks, and inline equations become compact code-like spans.
    """

    def _inline(line: str) -> str:
        out: list[str] = []
        i = 0
        while i < len(line):
            if line[i] != "$" or (i > 0 and line[i - 1] == "\\"):
                out.append(line[i])
                i += 1
                continue
            # Display math is handled at line level; leave paired $$ here.
            if i + 1 < len(line) and line[i + 1] == "$":
                out.append("$$")
                i += 2
                continue
            j = i + 1
            while True:
                j = line.find("$", j)
                if j == -1:
                    out.append(line[i])
                    i += 1
                    break
                if j > 0 and line[j - 1] == "\\":
                    j += 1
                    continue
                expr = line[i + 1 : j].strip()
                if not expr:
                    out.append(line[i : j + 1])
                else:
                    safe = html.escape(expr, quote=False)
                    out.append(f'<span class="blog-math-inline"><code>{safe}</code></span>')
                i = j + 1
                break
        return "".join(out)

    rendered: list[str] = []
    display: list[str] | None = None
    in_fence = False

    for line in content.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            rendered.append(line)
            continue
        if in_fence:
            rendered.append(line)
            continue

        stripped = line.strip()
        if display is not None:
            if stripped.endswith("$$"):
                before_close = line[: line.rfind("$$")]
                if before_close.strip():
                    display.append(before_close)
                safe = html.escape("\n".join(display).strip(), quote=False)
                rendered.append(f'<div class="blog-math-display"><code>{safe}</code></div>')
                display = None
            else:
                display.append(line)
            continue

        if stripped == "$$":
            display = []
            continue
        if stripped.startswith("$$"):
            after_open = line[line.find("$$") + 2 :]
            if after_open.strip().endswith("$$"):
                safe = html.escape(after_open[: after_open.rfind("$$")].strip(), quote=False)
                rendered.append(f'<div class="blog-math-display"><code>{safe}</code></div>')
            else:
                display = [after_open] if after_open.strip() else []
            continue

        rendered.append(_inline(line))

    if display is not None:
        rendered.append("$$")
        rendered.extend(display)

    return "\n".join(rendered)


def _normalize_blog_markdown(content: str, *, ssr_math_fallback: bool = False) -> str:
    """Apply SSR-safe blog markdown normalizations before rendering."""
    normalized = _normalize_display_math_fences(
        _normalize_latex_delimiters(_strip_leading_h1(_repair_corrupted_latex_escapes(content)))
    )
    if ssr_math_fallback:
        return _render_ssr_math_fallback(normalized)
    return normalized


def _category_of(post: dict) -> str:
    """Return a known category for a post, defaulting to 'engineering'."""
    cat = post.get("category", "engineering")
    return cat if cat in BLOG_CATEGORIES else "engineering"


def _related_posts(post: dict, published: list[dict], limit: int = 4) -> list[dict]:
    """Return up to ``limit`` other published posts related to ``post``.

    Ranked by: same category, then number of shared tags, then recency.
    Excludes the post itself. ``published`` may be in any order.
    """
    slug = post.get("slug")
    cat = _category_of(post)
    tags = set(post.get("tags", []))
    others = [p for p in published if p.get("slug") != slug]

    def _score(p: dict) -> tuple:
        return (
            1 if _category_of(p) == cat else 0,
            len(tags & set(p.get("tags", []))),
            p.get("created_at", ""),
        )

    others.sort(key=_score, reverse=True)
    return others[:limit]

# ── Asset extraction (cached by dist/index.html mtime) ────────────────

_asset_cache: dict[str, object] = {"mtime": None, "css": "", "scripts": ""}
_SERIES_MANIFEST = "series-manifest.json"


def _get_assets() -> tuple[str, str]:
    """Return (css_links, module_scripts) extracted from the built index.html.

    The result is cached and only re-parsed when the file's mtime changes.
    When DIST_INDEX is missing (dev environment), returns empty strings so
    crawlers still receive content without crashing.
    """
    try:
        mtime = DIST_INDEX.stat().st_mtime
    except OSError:
        return "", ""

    if _asset_cache["mtime"] == mtime:
        return _asset_cache["css"], _asset_cache["scripts"]  # type: ignore[return-value]

    try:
        raw = DIST_INDEX.read_text(encoding="utf-8")
    except OSError:
        return "", ""

    css = "".join(re.findall(r'<link[^>]+href="/assets/[^"]+"[^>]*>', raw))
    scripts = "".join(re.findall(r'<script[^>]+src="/assets/[^"]+"[^>]*></script>', raw))

    _asset_cache.update({"mtime": mtime, "css": css, "scripts": scripts})
    return css, scripts


def _series_stylesheets(entry: str = "src/components/SeriesPage.tsx") -> str:
    """Load a lazy route entry's CSS without requiring JavaScript execution."""
    if not DIST_INDEX.is_file():
        return ""
    try:
        manifest = json.loads((DIST_INDEX.parent / _SERIES_MANIFEST).read_text())
    except (OSError, ValueError):
        logger.warning("series_stylesheets_invalid_built_manifest")
        return ""
    if not isinstance(manifest, dict):
        logger.warning("series_stylesheets_invalid_built_manifest")
        return ""
    visited: set[str] = set()
    styles: list[str] = []
    invalid = False
    linked = _get_assets()[0]  # every SSR document already carries these

    def collect(key: str) -> None:
        nonlocal invalid
        if key in visited:
            return
        visited.add(key)
        chunk = manifest.get(key)
        if not isinstance(chunk, dict):
            invalid = True
            return
        imports = chunk.get("imports", [])
        if isinstance(imports, list):
            for dependency in imports:
                if isinstance(dependency, str):
                    collect(dependency)
                else:
                    invalid = True
        else:
            invalid = True
        css = chunk.get("css", [])
        if isinstance(css, list):
            for asset in css:
                if (
                    isinstance(asset, str)
                    and re.fullmatch(r"assets/[A-Za-z0-9_./-]+\.css", asset)
                    and ".." not in asset.split("/")
                    and (DIST_INDEX.parent / asset).is_file()
                ):
                    if asset not in styles:
                        styles.append(asset)
                else:
                    invalid = True
        else:
            invalid = True

    collect(entry)
    if invalid or not styles:
        logger.warning("series_stylesheets_invalid_built_manifest")
    return "".join(
        f'<link rel="stylesheet" href="/{asset}">' for asset in styles if f'"/{asset}"' not in linked
    )


# ── Date helpers ──────────────────────────────────────────────────────


def _format_date(post: dict) -> str:
    """Return YYYY-MM-DD for ``updated_at or created_at`` with a safe fallback.

    Tries ``updated_at`` first, then ``created_at``; on parse failure falls back
    to ``created_at``'s raw date prefix.
    """
    raw = post.get("updated_at") or post.get("created_at") or ""
    try:
        return datetime.fromisoformat(raw).strftime("%Y-%m-%d")
    except (ValueError, TypeError):
        created = post.get("created_at") or ""
        try:
            return datetime.fromisoformat(created).strftime("%Y-%m-%d")
        except (ValueError, TypeError):
            return created[:10]


def _sitemap_date(post: dict) -> str | None:
    """Return a validated ISO calendar date for sitemap lastmod, if available."""
    for field in ("updated_at", "created_at"):
        raw = post.get(field)
        if not isinstance(raw, str):
            continue
        try:
            return datetime.fromisoformat(raw).date().isoformat()
        except ValueError:
            continue
    return None


def _parse_dt(value: str) -> datetime:
    """Parse an ISO datetime string, falling back to epoch-ish now on failure."""
    try:
        return datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return datetime.now()


# ── Primary paper reference extraction ───────────────────────────────
# Shared contract with web-ui/src/utils/blogPaperReference.ts — the same
# "**Paper:**" citation block is parsed on both sides, so keep the regexes
# and fallbacks identical when changing either implementation.

_PAPER_BLOCK_RE = re.compile(
    r"\*\*Paper:\*\*\s*(.*?)(?=\n\s*\*\*Abstract:\*\*|\n\s*---|\n\s*##\s|$)",
    re.IGNORECASE | re.DOTALL,
)
_ARXIV_RE = re.compile(r"arXiv:?\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)", re.IGNORECASE)
_DOI_URL_RE = re.compile(r"https://doi\.org/([^\s)]+)", re.IGNORECASE)
_DOI_TEXT_RE = re.compile(r"\b(?:doi|DOI):\s*(10\.\d{4,9}/[^\s)]+)", re.IGNORECASE)
_DIRECT_PDF_LINK_RE = re.compile(
    r"\[PDF\]\((https://[^\s)]+\.pdf(?:\?[^\s)]*)?)\)", re.IGNORECASE
)
_QUOTED_TITLE_RE = re.compile(r'"([^"]+)"')
_YEAR_RE = re.compile(r"\b((?:19|20)\d{2})\b")


def _extract_primary_paper_reference(post: dict) -> dict | None:
    """Return the reviewed paper's citation parsed from the post content.

    Mirrors ``extractPrimaryPaperReference`` in the frontend. Returns a dict
    with ``title``, ``authors`` and optional ``year``/``arxiv_id``/``doi``/
    ``url``/``pdf_url``, or ``None`` when no citation can be recovered.
    """
    content = post.get("content", "") or ""
    match = _PAPER_BLOCK_RE.search(content)
    # A conference/program collection has multiple sources, not one paper.
    # Keep legacy paper-review fallback for articles without either header.
    if not match and re.search(r"^\*\*Sources:\*\*", content, re.IGNORECASE | re.MULTILINE):
        return None
    if not match and post.get("category") != "paper-review":
        return None

    block = (match.group(1) if match else content[:1000]).strip()
    if not block:
        return None

    arxiv_match = _ARXIV_RE.search(block)
    arxiv_id = arxiv_match.group(1).strip().rstrip(".,;:") if arxiv_match else None
    doi_match = _DOI_URL_RE.search(block) or _DOI_TEXT_RE.search(block)
    doi = doi_match.group(1).rstrip(".,;:") if doi_match else None
    direct_pdf_match = _DIRECT_PDF_LINK_RE.search(block)
    direct_pdf_url = direct_pdf_match.group(1) if direct_pdf_match else None
    title_match = _QUOTED_TITLE_RE.search(block)
    title = (title_match.group(1).strip() if title_match else "") or post.get("title", "")
    title = re.sub(r"\.$", "", title)
    year_match = _YEAR_RE.search(block)

    before_title = block.split('"')[0].strip()
    without_year = re.sub(r"\([^)]*\d{4}[^)]*\)\.?\s*$", "", before_title).strip()
    authors = [a.strip() for a in without_year.split(";") if a.strip()]

    if not arxiv_id and not doi and not title:
        return None

    ref: dict = {"title": title, "authors": authors}
    if year_match:
        ref["year"] = int(year_match.group(1))
    if arxiv_id:
        arxiv_base_id = re.sub(r"v\d+$", "", arxiv_id, flags=re.IGNORECASE)
        ref["arxiv_id"] = arxiv_id
        ref["url"] = f"https://arxiv.org/abs/{arxiv_id}"
        ref["pdf_url"] = f"https://arxiv.org/pdf/{arxiv_base_id}.pdf"
    elif doi:
        ref["url"] = f"https://doi.org/{doi}"
        if direct_pdf_url:
            ref["pdf_url"] = direct_pdf_url
    elif direct_pdf_url:
        ref["url"] = direct_pdf_url
        ref["pdf_url"] = direct_pdf_url
    if doi:
        ref["doi"] = doi
    return ref


# ── JSON-LD builders (must byte-match the frontend builder) ───────────


def _organization_node() -> dict:
    """Return the shared Organization node referenced across all graphs."""
    return {
        "@type": "Organization",
        "@id": ORG_ID,
        "name": "Jiphyeonjeon",
        "alternateName": ["집현전", "Jiphyeonjeon Team", "집현전 팀"],
        "url": "https://jiphyeonjeon.kr",
        "description": (
            "AI-powered academic paper search and multi-agent deep-review web app "
            "for researchers, covering arXiv, Google Scholar, OpenAlex, DBLP, "
            "Connected Papers, and Korean academic search."
        ),
        "disambiguatingDescription": (
            "A modern AI research tool; not the 15th-century Joseon-dynasty royal "
            "research institute of the same name (the Hall of Worthies)."
        ),
        "sameAs": [
            "https://github.com/KimJiSeong1994/PaperReview",
            YOUTUBE_CHANNEL_URL,
        ],
        "logo": {
            "@type": "ImageObject",
            "url": "https://jiphyeonjeon.kr/Jiphyeonjeon_llama.png",
        },
        # The person who builds and runs the site, as shown on /introduce/#maker.
        # Their own profiles hang here, not on the Organization's sameAs: two
        # @ids claiming the same pages would read as one entity.
        "founder": {
            "@type": "Person",
            "@id": "https://jiphyeonjeon.kr/introduce/#maker",
            "name": "Jiseong",
            "jobTitle": "AI Researcher",
            "worksFor": {"@type": "Organization", "name": "BIGVALUE"},
            "sameAs": [GITHUB_PROFILE_URL, LINKEDIN_PROFILE_URL],
        },
    }


def _breadcrumb(title: str | None = None, slug: str | None = None) -> dict:
    """Return a BreadcrumbList; appends the post crumb when title & slug given."""
    items = [
        {
            "@type": "ListItem",
            "position": 1,
            "name": "Home",
            "item": "https://jiphyeonjeon.kr/",
        },
        {
            "@type": "ListItem",
            "position": 2,
            "name": "Blog",
            "item": "https://jiphyeonjeon.kr/blog",
        },
    ]
    if title and slug:
        items.append(
            {
                "@type": "ListItem",
                "position": 3,
                "name": title,
                "item": f"https://jiphyeonjeon.kr/blog/{slug}",
            }
        )
    return {"@type": "BreadcrumbList", "itemListElement": items}


def _scholarly_article_node(ref: dict) -> dict:
    """Return a ScholarlyArticle node for the paper a review is about."""
    node: dict = {
        "@type": "ScholarlyArticle",
        "@id": ref["url"],
        "name": ref["title"],
    }
    if ref.get("authors"):
        node["author"] = [{"@type": "Person", "name": name} for name in ref["authors"]]
    identifiers = []
    if ref.get("arxiv_id"):
        identifiers.append(
            {"@type": "PropertyValue", "propertyID": "arXiv", "value": ref["arxiv_id"]}
        )
    if ref.get("doi"):
        identifiers.append({"@type": "PropertyValue", "propertyID": "DOI", "value": ref["doi"]})
        if ref.get("arxiv_id"):
            node["sameAs"] = [f"https://doi.org/{ref['doi']}"]
    if identifiers:
        node["identifier"] = identifiers
    return node


def _blog_author_node(byline: str | None) -> dict | None:
    """Map the displayed review byline without inventing an identity."""
    name = (byline or "").strip()
    if not name:
        return None
    if name.casefold() == "jiphyeonjeon team":
        organization = _organization_node()
        return {
            key: organization[key]
            for key in ("@type", "@id", "name", "alternateName", "url")
        }
    return {"@type": "Person", "name": name}


_FAQ_SECTION_RE = re.compile(
    r"^##[ \t]+(?:자주\s*묻는\s*질문|FAQ|Q\s*&\s*A)[^\n]*\n(.*?)(?=\n##[ \t]|\Z)",
    re.S | re.M,
)
_FAQ_QA_RE = re.compile(r"^###[ \t]+([^\n]+)\n(.*?)(?=\n###[ \t]|\Z)", re.S | re.M)


def _extract_faq(content: str) -> list[tuple[str, str]]:
    """Parse a ``## 자주 묻는 질문`` section into (question, answer) pairs.

    Empty until posts add an FAQ section (Tier-2 content); pre-wired so that the
    moment such a section exists it auto-emits FAQPage rich-result markup with
    no further code change.
    """
    section = _FAQ_SECTION_RE.search(content or "")
    if not section:
        return []
    pairs: list[tuple[str, str]] = []
    for qa in _FAQ_QA_RE.finditer(section.group(1)):
        q = qa.group(1).strip()
        a = " ".join(qa.group(2).split()).strip()
        if q and a:
            pairs.append((q, a))
    return pairs


def _faq_node(pairs: list[tuple[str, str]], url: str) -> dict:
    """A schema.org FAQPage node built from question/answer pairs."""
    return {
        "@type": "FAQPage",
        "@id": f"{url}#faq",
        "mainEntity": [
            {
                "@type": "Question",
                "name": q,
                "acceptedAnswer": {"@type": "Answer", "text": a},
            }
            for q, a in pairs
        ],
    }


def _video_url(video: dict) -> str:
    """YouTube page for a post video: the Shorts player for shorts."""
    if video["kind"] == "short":
        return f"https://www.youtube.com/shorts/{video['id']}"
    return f"https://www.youtube.com/watch?v={video['id']}"


def _iso_duration(seconds: int) -> str:
    """ISO 8601 duration for a non-negative second count (187 -> ``PT3M7S``)."""
    minutes, secs = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return (
        "PT"
        + (f"{hours}H" if hours else "")
        + (f"{minutes}M" if minutes else "")
        + (f"{secs}S" if secs or not (hours or minutes) else "")
    )


def _video_object_node(video: dict, excerpt: str) -> dict:
    """schema.org VideoObject for a post video (mirrors ``videoObjectNode`` in TS)."""
    url = _video_url(video)
    node = {
        "@type": "VideoObject",
        "name": video["title"],
        "description": video.get("description") or excerpt,
        "thumbnailUrl": f"https://i.ytimg.com/vi/{video['id']}/hqdefault.jpg",
    }
    if video.get("published_at"):
        node["uploadDate"] = video["published_at"]
    if video.get("duration_s") is not None:
        node["duration"] = _iso_duration(video["duration_s"])
    node["embedUrl"] = f"https://www.youtube.com/embed/{video['id']}"
    node["contentUrl"] = url
    node["url"] = url
    return node


def _videos_html(videos: list[dict]) -> str:
    """The post's 영상으로 보기 block (mirrors ``BlogVideos`` in BlogPage.tsx)."""
    if not videos:
        return ""
    items = "".join(
        "<li>"
        f'<a class="blog-video-card" href="{html.escape(_video_url(v), quote=True)}" '
        'target="_blank" rel="noopener noreferrer">'
        '<img class="blog-video-thumb" '
        f'src="https://i.ytimg.com/vi/{html.escape(v["id"], quote=True)}/hqdefault.jpg" '
        'alt="" width="320" height="240" loading="lazy"/>'
        + ('<span class="blog-video-badge">Shorts</span> ' if v["kind"] == "short" else "")
        + f'<span class="blog-video-title">{html.escape(v["title"], quote=True)}</span>'
        "</a></li>"
        for v in videos
    )
    return (
        '<section class="blog-videos"><h2 class="blog-videos-title">영상으로 보기</h2>'
        f'<ul class="blog-videos-list">{items}</ul></section>'
    )


def _blog_posting_graph(
    post: dict, identity_post: dict | None = None, *, deep_view: bool = False
) -> dict:
    """Return a BlogPosting graph for the displayed body and canonical paper.

    ``post`` supplies view-specific content fields such as ``articleBody`` and
    ``wordCount``. ``identity_post`` optionally supplies the stored default body
    used to identify the reviewed paper, so switching reading modes cannot
    change the article's ``about``/``citation`` target.
    """
    title = post.get("title", "")
    slug = post.get("slug", "")
    excerpt = post.get("excerpt", "")
    author = post.get("author", "")
    created_at = post.get("created_at", "")
    updated_at = post.get("updated_at") or created_at
    tags = post.get("tags", [])
    content = post.get("content", "")
    url = f"{SITE_URL}/blog/{slug}"
    if deep_view:
        url += "?view=deep"
    section = "Paper Reviews" if post.get("category") == "paper-review" else "Engineering"

    image = _absolute_url(post.get("thumbnail_url")) or OG_DEFAULT_IMAGE

    posting = {
        "@type": "BlogPosting",
        "headline": title,
        "description": excerpt,
        "datePublished": created_at,
        "dateModified": updated_at,
        "keywords": tags,
        "articleSection": section,
        "url": url,
        "mainEntityOfPage": {"@type": "WebPage", "@id": url},
        "publisher": {"@id": ORG_ID},
        "inLanguage": _detect_lang(f"{title} {content or excerpt}"),
        "wordCount": len(content.split()),
        "image": image,
    }
    author_node = _blog_author_node(author)
    if author_node:
        posting["author"] = author_node
    if (post.get("deep_content") or "").strip():
        posting["articleBody"] = content

    membership = _series_membership(slug)
    if membership:
        series_id, _position = membership
        posting["isPartOf"] = {
            "@id": f"https://jiphyeonjeon.kr/blog/series/{series_id}#collection"
        }
    videos = valid_post_videos(post.get("videos"))
    if videos:
        posting["video"] = [_video_object_node(v, excerpt) for v in videos]

    graph = [_organization_node(), posting]
    # Link the review to the paper it discusses so answer engines can connect
    # "what does <paper> propose?" queries to this post as a citable source.
    identity_source = identity_post if identity_post is not None else post
    ref = _extract_primary_paper_reference(identity_source)
    if ref and ref.get("url"):
        posting["about"] = {"@id": ref["url"]}
        posting["citation"] = {"@id": ref["url"]}
        graph.append(_scholarly_article_node(ref))
    graph.append(_breadcrumb(title, slug))
    faq = _extract_faq(content)
    if faq:
        graph.append(_faq_node(faq, url))

    return {"@context": "https://schema.org", "@graph": graph}


def _blog_index_graph(posts: list[dict]) -> dict:
    """Return the @graph for the blog index page."""
    blog_posts = [
        {
            "@type": "BlogPosting",
            "headline": p.get("title", ""),
            "url": f"https://jiphyeonjeon.kr/blog/{p.get('slug', '')}",
        }
        for p in posts[:20]
    ]
    return {
        "@context": "https://schema.org",
        "@graph": [
            _organization_node(),
            {
                "@type": "Blog",
                "@id": "https://jiphyeonjeon.kr/blog#blog",
                "url": "https://jiphyeonjeon.kr/blog",
                "name": "Jiphyeonjeon Blog",
                "description": BLOG_DESCRIPTION,
                "publisher": {"@id": ORG_ID},
                "blogPost": blog_posts,
            },
            _breadcrumb(),
        ],
    }


def _category_graph(category: str, label: str, description: str, posts: list[dict]) -> dict:
    """Return the @graph for a category hub page (CollectionPage + ItemList)."""
    url = f"https://jiphyeonjeon.kr/blog/category/{category}"
    item_list = {
        "@type": "ItemList",
        "itemListElement": [
            {
                "@type": "ListItem",
                "position": i + 1,
                "name": p.get("title", ""),
                "url": f"https://jiphyeonjeon.kr/blog/{p.get('slug', '')}",
            }
            for i, p in enumerate(posts[:20])
        ],
    }
    breadcrumb = {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Home", "item": "https://jiphyeonjeon.kr/"},
            {"@type": "ListItem", "position": 2, "name": "Blog", "item": "https://jiphyeonjeon.kr/blog"},
            {"@type": "ListItem", "position": 3, "name": label, "item": url},
        ],
    }
    return {
        "@context": "https://schema.org",
        "@graph": [
            _organization_node(),
            {
                "@type": "CollectionPage",
                "@id": f"{url}#collection",
                "url": url,
                "name": f"{label} — Jiphyeonjeon Blog",
                "description": description,
                "isPartOf": {"@id": "https://jiphyeonjeon.kr/blog#blog"},
                "publisher": {"@id": ORG_ID},
                "mainEntity": item_list,
            },
            breadcrumb,
        ],
    }


def _series_graph(series_id: str, title: str, description: str, posts: list[dict]) -> dict:
    """Return the @graph for a series pillar page (CollectionPage + ItemList)."""
    url = f"https://jiphyeonjeon.kr/blog/series/{series_id}"
    items = [
        {
            "@type": "ListItem",
            "position": i + 1,
            "name": p.get("title", ""),
            "url": f"https://jiphyeonjeon.kr/blog/{p.get('slug', '')}",
        }
        for i, p in enumerate(posts)
    ]
    breadcrumb = {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Home", "item": "https://jiphyeonjeon.kr/"},
            {"@type": "ListItem", "position": 2, "name": "Blog", "item": "https://jiphyeonjeon.kr/blog"},
            {"@type": "ListItem", "position": 3, "name": title, "item": url},
        ],
    }
    return {
        "@context": "https://schema.org",
        "@graph": [
            _organization_node(),
            {
                "@type": "CollectionPage",
                "@id": f"{url}#collection",
                "url": url,
                "name": f"{title} — Jiphyeonjeon Blog",
                "description": description,
                "isPartOf": {"@id": "https://jiphyeonjeon.kr/blog#blog"},
                "publisher": {"@id": ORG_ID},
                "mainEntity": {
                    "@type": "ItemList",
                    "itemListOrder": "https://schema.org/ItemListOrderAscending",
                    "numberOfItems": len(items),
                    "itemListElement": items,
                },
            },
            breadcrumb,
        ],
    }


def _series_total_minutes(posts: list[dict]) -> int | None:
    if not posts:
        return None
    total = 0
    for post in posts:
        minutes = post.get("reading_time_min")
        if not isinstance(minutes, (int, float)):
            return None
        total += minutes
    return int(total)


def _first_sentence(text: str) -> str:
    """Opening sentence of an excerpt/description (the claim without its hedge)."""
    trimmed = text.strip()
    cut = trimmed.find(". ")
    return trimmed if cut == -1 else trimmed[: cut + 1]


def _series_created_date(post: dict) -> str | None:
    """Return a valid created-at calendar date for series-row metadata."""
    raw = post.get("created_at")
    if not isinstance(raw, str):
        return None
    match = re.fullmatch(
        r"([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2})"
        r"(?::([0-9]{2})(?:\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})?)?",
        raw,
    )
    if not match:
        return None

    year_text, month_text, day_text, hour_text, minute_text, second_text, zone = match.groups()
    year, month, day = int(year_text), int(month_text), int(day_text)
    try:
        datetime(year, month, day)
    except ValueError:
        return None
    if hour_text is not None:
        if int(hour_text) > 23 or int(minute_text) > 59 or int(second_text or 0) > 59:
            return None
        if zone and zone != "Z":
            offset_hour, offset_minute = map(int, zone[1:].split(":"))
            if offset_hour > 23 or offset_minute > 59:
                return None
    return f"{year_text}-{month_text}-{day_text}"


def _series_reading_list_html(ordered: list[dict]) -> str:
    if not ordered:
        return ""
    items = []
    for index, post in enumerate(ordered, start=1):
        thumb_url = _effective_thumbnail(post)
        thumb = (
            f'<div class="blog-row-thumb"><img src="{html.escape(thumb_url, quote=True)}" '
            'alt="" width="228" height="128" '
            f'loading="{"eager" if index == 1 else "lazy"}" decoding="async"></div>'
            if thumb_url else ""
        )
        category = post.get("category")
        if category == "paper-review":
            category_label = "Paper Review"
        elif category == "engineering":
            category_label = "Engineering"
        else:
            category = None
            category_label = None
        category_html = (
            f'<span class="blog-row-cat" data-cat="{category}">{category_label}</span>'
            if category_label else ""
        )
        date = _series_created_date(post)
        date_html = (
            f'<time datetime="{date}">{date.replace("-", ".")}</time>'
            if date else ""
        )
        minutes = post.get("reading_time_min")
        time_html = (
            f'<span class="blog-series-time">{minutes}분</span>'
            if isinstance(minutes, (int, float)) else ""
        )
        items.append(
            f'<li><span class="blog-series-pos" aria-hidden="true">{index:02}</span>'
            f'<a class="blog-row" href="/blog/{html.escape(post["slug"], quote=True)}" '
            f'aria-label="{html.escape(post.get("title", ""), quote=True)}">'
            '<div class="blog-row-text">'
            '<div class="blog-series-row-meta">'
            f'{category_html}'
            f'{date_html}{time_html}</div>'
            f'<h3 class="blog-row-title">{html.escape(post.get("title", ""))}</h3>'
            f'<p class="blog-row-excerpt">{html.escape(post.get("excerpt") or "")}</p>'
            f'</div>{thumb}</a></li>'
        )
    return f'<ol class="blog-series-list">{"".join(items)}</ol>'
# ── HTML document builder ─────────────────────────────────────────────


def _json_ld_script(obj: dict) -> str:
    """Serialize a JSON-LD object into a safe <script> tag."""
    payload = json.dumps(obj, ensure_ascii=False).replace("<", "\\u003c")
    return f'<script type="application/ld+json" id="seo-json-ld">{payload}</script>'


def _build_document(
    *,
    title: str,
    description: str,
    canonical: str,
    og_type: str,
    image: str,
    json_ld: dict | None,
    article_html: str,
    noindex: bool = False,
    lang: str = "en",
    locale: str = "en_US",
    published_time: str | None = None,
    modified_time: str | None = None,
    blog_post: dict | None = None,
    stylesheets: str = "",
) -> str:
    """Assemble a full SSR HTML document with SEO head + SPA boot assets.

    All dynamic text is HTML-escaped. JSON-LD is serialized with the
    ``</script>`` breakout guard. ``lang``/``locale`` drive the
    ``<html lang>`` attribute and the ``og:locale`` meta; the alternate
    locale is set to the other of ko_KR / en_US.
    """
    css, scripts = _get_assets()

    esc_title = html.escape(title, quote=True)
    esc_desc = html.escape(description, quote=True)
    esc_canonical = html.escape(canonical, quote=True)
    esc_type = html.escape(og_type, quote=True)
    esc_image = html.escape(image, quote=True)
    esc_lang = html.escape(lang, quote=True)
    esc_locale = html.escape(locale, quote=True)
    alternate_locale = "en_US" if locale == "ko_KR" else "ko_KR"

    robots_meta = (
        '<meta name="robots" content="noindex,nofollow">\n    '
        if noindex
        else '<meta name="robots" content="index, follow, max-image-preview:large, '
        'max-snippet:-1, max-video-preview:-1">\n    '
    )
    ld_block = f"{_json_ld_script(json_ld)}\n    " if json_ld else ""
    # article:* times parity with the client SEOHead (only for article pages).
    article_meta = ""
    if og_type == "article":
        if published_time:
            article_meta += (
                f'<meta property="article:published_time" '
                f'content="{html.escape(published_time, quote=True)}">\n    '
            )
        if modified_time:
            article_meta += (
                f'<meta property="article:modified_time" '
                f'content="{html.escape(modified_time, quote=True)}">\n    '
            )

    head = (
        f'<title>{esc_title}</title>\n    '
        f'<meta name="description" content="{esc_desc}">\n    '
        f'{robots_meta}'
        f'<link rel="canonical" href="{esc_canonical}">\n    '
        f'<meta property="og:title" content="{esc_title}">\n    '
        f'<meta property="og:description" content="{esc_desc}">\n    '
        f'<meta property="og:type" content="{esc_type}">\n    '
        f'<meta property="og:url" content="{esc_canonical}">\n    '
        f'<meta property="og:image" content="{esc_image}">\n    '
        f'<meta property="og:image:alt" content="{esc_title}">\n    '
        f'<meta property="og:site_name" content="Jiphyeonjeon">\n    '
        f'<meta property="og:locale" content="{esc_locale}">\n    '
        f'<meta property="og:locale:alternate" content="{alternate_locale}">\n    '
        f'{article_meta}'
        f'<meta name="twitter:card" content="summary_large_image">\n    '
        f'<meta name="twitter:title" content="{esc_title}">\n    '
        f'<meta name="twitter:description" content="{esc_desc}">\n    '
        f'<meta name="twitter:image:alt" content="{esc_title}">\n    '
        f'<meta name="twitter:image" content="{esc_image}">\n    '
        f'<link rel="alternate" type="application/rss+xml" href="/feed.xml">\n    '
        f'{ld_block}'
        f'{css}{stylesheets}'
    )

    # Set data-theme before first paint (mirrors web-ui/index.html): an explicit
    # saved choice wins, else the OS prefers-color-scheme, else dark. Keep this
    # in step with the copy in web-ui/index.html — a reader moving between an
    # SSR page and the SPA must not see the theme change under them.
    theme_script = (
        "<script>(function(){var t=null;"
        "try{t=localStorage.getItem('theme');}catch(e){}"
        "if(t!=='light'&&t!=='dark'){"
        "try{t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';}"
        "catch(e){t='dark';}}"
        "document.documentElement.setAttribute('data-theme',t);})();</script>"
    )

    bootstrap = ""
    if blog_post is not None:
        # Match the public API allowlist rather than serializing stored editor
        # metadata. Both bodies let the reader switch views without another GET.
        public_post = PostDetail(**blog_post).model_dump(mode="json")
        payload = json.dumps(
            {"version": 1, "route": {"slug": public_post["slug"]}, "post": public_post},
            ensure_ascii=False,
        )
        for character in ("<", ">", "&", "\u2028", "\u2029"):
            payload = payload.replace(character, f"\\u{ord(character):04x}")
        bootstrap = (
            '<script id="blog-bootstrap" type="application/json">'
            f"{payload}</script>\n    "
        )

    return (
        f'<!doctype html><html lang="{esc_lang}">\n  <head>\n    '
        '<meta charset="UTF-8">\n    '
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n    '
        f"{theme_script}\n    "
        f"{head}\n  </head>\n  <body>\n    "
        f'<div id="root">{article_html}{_SITE_FOOTER_HTML}</div>\n    '
        f"{bootstrap}"
        f"{scripts}\n  </body>\n</html>"
    )


_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_IMG_SRC_RE = re.compile(r"""\ssrc=["']([^"']+)["']""", re.IGNORECASE)
_IMG_SIZED_RE = re.compile(r"\s(?:width|height)=", re.IGNORECASE)


def _size_figures(rendered: str, sizes: dict[str, tuple[int, int]]) -> str:
    """Add pixel dimensions to local figures so loading them moves no text.

    Mirrors ``rehypeFigureSizes`` in the frontend. An author's own ``width`` or
    ``height`` wins.
    """

    def _with_size(match: re.Match[str]) -> str:
        tag = match.group(0)
        src = _IMG_SRC_RE.search(tag)
        size = sizes.get(html.unescape(src.group(1))) if src else None
        if size is None or _IMG_SIZED_RE.search(tag):
            return tag
        return f'<img width="{size[0]}" height="{size[1]}"{tag[4:]}'

    return _IMG_TAG_RE.sub(_with_size, rendered)


def _render_article(
    post: dict,
    related: list[dict] | None = None,
    prev_post: dict | None = None,
    next_post: dict | None = None,
    published_slugs: set[str] | None = None,
    reading_view: str = "default",
    titles_by_slug: dict[str, str] | None = None,
) -> str:
    """Render the visible <article> body for a single blog post.

    ``related`` and ``prev_post``/``next_post`` add crawlable internal links so
    the post graph is not star-shaped (every post reachable only from the index).
    ``titles_by_slug`` lets the end-of-article series nav name the next chapter.
    """
    title = html.escape(post.get("title", ""), quote=True)
    author = html.escape(post.get("author", ""), quote=True)
    created = html.escape(_format_date(post), quote=True)
    reading_time = post.get("reading_time_min", 1)
    slug = html.escape(post.get("slug", ""), quote=True)
    has_deep_content = bool((post.get("deep_content") or "").strip())
    reading_view_link = ""
    if reading_view == "deep":
        reading_view_link = (
            '<span class="blog-detail-reading-mode">상세 읽기</span>'
            f'<a class="blog-detail-pdf-link blog-detail-reading-link" '
            f'href="/blog/{slug}" aria-label="{title} 쉬운 읽기">쉬운 읽기</a>'
        )
    elif has_deep_content:
        reading_view_link = (
            '<span class="blog-detail-reading-mode">쉬운 읽기</span>'
            f'<a class="blog-detail-pdf-link blog-detail-reading-link" '
            f'href="/blog/{slug}?view=deep" aria-label="{title} 상세 읽기">상세 읽기</a>'
        )
    # Surface the (usually Korean) excerpt as a visible lead paragraph under the
    # title. The reviews' <h1> is the English paper name, so this is the first
    # natural-language Korean text on the page — the on-page signal Korean
    # queries ("… 논문 리뷰/정리") can actually match.
    excerpt = html.escape((post.get("excerpt") or "").strip(), quote=True)
    lead_html = f'<p class="blog-detail-lead">{excerpt}</p>' if excerpt else ""
    # Korean subtitle dek from the stripped leading H1 (only when it adds Korean
    # beyond the English title).
    dek = _leading_h1_text(post.get("content", ""))
    dek_html = (
        f'<h2 class="blog-detail-dek">{html.escape(dek, quote=True)}</h2>'
        if dek and dek != post.get("title", "")
        else ""
    )
    tags_html = "".join(
        f'<span class="blog-tag">{html.escape(str(t), quote=True)}</span>'
        for t in post.get("tags", [])
    )
    # Drop the duplicate leading H1 so the title <h1> is the page's only H1.
    rendered_html = _size_figures(
        _md.render(_normalize_blog_markdown(post.get("content", ""), ssr_math_fallback=True)),
        figure_sizes(post.get("content")),
    )

    # Series banner: anchors every member post to its pillar page and to the
    # previous/next post in reading order (crawlable cluster signal). Reading
    # order is filtered to published slugs so the banner never links a 404.
    series_html = ""
    series_next_html = ""
    slug = post.get("slug", "")
    for series_id, series in BLOG_SERIES.items():
        slugs = [
            s
            for s in series["slugs"]
            if published_slugs is None or s in published_slugs
        ]
        if slug not in slugs:
            continue
        position = slugs.index(slug) + 1
        total = len(slugs)
        parts = [
            f'<a href="/blog/series/{html.escape(series_id, quote=True)}">'
            f'{html.escape(series["title"], quote=True)}</a>'
            f" · {position}/{total}편"
        ]
        if position > 1:
            parts.append(
                f'<a rel="prev" href="/blog/{html.escape(slugs[position - 2], quote=True)}">'
                "← 시리즈 이전 글</a>"
            )
        if position < total:
            parts.append(
                f'<a rel="next" href="/blog/{html.escape(slugs[position], quote=True)}">'
                "시리즈 다음 글 →</a>"
            )
        series_html = (
            f'<nav class="blog-series" aria-label="Series">{" ".join(parts)}</nav>'
        )
        series_next_html = _series_next_html(
            series_id, series, slugs, position, titles_by_slug or {}
        )
        break

    def _link(p: dict) -> str:
        return (
            f'/blog/{html.escape(p.get("slug", ""), quote=True)}',
            html.escape(p.get("title", ""), quote=True),
        )

    related_html = ""
    if related:
        rel_items = "".join(
            f'<li><a href="{href}">{name}</a></li>'
            for href, name in (_link(p) for p in related)
        )
        related_html = (
            '<nav class="blog-related" aria-label="Related posts">'
            f"<h2>Related posts</h2><ul>{rel_items}</ul></nav>"
        )

    nav_parts = []
    if prev_post:
        href, name = _link(prev_post)
        nav_parts.append(f'<a class="blog-prev" rel="prev" href="{href}">← {name}</a>')
    if next_post:
        href, name = _link(next_post)
        nav_parts.append(f'<a class="blog-next" rel="next" href="{href}">{name} →</a>')
    # Members already carry their reading-order neighbours in the series nav;
    # a second rel=prev/next block would just repeat the same two links.
    prevnext_html = (
        f'<nav class="blog-prevnext" aria-label="More posts">{"".join(nav_parts)}</nav>'
        if nav_parts and not series_next_html
        else ""
    )

    return (
        # Same header, layout wrapper and back link as BlogPage.tsx, so the client
        # render replaces this without pushing the article down.
        '<div class="blog-container">'
        '<div class="blog-app-header"><div class="blog-header-nav">'
        '<a class="blog-logo" href="/" style="text-decoration:none"><img src="/Jiphyeonjeon_llama.webp" alt="" '
        'class="blog-logo-icon" width="128" height="128">'
        '<span class="blog-brand-name">Jiphyeonjeon</span></a></div></div>'
        '<div class="blog-content"><div class="blog-detail-layout"><div class="blog-detail">'
        '<a class="blog-detail-back" href="/blog" style="text-decoration:none">Back to Blog</a>'
        f'<h1 class="blog-detail-title">{title}</h1>'
        f"{dek_html}"
        f"{lead_html}"
        '<div class="blog-detail-meta">'
        f'<span class="blog-detail-author">{author}</span>'
        f'<span class="blog-detail-date">{created}</span>'
        f'<span class="blog-detail-reading-time">{reading_time} min read</span>'
        f"{reading_view_link}"
        "</div>"
        f'<div class="blog-detail-tags">{tags_html}</div>'
        f"{series_html}"
        f'<div class="blog-detail-content">{rendered_html}</div>'
        f"{_videos_html(valid_post_videos(post.get('videos')))}"
        f"{series_next_html}"
        f"{related_html}"
        f"{prevnext_html}"
        "</div></div></div></div>"
    )


def _series_next_html(
    series_id: str,
    series: dict,
    slugs: list[str],
    position: int,
    titles_by_slug: dict[str, str],
) -> str:
    """End-of-article continuation for a series member (mirrors the SPA nav)."""
    total = len(slugs)
    current = slugs[position - 1]
    hub = f'/blog/series/{html.escape(series_id, quote=True)}'
    comparison = load_geo_comparisons().get(series_id, {})
    stage_title = ""
    for step in comparison.get("reading_guide", []):
        if current in step.get("slugs", []):
            stage_title = step.get("title", "")
            break
    meta = (
        f'<div class="blog-series-next-meta"><a href="{hub}">'
        f'{html.escape(series["title"], quote=True)}</a>'
        f'<span class="blog-series-next-sep" aria-hidden="true">·</span>'
        f"<span>{position}/{total}편</span>"
    )
    if stage_title:
        meta += (
            '<span class="blog-series-next-stage">'
            f"{html.escape(stage_title, quote=True)}</span>"
        )
    meta += "</div>"
    parts = [meta]
    # Primary action first; the previous chapter is tertiary.
    if position < total:
        next_slug = slugs[position]
        label = html.escape(titles_by_slug.get(next_slug) or "시리즈 다음 글", quote=True)
        parts.append(
            '<a class="blog-series-next-primary" rel="next" '
            f'href="/blog/{html.escape(next_slug, quote=True)}">다음: {label} →</a>'
        )
    else:
        parts.append(
            '<div class="blog-series-next-done"><span>시리즈의 마지막 글입니다</span>'
            f'<a href="{hub}#series-reading-title">시리즈 목차로 돌아가기</a></div>'
        )
    if position > 1:
        parts.append(
            '<a class="blog-series-next-prev" rel="prev" '
            f'href="/blog/{html.escape(slugs[position - 2], quote=True)}">← 시리즈 이전 글</a>'
        )
    return (
        '<nav class="blog-series-next" aria-label="시리즈 이어 읽기">'
        f'{"".join(parts)}</nav>'
    )


def _blog_seo_meta(post: dict) -> tuple[str, str]:
    """SEO ``<title>`` + meta description for a post.

    Enriches paper reviews with the reviewed paper's arXiv id and a Korean
    "논문 리뷰" cue so the page matches how people actually search (real GSC
    queries look like ``deepwalk ... arxiv 1403.6652``). The reader-facing
    ``<h1>`` (``post['title']``) is deliberately left untouched — only the
    search-facing title/description carry the keywords. Mirrors
    ``blogSeoMeta`` in the frontend so SSR and client render agree.
    """
    title = post.get("title", "")
    excerpt = (post.get("excerpt") or title).strip()
    ref = _extract_primary_paper_reference(post)
    arxiv_id = ref.get("arxiv_id") if ref else None
    if arxiv_id:
        return f"{title} — arXiv:{arxiv_id} 논문 리뷰 · 집현전", f"arXiv:{arxiv_id} · {excerpt}"[:300]
    if ref:
        return f"{title} 논문 리뷰 · 집현전", excerpt
    return f"{title} | Jiphyeonjeon Blog", excerpt


# ── Endpoints ─────────────────────────────────────────────────────────


@router.api_route("/blog/tags", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def blog_tags_ssr() -> HTMLResponse:
    """Server-render the indexable tag hub.

    Registered BEFORE ``/blog/{slug}``: FastAPI matches routes in registration
    order, so a later literal loses to the earlier path parameter and ``tags``
    would be looked up as a post slug and 404 (verified — that is exactly what
    production did). The SPA paginates client-side; the crawlable body lists
    every merged tag as a link so the hub carries real content.
    """
    with _posts_lock:
        posts = _load_posts()

    tags = sorted(_merged_tag_counts(posts), key=lambda tc: tc[0].casefold())

    def _tag_item(tag: str) -> str:
        href = html.escape(f"/blog?{urlencode({'tag': tag})}", quote=True)
        return f'<li><a href="{href}">{html.escape(tag, quote=True)}</a></li>'

    items = "".join(
        _tag_item(tag) for tag, _ in tags
    )
    description = TAGS_DESCRIPTION
    body = (
        '<div class="blog-container"><div class="blog-content">'
        '<nav aria-label="breadcrumb"><a href="/blog">Blog</a></nav>'
        "<h1>Tags</h1>"
        f"<p>{html.escape(description, quote=True)}</p>"
        f"<ul>{items}</ul>"
        "</div></div>"
    )
    document = _build_document(
        title=TAGS_TITLE,
        description=description,
        canonical=f"{SITE_URL}/blog/tags",
        og_type="website",
        image=OG_DEFAULT_IMAGE,
        json_ld=None,
        article_html=body,
        noindex=not tags,
        lang="ko",
        locale="ko_KR",
    )
    return HTMLResponse(content=document, status_code=200)


@router.api_route("/blog/{slug}", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def blog_post_ssr(
    slug: str,
    view: str | None = None,
    accept: Annotated[str, Header()] = "",
) -> Response:
    """Server-render a single blog post.

    Returns a ``noindex`` page with status 410 when the slug was deleted
    (present in the tombstone), or 404 when it is unpublished or unknown.
    A client that asks for ``Accept: text/markdown`` gets the post as markdown
    instead of the HTML document (the same section llms-full.txt carries).
    """
    with _posts_lock:
        posts = _load_posts()
        deleted = _load_deleted()

    post = next(
        (p for p in posts if p.get("slug") == slug and p.get("published")), None
    )

    if not post:
        if slug in deleted:
            body = (
                '<div class="blog-container">'
                "<p>This post is no longer available.</p></div>"
            )
            document = _build_document(
                title="Post no longer available | Jiphyeonjeon Blog",
                description="This post is no longer available.",
                canonical=f"{SITE_URL}/blog/{slug}",
                og_type="website",
                image=OG_DEFAULT_IMAGE,
                json_ld=None,
                article_html=body,
                noindex=True,
            )
            return HTMLResponse(content=document, status_code=410, headers={"Cache-Control": "no-store"})

        body = '<div class="blog-container"><p>Post not found.</p></div>'
        document = _build_document(
            title="Post not found | Jiphyeonjeon Blog",
            description="Post not found.",
            canonical=f"{SITE_URL}/blog/{slug}",
            og_type="website",
            image=OG_DEFAULT_IMAGE,
            json_ld=None,
            article_html=body,
            noindex=True,
        )
        return HTMLResponse(content=document, status_code=404, headers={"Cache-Control": "no-store"})

    published = [p for p in posts if p.get("published")]
    published = _sort_posts_by_publication(published)
    related = _related_posts(post, published)
    idx = next((i for i, p in enumerate(published) if p.get("slug") == slug), None)
    older = published[idx + 1] if idx is not None and idx + 1 < len(published) else None
    newer = published[idx - 1] if idx is not None and idx - 1 >= 0 else None
    published_by_slug = {p.get("slug", ""): p for p in published}

    displayed_post = dict(post)
    deep_content = post.get("deep_content") or ""
    reading_view = "deep" if view == "deep" and deep_content.strip() else "default"
    if reading_view == "deep":
        displayed_post["content"] = deep_content
        displayed_post["reading_time_min"] = _estimate_reading_time(deep_content)

    lang = _detect_lang(post["title"] + " " + displayed_post.get("content", ""))
    locale = _locale(lang)
    seo_title, seo_description = _blog_seo_meta(post)
    index_deep_view = bool(post.get("index_deep_view") and deep_content.strip())
    canonical = f"{SITE_URL}/blog/{slug}"
    if index_deep_view:
        seo_title += " · 상세 읽기" if reading_view == "deep" else " · 쉬운 읽기"
        if reading_view == "deep":
            canonical += "?view=deep"
    markdown_url = f"{SITE_URL}/blog/{slug}" + ("?view=deep" if reading_view == "deep" else "")
    # Substring match on purpose: browsers never send text/markdown, and an
    # agent that lists it wants it. No q-value parsing.
    if "text/markdown" in accept.lower():
        return Response(
            content=_post_markdown(displayed_post, canonical) + "\n",
            media_type="text/markdown; charset=utf-8",
            headers={"Cache-Control": "no-store", "Vary": "Accept"},
        )
    document = _build_document(
        title=seo_title,
        description=seo_description,
        canonical=canonical,
        og_type="article",
        image=_absolute_url(post.get("thumbnail_url")) or OG_DEFAULT_IMAGE,
        json_ld=_blog_posting_graph(
            displayed_post, identity_post=post,
            deep_view=index_deep_view and reading_view == "deep",
        ),
        article_html=_render_article(
            displayed_post,
            related=related,
            prev_post=older,
            next_post=newer,
            published_slugs=set(published_by_slug),
            reading_view=reading_view,
            titles_by_slug={s: p.get("title", "") for s, p in published_by_slug.items()},
        ),
        lang=lang,
        locale=locale,
        published_time=post.get("created_at") or None,
        modified_time=post.get("updated_at") or post.get("created_at") or None,
        blog_post=post,
        # Without the article CSS the server HTML paints unstyled and jumps
        # when the lazy chunk brings it.
        stylesheets=_series_stylesheets("src/components/BlogPage.tsx"),
    )
    return HTMLResponse(
        content=document,
        status_code=200,
        headers={
            "Cache-Control": "no-store",
            "Vary": "Accept",
            # This same view as markdown — not `canonical`, which stays on the
            # easy page for a deep view that is not indexed. quote(): a
            # non-ASCII slug must not become an unencodable header.
            "Link": f'<{quote(markdown_url, safe=":/?=")}>; rel="alternate"; type="text/markdown"',
        },
    )


def _hero_preload(published: list[dict]) -> str:
    """Preload the first hero slide's image, which JS only finds after the list API.

    Mirrors BlogPage.tsx: a hero needs three posts, its first slide is the newest
    one, and ``figureSrc`` asks for a 640px copy. Goes after the list markup, not
    in ``<head>``, where it competes with the HTML and CSS for the first text paint.
    """
    cover = _effective_thumbnail(published[0]) if len(published) >= 3 else None
    if not cover or not cover.startswith("/api/blog/figures/"):
        return ""
    href = html.escape(f"{cover}{'&' if '?' in cover else '?'}w=640", quote=True)
    return f'<link rel="preload" as="image" href="{href}">'


@router.api_route("/blog", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def blog_index_ssr(tag: str | None = None) -> HTMLResponse:
    """Server-render the blog index with links to every published post."""
    with _posts_lock:
        posts = _load_posts()

    published = [p for p in posts if p.get("published")]
    published = _sort_posts_by_publication(published)
    def _index_section(cat: str) -> str:
        label, _desc = BLOG_CATEGORIES[cat]
        cat_posts = [p for p in published if _category_of(p) == cat]
        if not cat_posts:
            return ""
        items = "".join(
            f'<li><a href="/blog/{html.escape(p.get("slug", ""), quote=True)}">'
            f'{html.escape(p.get("title", ""), quote=True)}</a> — '
            f'{html.escape(p.get("excerpt", ""), quote=True)}</li>'
            for p in cat_posts
        )
        return (
            f'<section><h2><a href="/blog/category/{cat}">'
            f"{html.escape(label, quote=True)}</a></h2>"
            f"<ul>{items}</ul></section>"
        )

    # Render every category section so each hub and every published post is
    # one anchor hop from /blog — non-JS crawlers (GPTBot, ClaudeBot, Yeti)
    # discover posts by following <a> links, not by executing the SPA.
    sections = "".join(_index_section(cat) for cat in BLOG_CATEGORIES)

    published_slugs = {p.get("slug", "") for p in published}
    series_links = "".join(
        f'<li><a href="/blog/series/{html.escape(sid, quote=True)}">'
        f'{html.escape(series["title"], quote=True)}</a></li>'
        for sid, series in BLOG_SERIES.items()
        if any(s in published_slugs for s in series["slugs"])
    )
    series_block = (
        f'<nav id="series-index" aria-label="Series"><h2>Series</h2><ul>{series_links}</ul></nav>'
        if series_links
        else ""
    )

    body = (
        '<div class="blog-container"><div class="blog-content">'
        f"<h1>Blog</h1>{series_block}{sections}"
        "</div></div>"
    )

    document = _build_document(
        title=BLOG_TITLE,
        description=BLOG_DESCRIPTION,
        canonical=f"{SITE_URL}/blog",
        og_type="website",
        image=OG_DEFAULT_IMAGE,
        json_ld=_blog_index_graph(published),
        # ?tag= narrows the client's list, so its hero is a different post.
        article_html=body + ("" if tag else _hero_preload(published)),
        lang="ko",
        locale="ko_KR",
        stylesheets=_series_stylesheets("src/components/BlogPage.tsx"),
    )
    return HTMLResponse(content=document, status_code=200)


@router.api_route("/blog/series/{series_id}", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def blog_series_ssr(series_id: str) -> HTMLResponse:
    """Server-render a series pillar page in reading order.

    Unknown series 404. A series whose posts are all unpublished is served
    ``noindex`` so a thin hub is not indexed.
    """
    series = BLOG_SERIES.get(series_id)
    if series is None:
        body = '<div class="blog-container"><p>Series not found.</p></div>'
        document = _build_document(
            title="Series not found | Jiphyeonjeon Blog",
            description="Series not found.",
            canonical=f"{SITE_URL}/blog",
            og_type="website",
            image=OG_DEFAULT_IMAGE,
            json_ld=None,
            article_html=body,
            noindex=True,
        )
        return HTMLResponse(content=document, status_code=404)

    with _posts_lock:
        posts = _load_posts()

    by_slug = {p.get("slug"): p for p in posts if p.get("published")}
    ordered = [by_slug[s] for s in series["slugs"] if s in by_slug]

    reading_list = _series_reading_list_html(ordered)
    total_minutes = _series_total_minutes(ordered)
    # Count and minutes share one basis: published chapters.
    meta_html = (
        f'<p class="blog-series-meta"><span>{len(ordered)}편'
        f'{f" · 약 {total_minutes}분" if total_minutes is not None else ""}</span></p>'
        if ordered else ""
    )
    reading_content = reading_list or '<p role="status">아직 공개된 시리즈 글이 없습니다.</p>'
    hero = series.get("hero")
    hero_html = (
        '<figure class="blog-series-hero">'
        f'<img src="{html.escape(hero["src"], quote=True)}" '
        f'alt="{html.escape(hero["alt"], quote=True)}" '
        'width="480" height="480" decoding="async" fetchpriority="high">'
        "</figure>"
        if hero
        else ""
    )
    body = (
        '<div class="blog-container blog-series-page"><main id="main" class="blog-content">'
        '<header class="blog-header">'
        '<nav aria-label="breadcrumb"><a href="/blog">← 블로그로</a></nav>'
        f"{hero_html}"
        '<p class="blog-series-kicker">SERIES</p>'
        f'<h1 class="blog-title">{html.escape(series["title"], quote=True)}</h1>'
        f'<p class="blog-subtitle">{html.escape(_first_sentence(series["description"]))}</p>'
        f"{meta_html}"
        '</header>'
        '<aside class="blog-series-service" aria-label="집현전 서비스">'
        '<span class="blog-series-service-label">SERVICE</span>'
        '<p>논문 검색과 근거 확인을 집현전에서 이어 가세요.</p>'
        '<a href="/">집현전에서 논문 찾기 <span aria-hidden="true">→</span></a>'
        '</aside>'
        '<section class="blog-series-reading" aria-labelledby="series-reading-title">'
        '<h2 id="series-reading-title">추천 읽기 순서</h2>'
        f'{reading_content}</section>'
        "</main></div>"
    )
    lang = _detect_lang(f'{series["title"]} {series["description"]}')
    document = _build_document(
        title=f'{series["title"]} | Jiphyeonjeon Blog',
        description=series["description"],
        canonical=f"{SITE_URL}/blog/series/{series_id}",
        og_type="website",
        image=OG_DEFAULT_IMAGE,
        json_ld=_series_graph(series_id, series["title"], series["description"], ordered),
        article_html=body,
        stylesheets=_series_stylesheets(),
        noindex=not ordered,
        lang=lang,
        locale=_locale(lang),
    )
    return HTMLResponse(content=document, status_code=200)


@router.api_route("/blog/category/{category}", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def blog_category_ssr(category: str, tag: str | None = None) -> HTMLResponse:
    """Server-render an indexable category hub (paper-review / engineering).

    Unknown categories 404. An empty (but valid) category is served ``noindex``
    so a thin hub is not indexed until it has posts.
    """
    stylesheets = _series_stylesheets("src/components/BlogPage.tsx")
    meta = BLOG_CATEGORIES.get(category)
    if meta is None:
        body = '<div class="blog-container"><p>Category not found.</p></div>'
        document = _build_document(
            title="Category not found | Jiphyeonjeon Blog",
            description="Category not found.",
            canonical=f"{SITE_URL}/blog",
            og_type="website",
            image=OG_DEFAULT_IMAGE,
            json_ld=None,
            article_html=body,
            noindex=True,
            stylesheets=stylesheets,
        )
        return HTMLResponse(content=document, status_code=404)

    label, description = meta
    with _posts_lock:
        posts = _load_posts()

    published = [p for p in posts if p.get("published") and _category_of(p) == category]
    published = _sort_posts_by_publication(published)

    items = "".join(
        f'<li><a href="/blog/{html.escape(p.get("slug", ""), quote=True)}">'
        f'{html.escape(p.get("title", ""), quote=True)}</a> — '
        f'{html.escape(p.get("excerpt", ""), quote=True)}</li>'
        for p in published
    )
    body = (
        '<div class="blog-container"><div class="blog-content">'
        '<nav aria-label="breadcrumb"><a href="/blog">Blog</a></nav>'
        f"<h1>{html.escape(label, quote=True)}</h1>"
        f"<p>{html.escape(description, quote=True)}</p>"
        f"<ul>{items}</ul>"
        "</div></div>"
    )
    document = _build_document(
        title=CATEGORY_TITLES[category],
        description=description,
        canonical=f"{SITE_URL}/blog/category/{category}",
        og_type="website",
        image=OG_DEFAULT_IMAGE,
        json_ld=_category_graph(category, label, description, published),
        article_html=body + ("" if tag else _hero_preload(published)),
        noindex=not published,
        lang="ko",
        locale="ko_KR",
        stylesheets=stylesheets,
    )
    return HTMLResponse(content=document, status_code=200)


@router.api_route("/sitemap.xml", methods=["GET", "HEAD"])
async def sitemap() -> Response:
    """Return an XML sitemap of public URLs and published content."""
    with _posts_lock:
        posts = _load_posts()

    published = [p for p in posts if p.get("published")]

    # Blog index/tag freshness can be derived from published content. Static
    # pages and series hubs have no trustworthy revision timestamp.
    site_lastmod = max(
        (date for post in published if (date := _sitemap_date(post)) is not None),
        default=None,
    )
    lm = f"<lastmod>{site_lastmod}</lastmod>" if site_lastmod else ""

    rows = [
        f"  <url><loc>{SITE_URL}/</loc><priority>1.0</priority></url>",
        f"  <url><loc>{SITE_URL}/introduce/</loc><priority>0.8</priority></url>",
        f"  <url><loc>{SITE_URL}/ko/introduce/</loc><priority>0.8</priority></url>",
        f"  <url><loc>{SITE_URL}/privacy/</loc><priority>0.3</priority></url>",
        f"  <url><loc>{SITE_URL}/blog</loc>{lm}<priority>0.8</priority></url>",
        # Tag hub: indexable (#220) but invisible to crawlers until listed here.
        f"  <url><loc>{SITE_URL}/blog/tags</loc>{lm}<priority>0.6</priority></url>",
    ]
    # /llms.txt and /llms-full.txt are deliberately absent. llmstxt.org defines
    # discovery by the well-known root path, the way robots.txt is found, so a
    # sitemap row buys nothing — and a sitemap is a catalogue of pages meant to
    # be indexed, which these are not. Listing them only spent crawl budget and
    # filled Search Console's "discovered, not indexed" bucket, hiding the posts
    # that genuinely were not indexed. Both paths are still served at 200.
    # Category hubs — only list a hub that has at least one published post.
    for cat in BLOG_CATEGORIES:
        category_posts = [p for p in published if _category_of(p) == cat]
        if category_posts:
            category_lastmod = max(
                (
                    date
                    for post in category_posts
                    if (date := _sitemap_date(post)) is not None
                ),
                default=None,
            )
            category_lm = (
                f"<lastmod>{category_lastmod}</lastmod>" if category_lastmod else ""
            )
            rows.append(
                f"  <url><loc>{SITE_URL}/blog/category/{cat}</loc>"
                f"{category_lm}<priority>0.7</priority></url>"
            )
    # Series hubs — same nonempty rule as category hubs.
    published_slugs = {p.get("slug", "") for p in published}
    for sid, series in BLOG_SERIES.items():
        if any(s in published_slugs for s in series["slugs"]):
            rows.append(
                f"  <url><loc>{SITE_URL}/blog/series/{sid}</loc>"
                f"<priority>0.7</priority></url>"
            )
    for post in published:
        try:
            slug = post.get("slug")
            if not slug:
                continue
            lastmod = _sitemap_date(post)
            lastmod_tag = f"<lastmod>{lastmod}</lastmod>" if lastmod else ""
            # Google image sitemap: surface the post thumbnail for Image search.
            image_abs = _absolute_url(post.get("thumbnail_url"))
            image_tag = (
                f"<image:image><image:loc>{html.escape(image_abs)}</image:loc></image:image>"
                if image_abs
                else ""
            )
            rows.append(
                f"  <url><loc>{SITE_URL}/blog/{html.escape(slug)}</loc>"
                f"{lastmod_tag}<priority>0.7</priority>{image_tag}</url>"
            )
            if post.get("index_deep_view") and (post.get("deep_content") or "").strip():
                rows.append(
                    f"  <url><loc>{SITE_URL}/blog/{html.escape(slug)}?view=deep</loc>"
                    f"{lastmod_tag}<priority>0.7</priority>{image_tag}</url>"
                )
        except Exception:  # noqa: BLE001 - one bad post must not 500 the sitemap
            logger.warning("Skipping post in sitemap due to error", exc_info=True)
            continue

    body = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
        ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n'
        + "\n".join(rows)
        + "\n</urlset>"
    )
    return Response(
        content=body,
        media_type="application/xml",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.api_route("/feed.xml", methods=["GET", "HEAD"])
async def feed() -> Response:
    """Return an RSS 2.0 feed of the 30 newest published posts."""
    with _posts_lock:
        posts = _load_posts()

    published = [p for p in posts if p.get("published")]
    published = _sort_posts_by_publication(published)

    items = []
    for post in published[:30]:
        slug = post.get("slug", "")
        link = f"{SITE_URL}/blog/{slug}"
        pub_date = format_datetime(_parse_dt(post.get("created_at", "")))
        cat_label = BLOG_CATEGORIES.get(_category_of(post), ("", ""))[0]
        category_tag = f"      <category>{html.escape(cat_label)}</category>\n" if cat_label else ""
        items.append(
            "    <item>\n"
            f"      <title>{html.escape(post.get('title', ''))}</title>\n"
            f"      <link>{html.escape(link)}</link>\n"
            f'      <guid isPermaLink="true">{html.escape(link)}</guid>\n'
            f"      <pubDate>{pub_date}</pubDate>\n"
            f"{category_tag}"
            f"      <description><![CDATA[{post.get('excerpt', '')}]]></description>\n"
            "    </item>"
        )

    last_build = (
        format_datetime(_parse_dt(published[0].get("created_at", ""))) if published else ""
    )
    last_build_tag = f"    <lastBuildDate>{last_build}</lastBuildDate>\n" if last_build else ""
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n'
        "  <channel>\n"
        "    <title>Jiphyeonjeon Blog</title>\n"
        f"    <link>{SITE_URL}/blog</link>\n"
        f'    <atom:link href="{SITE_URL}/feed.xml" rel="self" type="application/rss+xml"/>\n'
        f"    <description>{html.escape(BLOG_DESCRIPTION)}</description>\n"
        "    <language>ko</language>\n"
        f"{last_build_tag}"
        + "\n".join(items)
        + "\n  </channel>\n</rss>"
    )
    return Response(
        content=body,
        media_type="application/rss+xml",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.api_route("/llms.txt", methods=["GET", "HEAD"])
async def llms_txt() -> Response:
    """Return an llmstxt.org-format guide to the site for AI engines."""
    with _posts_lock:
        posts = _load_posts()

    published = [p for p in posts if p.get("published")]
    published = _sort_posts_by_publication(published)

    def _blog_line(post: dict) -> str:
        title = post.get("title", "")
        excerpt = post.get("excerpt", "")
        slug = post.get("slug", "")
        date = _format_date(post)
        return f"- [{title}]({SITE_URL}/blog/{slug}) ({date}): {excerpt}"

    # Group the blog list and the category-hub links by category (non-empty only).
    cat_sections: list[str] = []
    key_page_cats: list[str] = []
    for cat, (label, _desc) in BLOG_CATEGORIES.items():
        cat_posts = [p for p in published if _category_of(p) == cat and p.get("slug")]
        if not cat_posts:
            continue
        key_page_cats.append(
            f"- [{label}]({SITE_URL}/blog/category/{cat}): {label.lower()} posts"
        )
        lines = "\n".join(_blog_line(p) for p in cat_posts)
        cat_sections.append(f"### {label}\n{lines}")

    blog_section = "\n\n".join(cat_sections)
    key_pages = "\n".join(
        [
            f"- [Home]({SITE_URL}/): ask about papers in a conversation; answers cite "
            "their sources, and sample answers are open without sign-in",
            f"- [About Jiphyeonjeon — English]({SITE_URL}/introduce/): conversational paper "
            "search, numbered citations, fast and full review with claim verification, "
            "and the Claude extension",
            f"- [집현전 소개 — 한국어]({SITE_URL}/ko/introduce/): 대화형 논문 검색, "
            "번호 인용, 빠른·정밀 리뷰(주장 검증), Claude 확장",
            f"- [Blog]({SITE_URL}/blog): research notes and write-ups",
            *key_page_cats,
        ]
    )

    # Series hubs (pillar pages) — derived from BLOG_SERIES so new series are
    # picked up automatically. Each line names the hub, its size, and the
    # recommended reading order so answer engines can cite the collection.
    published_slugs = {p.get("slug") for p in published}
    series_lines: list[str] = []
    for series_id, series in BLOG_SERIES.items():
        live_slugs = [s for s in series["slugs"] if s in published_slugs]
        if not live_slugs:
            continue
        series_lines.append(
            f"- [{series['title']}]({SITE_URL}/blog/series/{series_id}) "
            f"({len(live_slugs)} posts, in recommended reading order): "
            f"{series['description']}"
        )
    series_section = "\n".join(series_lines)

    body = (
        "# 집현전 (Jiphyeonjeon)\n"
        "\n"
        f"> {LLMS_DESCRIPTION}\n"
        "\n"
        "## About\n"
        "Jiphyeonjeon (집현전) is an AI-powered academic paper search and "
        "multi-agent deep-review web app for researchers. It is a modern software "
        "tool and is unrelated to the 15th-century Joseon-dynasty royal institute "
        "(Hall of Worthies) of the same name.\n"
        "Source: https://github.com/KimJiSeong1994/PaperReview\n"
        f"Video explainers of the reviewed papers (Korean): {YOUTUBE_CHANNEL_URL}\n"
        "\n"
        "## Capabilities\n"
        "- Conversational paper research: ask in plain language; each conversation is "
        "saved\n"
        "- Paper search across sources including arXiv, Google Scholar, OpenAlex, DBLP, "
        "Connected Papers and KCI, depending on the query and availability\n"
        "- Numbered citations, a full result list and a graph of available relationships\n"
        "- PDF highlights on request when paper text is available\n"
        "- Fast reviews summarize papers. Full reviews also check claims against the source "
        "and report verified, partially verified, unverified or contradicted claims.\n"
        "- Sample answers and public paper reviews readable without sign-in\n"
        "- Study curriculum builder and citation graph explorer\n"
        "\n"
        "## Review methodology\n"
        "Jiphyeonjeon searches broadly, reviews papers side by side, and checks important "
        "interpretations against source passages before presenting follow-up reading. "
        f"See the product explanation in [English]({SITE_URL}/introduce/) or "
        f"[한국어]({SITE_URL}/ko/introduce/), and the "
        f"[public CausalRAG2 evidence example]({SITE_URL}/blog/"
        "causalrag2-hugrag-hierarchical-causal-gating).\n"
        "\n"
        "## Claude access\n"
        "The public product explanation and published paper reviews are readable without "
        "sign-in. Jiphyeonjeon Agent is a separate, optional open-source extension that "
        "lets Claude users invoke paper search, review, bookmark, and curriculum features "
        "inside a Claude conversation.\n"
        f"- [Claude extension overview]({SITE_URL}/introduce/#claude)\n"
        "- [Jiphyeonjeon Agent source](https://github.com/KimJiSeong1994/"
        "jiphyeonjeon-agent)\n"
        "\n"
        "## Key pages\n"
        f"{key_pages}\n"
        "\n"
        "## Series\n"
        f"{series_section}\n"
        "\n"
        "## Blog\n"
        f"{blog_section}\n"
        "\n"
        "## Optional\n"
        f"- [RSS feed]({SITE_URL}/feed.xml)\n"
        f"- [Sitemap]({SITE_URL}/sitemap.xml)\n"
        f"- [Full blog text index]({SITE_URL}/llms-full.txt)\n"
        "- Any single post as markdown: request its /blog/{slug} URL with "
        "`Accept: text/markdown`\n"
    )
    return Response(
        content=body,
        media_type="text/plain; charset=utf-8",
        headers={
            "Cache-Control": "public, max-age=3600",
            "X-Robots-Tag": "noindex",
        },
    )


_HEADING_RE = re.compile(r"^(#{1,5}) ")
_THEMATIC_BREAK_RE = re.compile(r"^\s*-{3,}\s*$")


def _demote_headings_and_rules(markdown: str) -> str:
    """Demote ATX headings one level and rewrite ``---`` breaks as ``***``.

    In llms-full.txt each post's title is the only ``#`` heading and ``---``
    is the only post separator, so a naive chunker can split the corpus at
    post boundaries and keep every chunk attributable to its canonical URL.
    Body headings therefore move down one level (capped at ``######``) and
    in-body thematic breaks become ``***``. Fenced code blocks are untouched.
    """
    out: list[str] = []
    in_fence = False
    for line in markdown.split("\n"):
        stripped = line.lstrip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            out.append(line)
            continue
        if not in_fence:
            if _HEADING_RE.match(line):
                line = "#" + line
            elif _THEMATIC_BREAK_RE.match(line):
                line = "***"
        out.append(line)
    return "\n".join(out)


def _post_markdown(post: dict, canonical: str) -> str:
    """Return one post as markdown: ``# title``, metadata list, demoted body."""
    tags = ", ".join(str(t) for t in post.get("tags", []))
    return "\n".join(
        [
            f"# {post.get('title', '')}",
            "",
            f"- Canonical: {canonical}",
            f"- Date: {_format_date(post)}",
            f"- Category: {_category_of(post)}",
            f"- Tags: {tags}",
            f"- Excerpt: {post.get('excerpt', '')}",
            *(
                f"- Video: {v['title']} — {_video_url(v)}"
                for v in valid_post_videos(post.get("videos"))
            ),
            "",
            _demote_headings_and_rules(
                _normalize_blog_markdown(post.get("content", "")).strip()
            ),
        ]
    )


@router.api_route("/llms-full.txt", methods=["GET", "HEAD"])
async def llms_full_txt() -> Response:
    """Return the complete markdown body of every published blog post.

    ``/blog/{slug}`` remains the canonical indexable HTML page. This text feed is
    an auxiliary discovery/retrieval surface for AI search crawlers and internal
    retrieval systems that prefer a compact plaintext corpus. Drafts and deleted
    posts are excluded so unpublished content never leaks into search indexes.
    Each post is one ``# {title}`` section separated by ``---`` lines; body
    headings are demoted so those two markers stay unambiguous chunk
    boundaries (see ``_demote_headings_and_rules``).
    """
    with _posts_lock:
        posts = _load_posts()

    published = [p for p in posts if p.get("published") and p.get("slug")]
    published = _sort_posts_by_publication(published)

    sections: list[str] = [
        "# Jiphyeonjeon published blog full-text index",
        "",
        (
            "Canonical HTML pages live under /blog/{slug}; this file mirrors only "
            "published post text to help search and AI retrieval systems discover "
            "the complete article bodies."
        ),
    ]
    for post in published:
        canonical = f"{SITE_URL}/blog/{post.get('slug', '')}"
        sections.append("\n".join(["", "---", "", _post_markdown(post, canonical)]))

    body = "\n".join(sections).rstrip() + "\n"
    return Response(
        content=body,
        media_type="text/plain; charset=utf-8",
        headers={
            "Cache-Control": "public, max-age=3600",
            "X-Robots-Tag": "noindex",
        },
    )
