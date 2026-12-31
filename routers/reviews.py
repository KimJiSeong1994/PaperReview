"""
Deep review endpoints:
  POST /api/deep-review
  GET  /api/deep-review/status/{session_id}
  GET  /api/deep-review/report/{session_id}
  POST /api/deep-review/visualize/{session_id}
"""

import asyncio
import hashlib
import json
import logging
import os
import time
from contextlib import contextmanager, nullcontext
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import Response

from src.utils.openai_responses_compat import create_chat_completion
from src.utils.llm_usage import record_llm_usage
from src.analytics.mcp_context import record_job_started, record_job_finished
from app.DeepAgent.skillopt_policy import (
    resolve_skillopt_deep_review_prompt_block,
)
from app.DeepAgent.poster import (
    PosterApplicationService,
    PosterServiceError,
    inject_poster_csp,
    sanitize_poster_markup,
)
from app.DeepAgent.poster.resource_policy import (
    POSTER_PDF_CONCURRENCY,
    POSTER_PDF_HTML_MAX_CHARS,
    POSTER_PDF_TIMEOUT_SECONDS,
)
from app.DeepAgent.poster.result_contract import (
    CODE_ACTIVE_JOB,
    CODE_INPUT_INVALID,
    CODE_PDF_RENDER_FAILED,
    CODE_SESSION_UNAVAILABLE,
    public_error_detail,
)
from app.DeepAgent.utils.poster_exporter import render_poster_pdf

from .deps import (
    DEFAULT_RESEARCH_MODEL,
    DEFAULT_TOOL_MODEL,
    limiter,
    review_sessions,
    review_sessions_lock,
    get_current_user,
    get_optional_user,
    get_openai_client,
)


from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.storage import (
    _get_user_db,
    load_persisted_review_session,
    persist_review_session,
)
from src.storage.bookmark_db import bookmark_belongs_to_account
from src.storage.user_db import AccountLifecycleError
from src.recommendation_attribution import attribute_recommendation_outcome


@contextmanager
def _account_guard(principal: AuthenticatedPrincipal):
    try:
        with _get_user_db().account_guard(
            principal.username, principal.account_incarnation
        ) as account:
            yield account
    except AccountLifecycleError:
        raise HTTPException(status_code=401, detail="Account deleted or disabled")


def _require_session_owner(session, principal, account) -> None:
    """Use the same authoritative ownership boundary as bookmark attachment."""
    if not bookmark_belongs_to_account(
        session,
        username=principal.username,
        account_incarnation=principal.account_incarnation,
        legacy_event_cutoff=account["legacy_event_cutoff"],
    ):
        raise HTTPException(status_code=404, detail="Session not found")


def _session_for_request(session_id: str) -> Dict[str, Any]:
    """Return a runtime or lazily restored durable review session."""
    with review_sessions_lock:
        session = review_sessions.get(session_id)
    if session is None:
        session = load_persisted_review_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    return session


def _update_review_session(session_id: str, **changes: Any) -> Dict[str, Any] | None:
    with review_sessions_lock:
        session = review_sessions.get(session_id)
        if session is None:
            return None
        session.update(changes, updated_at=datetime.now().isoformat())
        snapshot = dict(session)
    persist_review_session(session_id, snapshot)
    return snapshot


def resolve_owned_completed_review(
    session_id: str, principal: AuthenticatedPrincipal
) -> Dict[str, Any]:
    """Resolve exactly one completed owner-bound review for grounded chat."""
    session = _session_for_request(session_id)
    with _account_guard(principal) as account:
        _require_session_owner(session, principal, account)
    if session.get("status") != "completed" or not session.get("report_available"):
        raise HTTPException(status_code=404, detail="Completed review not found")
    reports = sorted(
        (Path(session["workspace_path"]) / "reports").glob("*.md"),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    if not reports:
        raise HTTPException(status_code=404, detail="Completed review not found")
    papers = session.get("papers_data") if isinstance(session.get("papers_data"), list) else []
    title = next((paper.get("title") for paper in papers if isinstance(paper, dict) and paper.get("title")), None)
    return {
        "id": session_id,
        "title": str(title or "딥리뷰"),
        "report_markdown": reports[0].read_text(encoding="utf-8"),
        "papers": papers,
    }


logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["reviews"])
_poster_service = PosterApplicationService()
_poster_pdf_semaphore = asyncio.Semaphore(POSTER_PDF_CONCURRENCY)

# ── Cache-stable system prompts ────────────────────────────────────────
# Kept as module-level immutable strings so OpenAI automatic prompt caching
# (and the local split-key cache) can reuse them across calls. Do not
# interpolate runtime values (paper count, dates, titles) into these
# constants — those belong in the user message.

FAST_REVIEW_SYSTEM_PROMPT = (
    "당신은 Nature, Science 등 최상위 저널의 리뷰어이자, "
    "해당 분야에서 20년 이상 핵심 연구를 수행해온 석학 교수입니다. "
    "단순한 논문 요약이 아닌, 비판적 사고와 학제간 통찰을 바탕으로 "
    "논문의 본질적 기여와 한계를 꿰뚫는 심층 분석을 수행합니다. "
    "모든 주장에는 구체적 근거를 제시하고, 숨겨진 가정과 잠재적 한계까지 도출합니다. "
    "체계적이고 상세한 한글 문헌 리뷰 보고서를 작성합니다."
)

# Cache-stable leading part of the fast-review user message. Per-call values
# (policy block, paper count, date, papers) are appended AFTER it so OpenAI
# automatic prompt caching can reuse this prefix across reviews.
FAST_REVIEW_USER_PREFIX = """다음 논문들을 단순히 요약하는 것이 아니라, **비판적으로 분석하고 학술적 통찰을 도출**하여
박사과정 학생 및 연구자들이 연구 방향 설정에 직접 활용할 수 있는 수준의 심층 문헌 고찰 보고서를 작성해주세요.

**분석 철학**:
- 표면적 요약이 아닌, 각 논문의 **핵심 아이디어의 본질**을 꿰뚫는 분석
- "무엇을 했는가"보다 "왜 이 접근이 효과적인가/비효과적인가"에 초점
- 논문들을 종합했을 때 비로소 보이는 **메타 수준의 패턴과 통찰** 도출
- 모호한 표현("~할 수 있다", "중요하다") 대신 **구체적 근거와 논리적 추론** 사용

## 분석 품질 기준 (반드시 준수)

1. 모든 주장에는 **논문의 구체적 내용을 근거**로 제시할 것
2. "일반적으로", "보통" 같은 일반론 사용 금지 - **해당 논문만의 고유한 분석**만 작성
3. 방법론 설명 시 **알고리즘의 핵심 작동 원리**를 기술적으로 서술할 것
4. 실험 결과는 반드시 **수치 데이터**와 함께 제시할 것
5. 한계점 분석 시 저자가 명시하지 않은 **숨겨진 가정과 잠재적 문제**도 도출할 것
6. 각 논문 분석은 **최소 800자 이상** 깊이 있게 작성할 것

---

# 체계적 문헌 고찰: 선정 연구 논문의 심층 분석

---

**리뷰 날짜**: [아래 '리뷰 메타데이터'의 리뷰 날짜]
**분석 논문 수**: [아래 '리뷰 메타데이터'의 분석 논문 수]편
**리뷰 방법론**: AI 기반 심층 연구 분석 시스템 (비판적 분석 프레임워크)

---

## 초록 (Abstract)

[400-600자로 작성. 단순 요약이 아닌 분석적 초록:]
- 분석 대상 논문들이 다루는 **공통 연구 질문**과 그 학술적 중요성
- 각 논문이 이 질문에 대해 제시하는 **서로 다른 접근법**과 그 차이의 본질
- 논문들을 종합했을 때 드러나는 **핵심 연구 트렌드와 패러다임 전환**
- 본 리뷰가 해당 분야 연구자에게 제공하는 **고유한 학술적 가치**

**키워드**: [논문들의 핵심 개념을 관통하는 키워드 7-10개]

---

## 1. 서론

### 1.1 연구 배경 및 학술적 맥락
[500자 이상. 깊이 있는 맥락 분석:]
- 이 연구 분야가 현재 직면한 **근본적인 도전과 미해결 문제**
- 최근 5년간 이 분야에서 일어난 **패러다임 변화**와 그 동인
- 분석 대상 논문들이 이 큰 그림 속에서 차지하는 **위치와 의미**
- 기존 연구의 한계 중 이 논문들이 구체적으로 **어떤 간극을 메우고 있는지**

### 1.2 본 리뷰의 목적과 차별점
[단순 요약을 넘어서는 본 리뷰의 고유 가치를 4-5가지로 서술]

### 1.3 분석 프레임워크
| 분석 차원 | 핵심 질문 | 평가 관점 |
|-----------|----------|----------|
| 문제 정의 | 이 문제가 왜 중요하며, 어떤 실질적 영향을 미치는가? | 참신성, 실용성, 학술적 의의 |
| 방법론적 혁신 | 기존 방법 대비 무엇이 근본적으로 다른가? | 기술적 차별성, 이론적 근거 |
| 실험적 엄밀성 | 실험 설계가 주장을 충분히 뒷받침하는가? | 데이터셋 적절성, 베이스라인 공정성, 재현성 |
| 이론적 깊이 | 왜 이 방법이 작동하는지 설명할 수 있는가? | 이론적 분석, 수렴성, 일반화 가능성 |
| 실질적 영향 | 이 연구가 실제 문제 해결에 얼마나 기여하는가? | 응용 가능성, 확장성, 실무 적용 |

---

## 2. 개별 논문 심층 분석

[**각 논문에 대해 아래 형식으로 최소 800자 이상, 비판적 시각으로 분석:**]

### 2.N [논문 제목]

**기본 정보**
- **저자**: [저자명]
- **발표**: [연도/학회/저널]

**연구 문제의 본질 분석**
[단순한 문제 기술이 아닌, 이 문제가 중요한 이유를 학술적 맥락에서 깊이 있게 분석.
이 문제를 해결하면 어떤 파급 효과가 있는지, 기존에 왜 해결되지 못했는지를 3-5문장으로 서술]

**핵심 방법론 및 기술적 혁신**
[알고리즘의 핵심 작동 원리를 기술적으로 설명. 단순히 "X 기법을 사용했다"가 아닌:
- 이 방법이 **왜** 이 문제에 적합한지 (이론적 근거)
- 기존 방법과 **구체적으로 어떤 점**이 다른지 (기술적 차별점)
- 핵심 알고리즘의 **작동 메커니즘** (입력->처리->출력 흐름)
- 계산 복잡도나 확장성 측면의 특성]

**주요 기여 (이론적 vs 실용적 구분)**
- 이론적 기여: [새로운 프레임워크, 수학적 증명, 분석적 통찰 등]
- 실용적 기여: [도구 개발, 성능 향상, 새로운 응용 등]

**실험 결과의 비판적 검토**
[주요 결과를 수치와 함께 서술하되, 다음도 포함:
- 실험 설계의 **강점과 약점** (데이터셋 선택의 적절성, 베이스라인 비교의 공정성)
- 보고된 성능 향상이 **통계적으로 유의미한지** 여부
- 실험에서 **빠져 있는 비교/분석** (있었다면 더 설득력 있었을 실험)]

**숨겨진 가정과 한계**
[저자가 명시적으로 언급하지 않은 부분 포함:
- 방법론의 **암묵적 가정** (데이터 분포, 계산 자원 등)
- **일반화 가능성**의 한계 (특정 도메인/규모에만 적용 가능한가?)
- **재현성** 관련 우려 (구현 세부사항 충분히 공개되었는가?)
- 향후 해결해야 할 **핵심 과제**]

---

## 3. 교차 분석 및 비교

### 3.1 연구 패러다임 분류
| 논문 | 연구 유형 | 핵심 접근법 | 데이터 | 평가 지표 | 성숙도 |
|------|----------|-----------|--------|----------|--------|
[각 논문의 연구 패러다임(실증적/이론적/설계과학적)과 접근법 성숙도(초기 탐색/발전/성숙) 분류]

### 3.2 방법론적 상보성과 모순점
[논문들의 방법론이 서로 어떻게 보완할 수 있는지, 상충되는 주장이나 결과가 있는지 분석:
- **상보적 관계**: A의 강점이 B의 약점을 보완하는 구체적 사례
- **모순되는 결과/주장**: 같은 문제에 대해 다른 결론을 내리는 경우와 그 원인 분석
- **방법론적 수렴**: 서로 다른 접근이 공통적으로 가리키는 방향]

### 3.3 기여도 비교 매트릭스
| 기여 유형 | 해당 논문 | 구체적 기여 내용 | 영향력 평가 |
|----------|----------|----------------|-----------|
| 이론적 프레임워크 제시 | | | |
| 알고리즘/모델 혁신 | | | |
| 대규모 실험적 검증 | | | |
| 실용적 도구/시스템 | | | |
| 새로운 연구 방향 개척 | | | |

---

## 4. 핵심 통찰 및 연구 시사점

### 4.1 메타 수준의 핵심 통찰 (Cross-Paper Insights)
[개별 논문 분석만으로는 보이지 않는, 논문들을 종합했을 때 비로소 발견되는 패턴과 통찰 5-7개.
각 통찰에 대해 근거가 되는 논문을 명시하고, 왜 이것이 중요한 발견인지 설명]

1. [통찰 1: 구체적 설명 + 근거 논문]
2. [통찰 2: 구체적 설명 + 근거 논문]
...

### 4.2 연구 공백 분석 (Research Gaps)
[이 논문들이 다루지 못하고 있는 중요한 연구 질문을 식별하고,
왜 이 질문들이 중요한지, 해결하기 위해 어떤 접근이 필요한지 구체적으로 서술]

### 4.3 기술 융합 가능성 (Cross-Pollination Opportunities)
[서로 다른 논문의 기법을 결합했을 때 기대되는 시너지 효과를 구체적으로 제시:
- 논문 A의 X 기법 + 논문 B의 Y 기법 = 예상되는 개선점
- 이 융합이 해결할 수 있는 현재의 한계점]

### 4.4 실무 적용 시나리오
[각 연구 결과의 산업/실무 적용 가능성을 구체적으로 평가:
- 어떤 산업/분야에서 활용 가능한가?
- 실용화까지 해결해야 할 기술적 과제는?
- 예상되는 비즈니스 임팩트]

---

## 5. 연구 동향 및 미래 전망

### 5.1 현재 연구 트렌드 분석
[논문들에서 발견되는 연구 동향을 다차원적으로 분석:]
- **기술적 트렌드**: 어떤 기술이 부상하고, 어떤 기술이 쇠퇴하고 있는가?
- **방법론적 트렌드**: 연구 방법론은 어떻게 진화하고 있는가?
- **데이터/벤치마크 트렌드**: 평가 기준과 데이터셋은 어떻게 변화하고 있는가?

### 5.2 향후 5년 연구 전망
[현재 트렌드를 바탕으로 한 미래 연구 방향 예측 5-7개.
각 방향에 대해 왜 그 방향이 유망한지, 어떤 선행 조건이 필요한지 구체적으로 서술]

### 5.3 연구자를 위한 실행 가능한 제언
[이 분야에 진입하려는 연구자에게 제공하는 구체적이고 실행 가능한 연구 제언:
- 가장 유망한 연구 주제 3가지와 그 이유
- 피해야 할 함정과 주의사항
- 필수적으로 읽어야 할 핵심 참고문헌]

---

## 6. 결론

### 6.1 주요 발견 요약
[본 리뷰의 핵심 발견을 5-7개 bullet point로 압축 정리]

### 6.2 본 리뷰의 한계
[본 리뷰의 한계점과 향후 보완 방향을 솔직하게 서술]

---

## 참고문헌

[분석된 모든 논문을 학술 인용 형식(APA)으로 정리]

---

*본 체계적 문헌 고찰은 AI 기반 심층 연구 분석 시스템에 의해 생성되었습니다.*

---

**최종 점검 (반드시 확인):**
- 모든 분석에 **구체적 근거**가 제시되었는가? (일반론 사용 금지)
- 각 논문의 **고유한 특성**이 드러나는가? (복사-붙여넣기식 분석 금지)
- **방법론의 작동 원리**가 기술적으로 설명되었는가?
- **숨겨진 가정과 한계**가 비판적으로 분석되었는가?
- **교차 논문 통찰**이 개별 분석을 넘어서는 새로운 가치를 제공하는가?
- **수치 데이터**가 충분히 인용되었는가?"""

DEEP_REVIEW_SYSTEM_PROMPT = (
    "당신은 해당 분야의 선임 연구 교수입니다. "
    "체계적이고 심층적인 한글 문헌 리뷰 보고서를 작성합니다."
)

_SESSION_TTL_SECONDS = 86400  # 24 hours
_last_cleanup = 0.0


def _cleanup_expired_sessions():
    """Evict old cache entries while preserving durable review metadata."""
    global _last_cleanup
    now = time.time()
    if now - _last_cleanup < 600:  # Only run every 10 minutes
        return
    _last_cleanup = now
    expired = []
    with review_sessions_lock:
        for sid, session in review_sessions.items():
            created = session.get("created_at", "")
            if created:
                try:
                    created_dt = datetime.fromisoformat(created)
                    age = (datetime.now() - created_dt).total_seconds()
                    if age > _SESSION_TTL_SECONDS:
                        expired.append(sid)
                except (ValueError, TypeError):
                    pass
        for sid in expired:
            session = review_sessions[sid]
            if session.get("status") in {"initialized", "processing", "analyzing"}:
                session.update(
                    status="interrupted",
                    progress="검토 작업이 중단되었습니다.",
                    error="Review interrupted before completion",
                    updated_at=datetime.now().isoformat(),
                )
            persist_review_session(sid, session)
            del review_sessions[sid]
    if expired:
        logger.info("Cleaned up %d expired review sessions", len(expired))


# ── LLM safety helpers ────────────────────────────────────────────────
#
# Per `.claude/rules/python-style.md` ("LLM 호출 시 반드시 에러 핸들링 및 빈
# 응답 체크"), every OpenAI completion response must be validated before
# dereferencing `.choices[0].message.content`. The OpenAI SDK can return
# `content=None` on policy filter, truncation, or empty model output;
# downstream `len(content)` / JSON parsing would then raise a cryptic
# `TypeError` that the outer `except` flattens into a useless error string.
#
# The retry predicate and PII-safe username hashing below are referenced
# by both F-05 (`run_fast_review`) and F-06 (`_generate_review_report_content`).

# Transient errors that should be retried in the fast-review retry loop.
# Lowercased substrings matched against ``str(exception).lower()``.
_RETRYABLE_ERROR_TOKENS = ("timeout", "rate_limit", "empty llm content")


def _without_sdk_retries(client: Any) -> Any:
    """App-level loops own retries; SDK retries would multiply full prompt re-sends."""
    if type(client).__module__.startswith("unittest.mock"):
        return client
    with_options = getattr(client, "with_options", None)
    return with_options(max_retries=0) if callable(with_options) else client


def _safe_llm_content(response: Any) -> str:
    """Extract chat-completion text, raising ``ValueError`` on empty content.

    Raises
    ------
    ValueError
        If the response has no choices, no message, ``content is None``,
        or only whitespace. The error message is exactly
        ``"empty LLM content"`` so the retry predicate can match on it.
    """
    try:
        content = response.choices[0].message.content
    except (AttributeError, IndexError, TypeError) as exc:
        raise ValueError("empty LLM content") from exc

    if content is None or not str(content).strip():
        raise ValueError("empty LLM content")

    return str(content).strip()


def _user_hash(username: Optional[str]) -> str:
    """PII-safe 12-char sha256 prefix of ``username`` for log correlation.

    Mirrors the pattern in ``routers/deps/user_deletion._hash_prefix`` so
    failure logs remain greppable across modules without leaking raw
    account identifiers. ``None`` / empty username maps to the stable
    sentinel ``"anon"``.
    """
    if not username:
        return "anon"
    return hashlib.sha256(username.encode("utf-8")).hexdigest()[:12]


# ── Pydantic models ───────────────────────────────────────────────────


class DeepReviewRequest(BaseModel):
    paper_ids: List[str]
    papers: Optional[List[Dict[str, Any]]] = None
    num_researchers: Optional[int] = 3
    model: Optional[str] = None
    fast_mode: Optional[bool] = True


class VerificationStats(BaseModel):
    total_claims: int = 0
    verifiable_claims: int = 0
    verified: int = 0
    partially_verified: int = 0
    unverified: int = 0
    contradicted: int = 0
    verification_rate: float = 0.0
    verified_rate: float = 0.0
    verification_methods: Dict[str, int] = Field(default_factory=dict)


class ReviewStatusResponse(BaseModel):
    session_id: str
    status: str
    progress: Optional[str] = None
    report_available: bool = False
    error: Optional[str] = None
    verification_stats: Optional[VerificationStats] = None
    # "enabled" / "disabled" / "invalid_config", or None when the review path
    # never reached the policy gate. Lets operators tell a deliberately
    # disabled policy from one silently rejected by bad configuration.
    skillopt_policy_reason: Optional[str] = None


# ── Helper functions ───────────────────────────────────────────────────


def _enrich_papers_with_abstracts(
    papers_data: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Fetch abstracts from arXiv for papers that lack them (batch mode)."""
    try:
        import arxiv
    except ImportError:
        logger.warning("arxiv package not available for abstract enrichment")
        return papers_data

    # Collect papers needing enrichment
    needs_abstract: Dict[str, int] = {}  # clean_arxiv_id -> index in enriched
    enriched = [dict(p) for p in papers_data]  # shallow copy all

    for i, paper in enumerate(enriched):
        if not (paper.get("abstract") or paper.get("summary")):
            aid = paper.get("arxiv_id")
            if aid:
                clean_id = aid.split("/")[-1] if "/" in aid else aid
                clean_id = clean_id.split("v")[0]  # Remove version suffix
                needs_abstract[clean_id] = i

    if not needs_abstract:
        return enriched

    logger.info("Fetching %d arXiv abstracts in batch...", len(needs_abstract))

    try:
        client = arxiv.Client(page_size=100, delay_seconds=3.5, num_retries=3)
        search = arxiv.Search(id_list=list(needs_abstract.keys()))

        for result in client.results(search):
            # Match result back to paper
            result_id = (
                result.entry_id.split("/abs/")[-1].split("v")[0]
                if result.entry_id
                else ""
            )
            if not result_id:
                result_id = (
                    result.get_short_id().split("v")[0]
                    if hasattr(result, "get_short_id")
                    else ""
                )

            idx = needs_abstract.get(result_id)
            if idx is not None:
                enriched[idx]["abstract"] = result.summary
                if not enriched[idx].get("categories") and result.categories:
                    enriched[idx]["categories"] = list(result.categories)
                if result.pdf_url:
                    enriched[idx]["pdf_url"] = result.pdf_url
                logger.info("Enriched: %s", enriched[idx].get("title", "?")[:60])
    except Exception as e:
        logger.warning("Batch arXiv abstract fetch failed: %s", e)

    return enriched


def _load_skillopt_deep_review_prompt_block() -> tuple[str, str]:
    """Load optional DeepReview SkillOpt prompt guidance for live review paths.

    The gate is runtime-safe: absent env returns an empty block, and invalid
    enabled config logs a warning while preserving baseline behavior. The
    returned reason distinguishes those two cases, which the empty block alone
    cannot.
    """
    return resolve_skillopt_deep_review_prompt_block(logger)


def run_fast_review(
    session_id: str,
    paper_ids: List[str],
    model: str,
    workspace: Any,
    papers_data: Optional[List[Dict[str, Any]]] = None,
) -> dict:
    """
    Fast Mode: single LLM call to quickly analyse all papers.
    5-10x faster than Deep Mode.
    """
    from app.DeepAgent.tools.paper_loader import load_papers_from_ids

    logger.info("[Fast Review] Starting: %s papers", len(paper_ids))

    if papers_data is not None:
        papers = papers_data
        logger.info("[Fast Review] %s papers (from frontend)", len(papers))
    else:
        papers = load_papers_from_ids(paper_ids)
        logger.info("[Fast Review] %s papers loaded (ID search)", len(papers))

    if not papers:
        return {"status": "failed", "error": "Cannot load papers"}

    deep_research_model = model or DEFAULT_RESEARCH_MODEL
    logger.info("[Fast Review] Deep Research model: %s", deep_research_model)
    client = get_openai_client()

    papers_text = []
    for i, paper in enumerate(papers, 1):
        title = paper.get("title", f"Paper {i}") or f"Paper {i}"
        abstract = paper.get("abstract") or paper.get("summary") or "No abstract"
        authors = paper.get("authors", [])
        year = paper.get("year") or paper.get("published") or "N/A"

        if authors:
            if isinstance(authors[0], dict):
                author_names = [a.get("name", str(a)) for a in authors[:5]]
            else:
                author_names = [str(a) for a in authors[:5]]
            author_str = ", ".join(author_names)
            if len(authors) > 5:
                author_str += f" et al. ({len(authors) - 5} more)"
        else:
            author_str = "Unknown"

        if not isinstance(abstract, str):
            abstract = str(abstract) if abstract else "No abstract"

        categories = paper.get("categories", [])
        keywords = paper.get("keywords", [])
        citations = paper.get("citations")
        doi = paper.get("doi", "")
        url = paper.get("url", "") or paper.get("pdf_url", "")
        venue = (
            paper.get("venue") or paper.get("journal") or paper.get("journal_ref", "")
        )
        full_text = paper.get("full_text", "")

        cat_str = ", ".join(categories[:5]) if categories else ""
        kw_str = ", ".join(keywords[:8]) if keywords else ""

        paper_entry = f"""
### Paper {i}: {title}
- **Authors**: {author_str}
- **Published**: {year}"""

        if venue:
            paper_entry += f"\n- **Venue**: {venue}"
        if cat_str:
            paper_entry += f"\n- **Categories**: {cat_str}"
        if kw_str:
            paper_entry += f"\n- **Keywords**: {kw_str}"
        if citations is not None and citations > 0:
            paper_entry += f"\n- **Citations**: {citations}"
        if doi:
            paper_entry += f"\n- **DOI**: {doi}"
        if url:
            paper_entry += f"\n- **URL**: {url}"

        paper_entry += f"\n- **Abstract**: {abstract[:3000]}"

        if full_text and len(full_text) > 500:
            paper_entry += f"\n- **Full text excerpt**: {full_text[:5000]}"

        papers_text.append(paper_entry)

    combined_papers = "\n".join(papers_text)
    skillopt_policy_block, skillopt_policy_reason = (
        _load_skillopt_deep_review_prompt_block()
    )
    with review_sessions_lock:
        if session_id in review_sessions:
            review_sessions[session_id]["skillopt_policy_reason"] = (
                skillopt_policy_reason
            )

    prompt = FAST_REVIEW_USER_PREFIX + f"""

---

## 리뷰 메타데이터
- **리뷰 날짜**: {datetime.now().strftime("%Y년 %m월 %d일")} (보고서 머리말의 **리뷰 날짜**에 그대로 기입)
- **분석 논문 수**: {len(papers)}편 (보고서 머리말의 **분석 논문 수**에 그대로 기입){skillopt_policy_block}

## 분석 대상 논문들:
{combined_papers}
"""

    try:
        logger.info("[Fast Review] LLM analysing...")

        with review_sessions_lock:
            if session_id in review_sessions:
                review_sessions[session_id]["progress"] = (
                    "AI is analysing the papers..."
                )

        # Scale timeout with number of papers (min 180s, +60s per paper, max 600s)
        api_timeout = min(600, max(180, 60 * len(papers)))
        logger.info(
            "[Fast Review] API timeout: %ds for %d papers", api_timeout, len(papers)
        )

        messages = [
            {"role": "system", "content": FAST_REVIEW_SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ]

        # F-05: retry on transient errors — timeout, rate_limit, AND empty
        # content (which previously slipped through and raised a cryptic
        # TypeError inside the success branch). Linear backoff (2s, 4s)
        # keeps the blast radius small without importing a retry library.
        max_retries = 3
        response = None
        report_content: Optional[str] = None
        last_err: Optional[Exception] = None
        for attempt in range(1, max_retries + 1):
            try:
                response = create_chat_completion(
                    _without_sdk_retries(client),
                    model=deep_research_model,
                    messages=messages,
                    temperature=0.4,
                    max_tokens=20000,
                    timeout=api_timeout,
                )
                report_content = _safe_llm_content(response)
                break
            except Exception as retry_err:
                last_err = retry_err
                err_str = str(retry_err).lower()
                is_retryable = any(tok in err_str for tok in _RETRYABLE_ERROR_TOKENS)
                if is_retryable and attempt < max_retries:
                    backoff = 2 * attempt  # 2s, 4s
                    logger.warning(
                        "[Fast Review] Attempt %d failed (%s); retrying in %ds",
                        attempt,
                        retry_err.__class__.__name__,
                        backoff,
                    )
                    with review_sessions_lock:
                        if session_id in review_sessions:
                            review_sessions[session_id]["progress"] = (
                                f"Retrying analysis (attempt {attempt + 1})..."
                            )
                    time.sleep(backoff)
                else:
                    raise

        if report_content is None:
            # Defensive: loop exhausted without raising. Should not happen
            # because the else-branch above re-raises, but keeps mypy /
            # static analysers happy and guarantees we never fall through
            # into `len(None)`.
            raise ValueError(
                f"empty LLM content after {max_retries} attempts: {last_err}"
            )

        logger.info("[Fast Review] Usage: %s", response.usage)
        record_llm_usage(
            "fast_review", deep_research_model, response.usage,
            papers=len(papers), attempt=attempt,
        )

        logger.info("[Fast Review] Analysis done! (%s chars)", len(report_content))

        reports_dir = Path(workspace.session_path) / "reports"
        reports_dir.mkdir(parents=True, exist_ok=True)

        report_filename = f"final_review_{datetime.now().strftime('%Y%m%d_%H%M%S')}.md"
        report_path = reports_dir / report_filename
        report_path.write_text(report_content, encoding="utf-8")
        logger.info("[Review] Report saved to: %s", report_path)

        analyses = []
        for paper in papers:
            analyses.append(
                {
                    "title": paper.get("title", "Unknown"),
                    "analysis": "Fast mode analysis included in report",
                    "metadata": {
                        "authors": paper.get("authors", []),
                        "year": paper.get("year", "N/A"),
                    },
                }
            )

        try:
            workspace.save_researcher_analysis(
                researcher_id="fast_mode",
                paper_id="all",
                analysis={"papers": len(papers), "mode": "fast"},
            )
        except Exception:
            pass

        return {
            "status": "completed",
            "papers_reviewed": len(papers),
            "workspace_path": str(workspace.session_path),
            "summary": {"mode": "fast", "papers": len(papers), "analyses": analyses},
        }

    except Exception as e:
        # F-05: PII-safe username hash on failure logs so an operator can
        # correlate with metadata.json / status endpoint without leaking
        # raw account identifiers.
        with review_sessions_lock:
            uname = (
                review_sessions[session_id].get("username")
                if session_id in review_sessions
                else None
            )
        logger.exception(
            "Fast Review error (session=%s, user=%s): %s",
            session_id,
            _user_hash(uname),
            e,
        )
        return {"status": "failed", "error": str(e)}


def _generate_review_report_content(
    workspace: Any, result: dict, paper_ids: List[str]
) -> str:
    """
    Generate a Korean academic research-style deep report using LLM.
    """

    # Tier 3: prefer the analyses carried in the agent ``result``; fall back to
    # reading the workspace directly. Both ultimately resolve to
    # ``WorkspaceManager.load_all_analyses()``, but threading the data through
    # the return value makes the flow explicit/testable and decouples this
    # helper from the workspace object's exact method surface.
    analyses: list = []
    if isinstance(result, dict) and result.get("analyses"):
        analyses = result["analyses"]
    else:
        try:
            # Tier 1 (root-cause fix): the real ``WorkspaceManager`` exposes
            # ``load_all_analyses`` — NOT ``get_all_analyses`` (which only
            # exists as a LangChain @tool name in deep_review_agent.py). The
            # previous ``hasattr(... "get_all_analyses")`` guard silently masked
            # the missing method as ``[]``, producing the "No analysis data"
            # report whenever fast_mode is False.
            analyses = workspace.load_all_analyses()
        except Exception:
            logger.exception("[Deep Review] load_all_analyses() failed")
            analyses = []

    # Tier 1 (fail-loud): an empty analysis set must NOT degrade into a hollow
    # "No analysis data" report that the caller still marks "completed". Raise
    # so run_deep_review_background's F-06 block fails the session instead.
    if not analyses:
        raise ValueError(
            "연구원 분석 데이터가 비어 있습니다 — deep review가 분석을 생성/저장하지 "
            f"못했습니다 (paper_ids={paper_ids})."
        )

    num_papers = len(paper_ids)
    current_date = datetime.now().strftime("%Y년 %m월 %d일")

    analyses_summary = []
    for i, entry in enumerate(analyses, 1):
        if not isinstance(entry, dict):
            continue

        # Tier 2 (format fix): unwrap the persisted envelope written by
        # ``WorkspaceManager.save_researcher_analysis`` —
        #   {researcher_id, paper_id, analysis, analyzed_at}
        # The flat title/analysis/metadata the old code read live (if at all)
        # inside the inner ``analysis`` payload, mirroring deep_review_agent.py
        # which consumes analyses via ``a.get('analysis', {})``. We also tolerate
        # an already-flat record (analysis is a string) for forward safety.
        maybe_inner = entry.get("analysis")
        inner = maybe_inner if isinstance(maybe_inner, dict) else entry

        title = inner.get("title") or entry.get("paper_id") or f"Paper {i}"
        content = inner.get("analysis") or inner.get("summary") or inner
        metadata = inner.get("metadata") or entry.get("metadata") or {}

        summary = f"### Paper {i}: {title}\n"
        if isinstance(metadata, dict) and metadata:
            authors = metadata.get("authors", [])
            year = metadata.get("year", "Unknown")
            if authors:
                if isinstance(authors[0], dict):
                    author_names = [a.get("name", str(a)) for a in authors[:3]]
                else:
                    author_names = authors[:3]
                author_str = ", ".join(author_names)
                if len(authors) > 3:
                    author_str += " et al."
                summary += f"- Authors: {author_str}\n"
            summary += f"- Year: {year}\n"

        if isinstance(content, str) and content:
            summary += f"- Analysis: {content[:3000]}\n"
        elif isinstance(content, (dict, list)):
            summary += f"- Analysis: {json.dumps(content, ensure_ascii=False)[:3000]}\n"

        analyses_summary.append(summary)

    # Tier 1 (fail-loud): if every entry was unusable, fail rather than emit the
    # "No analysis data" placeholder into the prompt.
    if not analyses_summary:
        raise ValueError(
            "분석 데이터를 리포트용으로 변환하지 못했습니다 — 모든 분석 항목이 "
            f"예상 형식과 다릅니다 (entries={len(analyses)})."
        )

    combined_analyses = "\n\n".join(analyses_summary)

    prompt = f"""당신은 해당 분야의 선임 연구 교수입니다. 다음 {num_papers}편의 논문 분석 데이터를 바탕으로
한글로 체계적이고 심층적인 문헌 리뷰 보고서를 작성해주세요.

## 논문 분석 데이터:
{combined_analyses}

## 다음 형식으로 상세한 학술 리뷰 보고서를 작성해주세요:

# 체계적 문헌 고찰: 선정 연구 논문의 심층 분석

---

**리뷰 날짜**: {current_date}
**분석 논문 수**: {num_papers}편
**세션 ID**: `{workspace.session_id}`

---

## 초록 (Abstract)
[분석한 논문들의 전체적인 요약과 핵심 발견을 200-300자로 작성. 실제 논문 내용을 반영해야 함]

**키워드**: [논문들에서 추출한 실제 키워드 5-7개]

---

## 1. 서론
### 1.1 연구 배경 및 동기
[분석된 논문들의 연구 분야에 대한 배경 설명. 구체적인 연구 주제와 왜 중요한지 설명]

### 1.2 본 리뷰의 목적
[이 논문들을 리뷰하는 구체적인 목적 4가지]

### 1.3 범위 및 선정 기준
[선정된 논문들의 공통 주제와 선정 이유]

---

## 2. 연구 방법론
### 2.1 분석 프레임워크
[사용된 분석 방법론 설명]

### 2.2 분석 차원
[각 논문을 어떤 관점에서 분석했는지 표로 정리]

---

## 3. 상세 문헌 분석

[각 논문에 대해 다음 형식으로 상세 분석 작성:]

### 3.N [논문 제목]
**저자**: [저자명]
**발표 연도**: [연도]

#### 연구 배경 및 문제 정의
[논문이 해결하고자 하는 문제와 동기]

#### 핵심 기여
[논문의 주요 기여점 3-5개 - 구체적으로]

#### 연구 방법론
[사용된 기술적 방법과 접근법]

#### 주요 실험 결과
[핵심 실험 결과와 성능 수치]

#### 강점
[논문의 주요 강점 3-4개]

#### 한계점 및 개선 방향
[논문의 한계와 향후 개선 방향]

#### 학술적 영향력
[이 논문이 분야에 미친/미칠 영향]

---

## 4. 비교 분석
### 4.1 방법론적 비교
[논문들의 방법론을 비교 분석 - 실제 내용 기반]

### 4.2 기여 패턴
[논문들의 기여 유형을 표로 정리]

| 논문 | 주요 기여 유형 | 구체적 기여 |
|------|---------------|------------|
[각 논문별 기여 정리]

### 4.3 강점 및 한계점 종합
[모든 논문의 공통 강점과 한계점 분석]

---

## 5. 논의
### 5.1 핵심 통찰
[분석을 통해 얻은 중요한 통찰 3-5개 - 구체적으로]

### 5.2 연구 동향
[논문들에서 발견된 연구 트렌드]

### 5.3 연구 공백
[발견된 연구 공백과 미래 연구 기회]

---

## 6. 결론 및 향후 연구 방향
### 6.1 발견 요약
[주요 발견 사항 종합]

### 6.2 향후 연구를 위한 제언
[구체적인 향후 연구 방향 5개]

### 6.3 본 리뷰의 한계
[이 리뷰의 한계점]

---

## 참고문헌
[분석된 논문 목록을 학술 형식으로 정리]

---

## 부록: 리뷰 메타데이터
- **리뷰 생성 일시**: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}
- **세션 ID**: {workspace.session_id}
- **분석 시스템**: 멀티 에이전트 심층 연구 시스템
- **분석된 논문 수**: {num_papers}편

---

*본 체계적 문헌 고찰은 심층 에이전트 연구 리뷰 시스템에 의해 생성되었습니다.*

---

**중요**:
- 각 섹션을 실제 논문 내용을 바탕으로 구체적이고 상세하게 작성해주세요.
- 일반적인 문구가 아닌, 분석된 논문의 실제 내용을 반영해야 합니다.
- 각 논문의 고유한 특성과 기여를 명확히 구분해서 작성해주세요.
- 학술 논문 수준의 깊이와 전문성을 유지해주세요."""

    # F-06: DO NOT silently swallow LLM failures into a fallback template.
    # Previously, any LLM exception fell through to _generate_fallback_report
    # while the caller still marked the session "completed" with
    # report_available=True — the client saw a success with a generic
    # hard-coded template body and no degradation signal. Now we re-raise;
    # the background caller catches, marks the session failed with an
    # informative error, and leaves any partial output untouched.
    deep_research_model = DEFAULT_RESEARCH_MODEL
    logger.info(
        "[Deep Review] Generating report with LLM... (model: %s)", deep_research_model
    )

    client = get_openai_client()
    response = create_chat_completion(
        _without_sdk_retries(client),
        model=deep_research_model,
        messages=[
            {"role": "system", "content": DEEP_REVIEW_SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
        temperature=0.3,
        max_tokens=16000,
        timeout=120,
    )
    report_content = _safe_llm_content(response)
    logger.info("[Deep Review] Usage: %s", response.usage)
    record_llm_usage(
        "deep_report", deep_research_model, response.usage, papers=len(analyses)
    )
    logger.info("[Deep Review] Report generated! (%s chars)", len(report_content))
    return report_content


def _generate_fallback_report(
    workspace: Any,
    result: dict,
    paper_ids: List[str],
    analyses: list,
    num_papers: int,
    current_date: str,
) -> str:
    """Fallback template report when LLM fails."""
    report = []

    report.append("# Systematic Literature Review: In-Depth Analysis")
    report.append("")
    report.append("---")
    report.append("")
    report.append(f"**Review Date**: {current_date}")
    report.append(f"**Papers Analysed**: {num_papers}")
    report.append(f"**Session ID**: `{workspace.session_id}`")
    report.append("")
    report.append("---")
    report.append("")

    report.append("## Analysed Papers")
    report.append("")

    if analyses:
        for i, analysis in enumerate(analyses, 1):
            if isinstance(analysis, dict):
                title = analysis.get("title", f"Paper {i}")
                content = analysis.get("analysis", "")

                report.append(f"### {i}. {title}")
                report.append("")

                if isinstance(content, str) and content:
                    report.append(content[:5000])
                elif isinstance(content, dict):
                    report.append(
                        json.dumps(content, indent=2, ensure_ascii=False)[:5000]
                    )

                report.append("")
                report.append("---")
                report.append("")
    else:
        for i, paper_id in enumerate(paper_ids, 1):
            report.append(f"[{i}] Paper ID: {paper_id}")

    report.append("")
    report.append(
        "*A fallback template was used due to an error during report generation.*"
    )

    return "\n".join(report)


def _fetch_full_text(paper: Dict[str, Any]) -> str:
    """Full text from the paper's PDF (pdf_url or arXiv id) via the allowed-URL download; '' if unavailable."""
    url = paper.get("pdf_url") or (
        f"https://arxiv.org/pdf/{str(paper['arxiv_id']).split('v')[0]}" if paper.get("arxiv_id") else ""
    )
    if not url:
        return ""
    from app.assistant.tools import _download_pdf, has_word_spaces, pdf_bytes_to_text

    try:
        text = pdf_bytes_to_text(_download_pdf(url), include_tables=True)
    except Exception as exc:
        logger.warning("[Deep Review] Full text unavailable for verification: %s", type(exc).__name__)
        return ""
    return text if has_word_spaces(text) else ""


def _claims_source_markdown(papers: List[Dict[str, Any]], paper_ids: List[str], analyses: List[Dict[str, Any]]) -> str:
    """'### Paper N: Title' sections from the researchers' analyses — the shape the claim extractor parses."""
    by_id = {a.get("paper_id"): a for a in analyses}
    parts = []
    for i, paper in enumerate(papers):
        entry = by_id.get(paper_ids[i] if i < len(paper_ids) else None) or (analyses[i] if i < len(analyses) else {})
        body = (entry.get("analysis") or {}).get("analysis", "")
        parts.append(f"### Paper {i + 1}: {paper.get('title', 'Untitled')}\n\n"
                     f"{body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)}")
    return "\n\n".join(parts)


def _verify_deep_review(
    session_id: str, workspace: Any, paper_ids: List[str], papers_data: Optional[List[Dict[str, Any]]]
) -> Dict[str, Any]:
    """Claim extraction + evidence linking for a full (non-fast) review; {} when it cannot run.

    DeepReviewAgent has no verification step of its own, so this runs the
    orchestrator's verify_report_claims on the researchers' analyses, with the
    papers' full text when their PDF can be fetched (abstract otherwise).
    """
    if not papers_data:
        return {}
    papers = [dict(p) for p in papers_data]
    for paper in papers:
        if not paper.get("full_text"):
            paper["full_text"] = _fetch_full_text(paper)
    with_text = sum(1 for p in papers if p["full_text"])
    _update_review_session(
        session_id,
        progress=(
            "Verifying claims against the paper text..." if with_text
            else "Verifying claims against abstracts (PDF full text unavailable)..."
        ),
    )
    try:
        from app.DeepAgent.review_orchestrator import verify_report_claims

        analyses = workspace.load_all_analyses()
        return verify_report_claims(_claims_source_markdown(papers, paper_ids, analyses), papers, analyses, workspace)
    except Exception:
        logger.exception("[Deep Review] Claim verification failed for session %s", session_id)
        return {}


def run_deep_review_background(
    session_id: str,
    paper_ids: List[str],
    papers_data: Optional[List[Dict[str, Any]]],
    num_researchers: int,
    model: str,
    workspace: Any,
    fast_mode: bool = True,
    mcp_measurement: tuple[dict[str, Any], float] | None = None,
    owner_principal: AuthenticatedPrincipal | None = None,
):
    """Background task to run deep review."""
    final_session = failed_session = None
    try:
        logger.info("[Deep Review] Starting session %s", session_id)
        logger.info(
            "[Deep Review] Papers: %s, Mode: %s",
            len(paper_ids),
            "Fast" if fast_mode else "Deep",
        )
        logger.info(
            "[Deep Review] Direct papers data: %s papers",
            len(papers_data) if papers_data else 0,
        )

        _update_review_session(
            session_id,
            status="analyzing",
            progress=(
                "Analysing papers..."
                if fast_mode
                else "Researchers analyzing papers with deepagents..."
            ),
        )

        # Enrich papers lacking abstracts (e.g. curriculum papers with arxiv_id)
        if papers_data:
            with review_sessions_lock:
                if session_id in review_sessions:
                    review_sessions[session_id]["progress"] = (
                        "Fetching paper abstracts..."
                    )
            papers_data = _enrich_papers_with_abstracts(papers_data)

        if fast_mode:
            result = run_fast_review(
                session_id, paper_ids, model, workspace, papers_data
            )
        else:
            from app.DeepAgent.deep_review_agent import DeepReviewAgent

            agent = DeepReviewAgent(
                model=model or DEFAULT_TOOL_MODEL,
                num_researchers=num_researchers,
                workspace=workspace,
            )
            result = agent.review_papers(
                paper_ids=paper_ids, verbose=True, papers_data=papers_data
            )

        workspace_path = result.get("workspace_path", str(workspace.session_path))

        report_generation_error: Optional[Exception] = None
        if not fast_mode:
            try:
                reports_dir = Path(workspace_path) / "reports"
                reports_dir.mkdir(parents=True, exist_ok=True)

                report_content = _generate_review_report_content(
                    workspace, result, paper_ids
                )

                report_filename = (
                    f"final_review_{datetime.now().strftime('%Y%m%d_%H%M%S')}.md"
                )
                report_path = reports_dir / report_filename
                report_path.write_text(report_content, encoding="utf-8")
                logger.info("[Review] Report saved to: %s", report_path)
            except Exception as report_error:
                # F-06: report-generation LLM failure is now LOUD.
                # Previously the except above only WARNED and the block
                # below still marked the session "completed" — client saw
                # success with a silent fallback-template body. We capture
                # the error here and fail the session in the status block,
                # leaving any existing partial output (researcher analyses
                # written elsewhere on disk) untouched.
                report_generation_error = report_error
                with review_sessions_lock:
                    uname = (
                        review_sessions[session_id].get("username")
                        if session_id in review_sessions
                        else None
                    )
                logger.exception(
                    "[Deep Review] Report generation failed for session %s (user=%s): %s",
                    session_id,
                    _user_hash(uname),
                    report_error,
                )

        if not fast_mode and report_generation_error is None and result.get("status") == "completed":
            result["verification"] = _verify_deep_review(session_id, workspace, paper_ids, papers_data)

        with review_sessions_lock:
            if session_id in review_sessions:
                # F-06: if report generation raised, fail loudly rather
                # than falsely reporting "completed" to the client. The
                # research phase's own artefacts on disk are preserved;
                # only the status / report_available flags are cleared.
                if report_generation_error is not None:
                    review_sessions[session_id]["status"] = "failed"
                    review_sessions[session_id]["report_available"] = False
                    review_sessions[session_id]["error"] = (
                        f"Report generation failed: {report_generation_error}"
                    )
                elif result["status"] == "completed":
                    review_sessions[session_id]["status"] = "completed"
                    review_sessions[session_id]["progress"] = "Review completed"
                    review_sessions[session_id]["report_available"] = True
                    review_sessions[session_id]["workspace_path"] = workspace_path
                    review_sessions[session_id]["num_papers"] = result.get(
                        "papers_reviewed", len(paper_ids)
                    )
                    if papers_data:
                        review_sessions[session_id]["papers_data"] = papers_data

                    # Persist the owner captured at dispatch together with the final
                    # verification stats in the single atomic snapshot below.
                    if owner_principal is not None:
                        review_sessions[session_id].update(
                            username=owner_principal.username,
                            account_incarnation=owner_principal.account_incarnation,
                        )

                    # 검증 통계 저장
                    v_result = result.get("verification", {})
                    v_stats = v_result.get("statistics", {})
                    if v_stats.get("total_claims", 0) > 0:
                        review_sessions[session_id]["verification_stats"] = {
                            "total_claims": v_stats.get("total_claims", 0),
                            "verifiable_claims": v_stats.get("verifiable_claims", 0),
                            "verified": v_stats.get("verified", 0),
                            "partially_verified": v_stats.get("partially_verified", 0),
                            "unverified": v_stats.get("unverified", 0),
                            "contradicted": v_stats.get("contradicted", 0),
                            "verification_rate": v_stats.get("verification_rate", 0.0),
                            "verified_rate": v_stats.get("verified_rate", 0.0),
                            "verification_methods": v_stats.get("verification_methods", {}),
                        }
                else:
                    review_sessions[session_id]["status"] = "failed"
                    review_sessions[session_id]["error"] = result.get(
                        "error", "Unknown error"
                    )
                if review_sessions[session_id].get("status") == "completed":
                    review_sessions[session_id]["completed_at"] = datetime.now().isoformat()
                final_session = dict(review_sessions[session_id])

        if final_session is not None:
            persist_review_session(session_id, final_session)

        logger.info(
            "[Deep Review] Session %s completed: %s", session_id, result["status"]
        )

    except Exception as e:
        logger.exception("[Deep Review] Session %s failed: %s", session_id, e)
        with review_sessions_lock:
            if session_id in review_sessions:
                review_sessions[session_id]["status"] = "failed"
                review_sessions[session_id]["error"] = str(e)
                failed_session = dict(review_sessions[session_id])
        if failed_session is not None:
            persist_review_session(session_id, failed_session)
    finally:
        with review_sessions_lock:
            outcome = review_sessions.get(session_id, {}).get("status")
        status = {"completed": "succeeded", "failed": "failed"}.get(outcome, "unknown")
        record_job_finished(mcp_measurement, "deep_review", session_id, status)


# ── Endpoints ──────────────────────────────────────────────────────────


# Strong references for reviews scheduled outside a request's BackgroundTasks.
_scheduled_reviews: set = set()


async def start_review_session(
    papers: Optional[List[Dict[str, Any]]],
    paper_ids: List[str],
    principal: Optional[AuthenticatedPrincipal],
    *,
    fast_mode: Optional[bool] = True,
    num_researchers: Optional[int] = 3,
    model: Optional[str] = None,
    schedule: Optional[Callable[..., Any]] = None,
) -> str:
    """Create a principal-stamped review session and schedule the background review.

    ``schedule(fn, **kwargs)`` defaults to a task running *fn* in anyio's worker
    pool (as BackgroundTasks does), not the default executor that routing and
    streaming threads share; the HTTP route passes ``BackgroundTasks.add_task``.
    Raises 401 (HTTPException) when the principal's account is gone.
    """
    from app.DeepAgent.workspace_manager import WorkspaceManager

    _cleanup_expired_sessions()
    workspace = WorkspaceManager()
    session_id = workspace.session_id

    with (
        _account_guard(principal) if principal is not None else nullcontext(),
        review_sessions_lock,
    ):
        review_sessions[session_id] = {
            "status": "processing",
            "paper_ids": paper_ids,
            "papers_data": papers,
            "num_papers": len(paper_ids),
            "workspace_path": str(workspace.session_path),
            "created_at": datetime.now().isoformat(),
            "username": principal.username if principal is not None else None,
            "account_incarnation": principal.account_incarnation
            if principal is not None
            else None,
            "mode": "fast" if fast_mode else "full",
            "model": model,
            "num_researchers": num_researchers,
            "report_available": False,
        }
        initial_session = dict(review_sessions[session_id])

    persist_review_session(session_id, initial_session)

    mcp_measurement = await record_job_started("deep_review", session_id)
    kwargs = dict(
        session_id=session_id,
        paper_ids=paper_ids,
        papers_data=papers,
        num_researchers=num_researchers,
        model=model,
        workspace=workspace,
        fast_mode=fast_mode,
        mcp_measurement=mcp_measurement,
        owner_principal=principal,
    )
    if schedule is not None:
        schedule(run_deep_review_background, **kwargs)
    else:
        task = asyncio.create_task(run_in_threadpool(run_deep_review_background, **kwargs))
        _scheduled_reviews.add(task)
        task.add_done_callback(_scheduled_reviews.discard)
    return session_id


@router.post("/deep-review")
@limiter.limit("5/minute")
async def start_deep_review(
    request: Request,
    review_request: DeepReviewRequest,
    background_tasks: BackgroundTasks,
    username: str | None = Depends(get_optional_user),
):
    """Start deep paper review. Runs in background and returns session_id immediately."""
    principal = getattr(request.state, "authenticated_principal", None)
    if username is None:
        principal = None

    try:
        logger.info(
            "[Deep Review] Starting with %s papers", len(review_request.paper_ids)
        )
        session_id = await start_review_session(
            review_request.papers,
            review_request.paper_ids,
            principal,
            fast_mode=review_request.fast_mode,
            num_researchers=review_request.num_researchers,
            model=review_request.model,
            schedule=background_tasks.add_task,
        )

        attribution = [{"status": "not_attributed", "reason": "anonymous"}]
        if principal is not None:
            attribution = [
                {"status": "not_attributed", "reason": "missing_paper_metadata"}
            ]
            if review_request.papers:
                try:
                    authority = _get_user_db()
                    events_db = Path(
                        os.getenv(
                            "EVENTS_DB_PATH",
                            str(Path(os.getenv("DATA_DIR", "data")) / "events.db"),
                        )
                    )
                    attribution = [
                        attribute_recommendation_outcome(
                            authority=authority,
                            events_db=events_db,
                            username=principal.username,
                            account_incarnation=principal.account_incarnation,
                            paper=paper,
                            kind="review_start",
                            outcome_id=session_id,
                        )
                        for paper in review_request.papers
                    ]
                except Exception:
                    logger.warning(
                        "Recommendation review-start attribution unavailable"
                    )
                    attribution = [
                        {"status": "unavailable", "reason": "attribution_unavailable"}
                    ]

        return {
            "success": True,
            "session_id": session_id,
            "status": "processing",
            "message": f"Deep review started for {len(review_request.paper_ids)} papers",
            "status_url": f"/api/deep-review/status/{session_id}",
            "recommendation_attribution": attribution,
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("[Deep Review] ERROR: %s", e)
        raise HTTPException(status_code=500, detail=f"Failed to start review: {str(e)}")


@router.post("/deep-review/retry/{session_id}")
@limiter.limit("5/minute")
async def retry_deep_review(
    request: Request,
    session_id: str,
    background_tasks: BackgroundTasks,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Explicitly start a replacement for a failed/interrupted owned review."""
    session = _session_for_request(session_id)
    with _account_guard(principal) as account:
        _require_session_owner(session, principal, account)
    if session.get("status") not in {"failed", "error", "interrupted", "cancelled"}:
        raise HTTPException(status_code=409, detail="Review is not retryable")
    papers = session.get("papers_data")
    paper_ids = session.get("paper_ids")
    if not isinstance(papers, list) or not papers or not isinstance(paper_ids, list) or not paper_ids:
        raise HTTPException(status_code=409, detail="Review inputs are unavailable")
    replacement = await start_review_session(
        papers,
        [str(value) for value in paper_ids],
        principal,
        fast_mode=session.get("mode") != "full",
        num_researchers=int(session.get("num_researchers") or 3),
        model=session.get("model"),
        schedule=background_tasks.add_task,
    )
    return {"success": True, "session_id": replacement, "status": "processing"}


@router.get("/deep-review/status/{session_id}")
async def get_review_status(
    session_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
) -> ReviewStatusResponse:
    """Get status of a deep review session."""
    session = _session_for_request(session_id)
    with _account_guard(principal) as account:
        _require_session_owner(session, principal, account)

        v_raw = session.get("verification_stats")
        v_stats = VerificationStats(**v_raw) if v_raw else None

        return ReviewStatusResponse(
            session_id=session_id,
            status=session["status"],
            progress=session.get("progress"),
            report_available=session.get("report_available", False),
            error=session.get("error"),
            verification_stats=v_stats,
            skillopt_policy_reason=session.get("skillopt_policy_reason"),
        )


@router.get("/deep-review/report/{session_id}")
async def get_review_report(
    session_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Get the generated review report."""
    session = _session_for_request(session_id)
    with _account_guard(principal) as account:
        _require_session_owner(session, principal, account)

        if session["status"] != "completed":
            raise HTTPException(
                status_code=400,
                detail=f"Review not completed yet (status: {session['status']})",
            )

        workspace_path = Path(session["workspace_path"])
        reports_dir = workspace_path / "reports"

        if not reports_dir.exists():
            raise HTTPException(status_code=404, detail="Reports directory not found")

        md_files = sorted(
            reports_dir.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True
        )

        if not md_files:
            raise HTTPException(status_code=404, detail="Report not found")

        with open(md_files[0], "r", encoding="utf-8") as f:
            report_content = f.read()

        json_files = sorted(
            reports_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True
        )
        json_result = None
        if json_files:
            try:
                with open(json_files[0], "r", encoding="utf-8") as f:
                    json_result = json.load(f)
            except Exception:
                pass

        return {
            "session_id": session_id,
            "report_markdown": report_content,
            "report_json": json_result,
            "num_papers": session.get("num_papers", 0),
            "created_at": session.get("created_at"),
            "verification_stats": session.get("verification_stats"),
            "papers": session.get("papers_data") or [],
            "mode": session.get("mode"),
        }


@router.get("/deep-review/verification/{session_id}")
async def get_verification_detail(
    session_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Get detailed verification results (claims, evidence, cross-references)."""
    session = _session_for_request(session_id)
    with _account_guard(principal) as account:
        _require_session_owner(session, principal, account)

        if session["status"] != "completed":
            raise HTTPException(
                status_code=400,
                detail=f"Review not completed yet (status: {session['status']})",
            )

        workspace_path = Path(session["workspace_path"])

    verifications_dir = workspace_path / "verifications"
    if not verifications_dir.exists():
        return {
            "session_id": session_id,
            "claims": [],
            "cross_references": [],
            "consensus": [],
            "verification_stats": session.get("verification_stats"),
        }

    # Load claims
    claims_data = []
    claim_files = sorted(
        verifications_dir.glob("claims_*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if claim_files:
        try:
            with open(claim_files[0], "r", encoding="utf-8") as f:
                data = json.load(f)
                claims_data = data.get("claims", [])
        except Exception as e:
            logger.warning("Failed to load claims: %s", e)
    # Sessions saved before per-claim results were persisted lack these fields.
    # Imported here: a module-level import cycles through routers.schemas and
    # silently disables the claim extractor's strict schema.
    from app.DeepAgent.tools.fact_verification import VERIFICATION_FIELDS

    claims_data = [
        {**dict.fromkeys(VERIFICATION_FIELDS), **claim} for claim in claims_data if isinstance(claim, dict)
    ]

    # Load cross-references and consensus
    crossrefs_data = []
    consensus_data = []
    xref_files = sorted(
        verifications_dir.glob("crossrefs_*.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if xref_files:
        try:
            with open(xref_files[0], "r", encoding="utf-8") as f:
                data = json.load(f)
                crossrefs_data = data.get("cross_references", [])
                consensus_data = data.get("consensus", [])
        except Exception as e:
            logger.warning("Failed to load cross-references: %s", e)

    return {
        "session_id": session_id,
        "claims": claims_data,
        "cross_references": crossrefs_data,
        "consensus": consensus_data,
        "verification_stats": session.get("verification_stats"),
    }


@router.post("/deep-review/visualize/{session_id}")
@limiter.limit("3/minute")
async def generate_poster_visualization(
    request: Request,
    session_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Generate a conference poster from the deep research report."""
    del request
    try:
        logger.info(
            "[Poster API] Starting poster generation for session: %s", session_id
        )

        with _account_guard(principal) as account, review_sessions_lock:
            if session_id not in review_sessions:
                logger.error("[Poster API] Session not found: %s", session_id)
                raise HTTPException(
                    status_code=404,
                    detail={
                        "poster_status": "failed",
                        "status": "failed",
                        "success": False,
                        "error_code": CODE_SESSION_UNAVAILABLE,
                        "retryable": False,
                    },
                )

            session = review_sessions[session_id]
            _require_session_owner(session, principal, account)

            logger.info("[Poster API] Session found: status=%s", session.get("status"))

            if session["status"] != "completed":
                logger.error(
                    "[Poster API] Review not completed: status=%s",
                    session.get("status"),
                )
                raise HTTPException(status_code=400, detail="Review not completed yet")

            workspace_path = Path(session["workspace_path"])
            logger.info("[Poster API] Workspace path: %s", workspace_path)

        reports_dir = workspace_path / "reports"
        md_files = sorted(
            reports_dir.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True
        )

        if not md_files:
            logger.error("[Poster API] No report files found in: %s", reports_dir)
            raise HTTPException(status_code=404, detail="Report not found")

        logger.info("[Poster API] Found %s report file(s)", len(md_files))
        with open(md_files[0], "r", encoding="utf-8") as f:
            report_content = f.read()
        logger.info("[Poster API] Report content loaded: %s chars", len(report_content))

        poster_dir = workspace_path / "posters"
        num_papers = session.get("num_papers", 0)

        papers_data = None
        try:
            from app.DeepAgent.tools.paper_loader import load_papers_from_ids

            paper_ids = session.get("paper_ids", [])
            if paper_ids:
                papers_data = load_papers_from_ids(paper_ids)
                logger.info(
                    "[Poster API] Papers loaded (papers.json): %s",
                    len(papers_data) if papers_data else 0,
                )

            if not papers_data:
                papers_data = session.get("papers_data")
                if papers_data:
                    logger.info(
                        "[Poster API] Using session papers data: %s", len(papers_data)
                    )
        except Exception as e:
            logger.warning("[Poster API] Failed to load papers data: %s", e)
            papers_data = session.get("papers_data")

        logger.info(
            "[Poster API] Generating poster: num_papers=%s, output_dir=%s, papers_data=%s",
            num_papers,
            poster_dir,
            len(papers_data) if papers_data else 0,
        )

        def _agent_factory():
            from app.DeepAgent.agents import PosterGenerationAgent

            try:
                from app.DeepAgent.config.design_pattern_manager import (
                    get_design_pattern_manager,
                )

                pattern_manager = get_design_pattern_manager()
                logger.info("[Poster API] DesignPatternManager initialized")
            except Exception as e:
                logger.warning(
                    "[Poster API] Failed to initialize DesignPatternManager: %s", e
                )
                pattern_manager = None

            poster_agent = PosterGenerationAgent(
                design_pattern_manager=pattern_manager,
                enable_critic=True,
                max_critic_rounds=2,
            )
            logger.info(
                "[Poster API] PosterGenerationAgent initialized: llm=%s, critic=%s, api_key=%s",
                poster_agent.llm is not None,
                poster_agent.critic_agent is not None,
                bool(poster_agent.api_key),
            )
            return poster_agent

        try:
            result = await _poster_service.generate(
                report_content=report_content,
                num_papers=num_papers,
                agent_factory=_agent_factory,
                output_dir=poster_dir,
                papers_data=papers_data,
                session_id=session_id,
                provenance={"route": "deep-review/visualize"},
            )
            logger.info(
                "[Poster API] Poster generated: status=%s, success=%s, path=%s",
                result.get("status"),
                result.get("success", False),
                result.get("poster_path", "N/A"),
            )
        except PosterServiceError as e:
            raise HTTPException(
                status_code=e.status_code,
                detail=public_error_detail(e),
            ) from e
        except Exception as e:
            logger.exception("[Poster API] Failed to generate poster: %s", e)
            raise HTTPException(
                status_code=500, detail=f"Failed to generate poster: {str(e)}"
            )

        if not result.get("poster_html"):
            error_msg = result.get("error", "Poster HTML generation returned empty")
            logger.error("[Poster API] Empty poster HTML: %s", error_msg)
            raise HTTPException(status_code=500, detail=error_msg)

        return {
            **result,
            "success": result["success"],
            "session_id": session_id,
            "poster_html": result["poster_html"],
            "poster_path": result.get("poster_path", ""),
            "error": result.get("error", ""),
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("[Poster API] Unexpected error: %s", e)
        raise HTTPException(
            status_code=500, detail=f"Poster generation failed: {str(e)}"
        )


class DirectPosterRequest(BaseModel):
    """세션 없이 리포트 콘텐츠로 직접 포스터를 생성하는 요청."""

    report_content: str = Field(..., min_length=1, max_length=200_000)
    num_papers: int = Field(default=0, ge=0, le=50)


@router.post("/deep-review/visualize-direct")
@limiter.limit("3/minute")
async def generate_poster_direct(
    request: Request,
    body: DirectPosterRequest,
    username: str = Depends(get_current_user),
):
    """세션 없이 리포트 마크다운으로 직접 포스터를 생성한다.

    세션이 유실된 경우 프론트엔드가 reviewReport를 직접 전달하여 포스터를 생성할 수 있다.
    인증이 필요하다 — 익명 호출자가 LLM 자원을 소비하지 못하도록 차단 (F-01).
    """
    # Suppress unused-variable lint: we require auth but don't use username
    # directly here; auth acts as a rate-limit / resource-protection gate.
    del request, username
    try:
        logger.info(
            "[Poster Direct] Starting: %d chars, %d papers",
            len(body.report_content),
            body.num_papers,
        )

        def _agent_factory():
            from app.DeepAgent.agents import PosterGenerationAgent

            try:
                from app.DeepAgent.config.design_pattern_manager import (
                    get_design_pattern_manager,
                )

                pattern_manager = get_design_pattern_manager()
            except Exception:
                pattern_manager = None

            poster_agent = PosterGenerationAgent(
                design_pattern_manager=pattern_manager,
                enable_critic=True,
                max_critic_rounds=1,  # 직접 생성은 1라운드로 빠르게
            )
            logger.info(
                "[Poster Direct] Agent: llm=%s, api_key=%s",
                poster_agent.llm is not None,
                bool(poster_agent.api_key),
            )
            return poster_agent

        result = await _poster_service.generate(
            report_content=body.report_content,
            num_papers=body.num_papers,
            agent_factory=_agent_factory,
            session_id="",
            provenance={"route": "deep-review/visualize-direct"},
        )

        if not result.get("poster_html"):
            raise HTTPException(
                status_code=500, detail=result.get("error", "Empty poster")
            )

        return {
            **result,
            "success": result["success"],
            "session_id": "",
            "poster_html": result["poster_html"],
            "poster_path": "",
            "error": result.get("error", ""),
        }
    except PosterServiceError as e:
        raise HTTPException(
            status_code=e.status_code,
            detail=public_error_detail(e),
        ) from e
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("[Poster Direct] Failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


class PosterPdfRequest(BaseModel):
    """클라이언트가 보유한 포스터 HTML을 A3 PDF로 내보내는 요청."""

    poster_html: str = Field(..., min_length=1, max_length=POSTER_PDF_HTML_MAX_CHARS)


@router.post("/deep-review/poster-pdf")
@limiter.limit("3/minute")
async def export_poster_pdf(
    request: Request,
    body: PosterPdfRequest,
    username: str = Depends(get_current_user),
):
    """포스터 HTML을 A3 가로 PDF로 렌더해 스트리밍한다.

    포스터는 서버에 저장되지 않으므로 클라이언트가 가진 HTML이 유일본이다.
    그 바이트를 그대로 받아 sanitize한 뒤 렌더하고, 어느 HTML에서 나온
    PDF인지 sha256으로 묶어 응답한다. 서버 저장도 revision도 없다.
    """
    # 인증은 자원 보호 게이트로만 쓴다 (visualize-direct와 동일).
    del request, username

    sanitized = sanitize_poster_markup(body.poster_html)
    if not sanitized.strip():
        error = PosterServiceError(
            422,
            CODE_INPUT_INVALID,
            "Poster HTML had no renderable content after sanitization",
            retryable=False,
        )
        raise HTTPException(
            status_code=error.status_code, detail=public_error_detail(error)
        )

    # 클라이언트가 돌려보낸 HTML은 여기서 다시 sanitize되고, 그때 전달받았던
    # http-equiv가 떨어져 나간다. 다시 심지 않으면 PDF 경로만 정책 없이
    # 렌더되고, 아래 해시도 미리보기가 보고한 artifacts.html_sha256과 갈린다.
    sanitized = inject_poster_csp(sanitized)
    html_sha256 = hashlib.sha256(sanitized.encode("utf-8")).hexdigest()
    deadline = time.monotonic() + POSTER_PDF_TIMEOUT_SECONDS

    try:
        # Chromium은 무겁다. 생성 파이프라인과 별도 예산으로 묶는다.
        await asyncio.wait_for(_poster_pdf_semaphore.acquire(), timeout=0.1)
    except asyncio.TimeoutError as exc:
        error = PosterServiceError(
            429,
            CODE_ACTIVE_JOB,
            "Poster PDF export concurrency budget exhausted",
            retryable=True,
        )
        raise HTTPException(
            status_code=error.status_code, detail=public_error_detail(error)
        ) from exc

    try:
        loop = asyncio.get_running_loop()
        pdf_bytes = await loop.run_in_executor(
            None, partial(render_poster_pdf, sanitized, deadline=deadline)
        )
    except PosterServiceError as e:
        logger.warning("[Poster PDF] Export failed: %s (%s)", e.message, e.error_code)
        raise HTTPException(
            status_code=e.status_code, detail=public_error_detail(e)
        ) from e
    except Exception as e:
        logger.exception("[Poster PDF] Unexpected export failure: %s", e)
        error = PosterServiceError(
            500, CODE_PDF_RENDER_FAILED, "Poster PDF export failed", retryable=True
        )
        raise HTTPException(
            status_code=error.status_code, detail=public_error_detail(error)
        ) from e
    finally:
        _poster_pdf_semaphore.release()

    logger.info(
        "[Poster PDF] Exported %d bytes from html_sha256=%s",
        len(pdf_bytes),
        html_sha256,
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="poster-{html_sha256[:12]}.pdf"',
            # artifacts.html_sha256과 같은 값. 어느 HTML 바이트에서 나온
            # PDF인지 응답 자체에 묶어둔다.
            "X-Poster-Html-Sha256": html_sha256,
            "Cache-Control": "no-store",
        },
    )
