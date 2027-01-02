"""Private, revision-bound review proposals and local prediction re-evaluation."""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError
from starlette.exceptions import HTTPException as AnyHTTPException

from app.assistant.research_comparison import inspect_pair
from app.assistant.research_planner import evidence_locations, propose_design
from app.assistant.research_replay import MAX_FILE_BYTES, evaluate_replay
from src.storage.research_runs import Conflict
from .bookmarks import _account_guard
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db
from .project_workspace import CONFLICT, EvidenceKey, Experiment, Gain, _private, _render, _state
from .research_projects import Label, Principal


class PrivateAgentRoute(APIRoute):
    """Never reflect the submitted dataset in FastAPI's validation input."""
    detail = "요청 항목, 글 길이, 파일 크기와 숫자 형식을 확인하세요."

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request):
            try:
                return await handler(request)
            except RequestValidationError:
                return JSONResponse({"detail": self.detail}, status_code=422,
                                    headers={"Cache-Control": "private, no-store"})
            except AnyHTTPException as exc:  # the rate limiter's 429 is not FastAPI's subclass
                exc.headers = {**(exc.headers or {}), "Cache-Control": "private, no-store"}
                raise

        return handle


router = APIRouter(prefix="/research-projects/{project_id}/workspace/agent", tags=["research-projects"],
                   route_class=PrivateAgentRoute)


class Versioned(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=0, le=2**53 - 1)


class ReviewRequest(Versioned):
    source_keys: list[EvidenceKey] = Field(min_length=2, max_length=2)
    goal: str = Field(min_length=1, max_length=500)
    direction: Literal["", "higher", "lower"] = ""
    minimum_gain: Gain = ""
    repetitions: int = Field(ge=1, le=30, default=3)
    use_ai: StrictBool = False


class ReplayRequest(Versioned):
    baseline: Label
    candidate: Label
    reference: str = Field(min_length=1, max_length=MAX_FILE_BYTES)
    predictions: str = Field(min_length=1, max_length=MAX_FILE_BYTES)
    minimum_gain: Gain
    max_null_drop: Gain
    max_latency_increase: Gain


class Confirmation(Versioned):
    confirm: StrictBool


def _owner(principal):
    return principal.username, principal.account_incarnation


def _current(project_id, principal, body):
    state = _state(project_id, principal)
    if state["revision"] != body.revision:
        raise HTTPException(409, CONFLICT)
    return state


def _stage(project_id, principal, state, kind, details, *, replay_ids=None):
    with _account_guard(principal):
        try:
            saved = _get_conversation_db().create_proposal(
                project_id, *_owner(principal), state["project_revision"], state["revision"], kind, details,
                replay_ids=replay_ids,
            )
        except Conflict as exc:
            raise HTTPException(409, str(exc)) from None
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
    if not saved:
        raise HTTPException(409, CONFLICT)
    return saved


def _proposals(project_id, principal):
    with _account_guard(principal):
        return _get_conversation_db().list_proposals(project_id, *_owner(principal))


async def _resolve_pair(principal, state, keys):
    if len(set(keys)) != 2:
        raise HTTPException(422, "서로 다른 근거 두 건을 선택하세요.")
    data = state["data"]
    by_key = {c["key"]: c for c in data.get("cards", [])}
    if not all(k in by_key for k in keys):
        raise HTTPException(409, "근거 두 건을 노트에 저장한 뒤 다시 검토하세요.")
    # Resolve exactly the selected references. The agent never receives the rest of the notebook.
    subset = {"cards": [by_key[k] for k in keys], "document_ids": data.get("document_ids", [])}
    cards = (await _render(principal, state, subset, state["revision"]))["cards"]
    if not all(c["passage"] for c in cards):
        raise HTTPException(409, "연결한 자료가 변경되었거나 만료됐습니다. 다시 선택하세요.")
    return cards


def _matches_review(cards, details):
    # Comparing arithmetic alone misses changed row names and table locations.
    return (all(c and c["passage"] for c in cards)
            and evidence_locations([c["passage"] for c in cards]) == details["locations"]
            and inspect_pair(*cards) == details["pair"])


async def _visible_proposal(proposal, current):
    if proposal["kind"] != "review" or proposal["status"] == "approved":
        return proposal
    details = proposal["details"]
    keys = details["source_keys"]
    if _matches_review([current.get(k) for k in keys], details):
        return proposal
    # Do not return a stale comparison or its derived plan after loss of a
    # reference. Keep the stored proposal immutable, including its audit keys.
    unavailable = [{"key": k, "passage": {}} for k in keys]
    held = await propose_design(
        unavailable, inspect_pair(*unavailable), goal=details["goal"], direction="", minimum_gain="",
        repetitions=details["plan"]["experiment"]["repetitions"], use_ai=False,
    )
    return {**proposal, "details": held}


@router.get("")
async def list_proposals(project_id: Label, principal: Principal, response: Response):
    _private(response)
    state = _state(project_id, principal)
    proposals = _proposals(project_id, principal)
    # Resolve the union once; even a full history cannot exceed the notebook's 40 live cards.
    keys = {k for p in proposals if p["kind"] == "review" and p["status"] != "approved"
            for k in p["details"]["source_keys"]}
    if keys:
        data = state["data"]
        subset = {"cards": [c for c in data.get("cards", []) if c["key"] in keys],
                  "document_ids": data.get("document_ids", [])}
        book = await _render(principal, state, subset, state["revision"])
        current = {c["key"]: c for c in book["cards"]}
        proposals = [await _visible_proposal(p, current) for p in proposals]
    return {"proposals": proposals}


@router.post("/review")
@limiter.limit("10/minute")
async def review_project(request: Request, response: Response, project_id: Label,
                         body: ReviewRequest, principal: Principal):
    _private(response)
    state = _current(project_id, principal, body)
    if not body.goal.strip():
        raise HTTPException(422, "연구 질문을 입력하세요.")
    cards = await _resolve_pair(principal, state, body.source_keys)
    # Reject an out-of-range percentage before any opt-in call leaves the server.
    pair = inspect_pair(*cards)
    try:
        Experiment.model_validate({"unit": pair["unit"], "minimum_gain": body.minimum_gain})
    except ValidationError:
        raise HTTPException(422, "지표와 최소 개선 폭을 확인하세요. 백분율은 0~100%p 범위입니다.") from None
    details = await propose_design(
        cards, pair, goal=body.goal.strip(), direction=body.direction, minimum_gain=body.minimum_gain,
        repetitions=body.repetitions, use_ai=body.use_ai,
    )
    if details["advice"]["mode"] != "rules":
        # A model request can outlive the permissions or contents of a review.
        fresh = await _resolve_pair(principal, state, body.source_keys)
        if not _matches_review(fresh, details):
            raise HTTPException(409, CONFLICT)
    return _stage(project_id, principal, state, "review", details)


@router.post("/replay")
@limiter.limit("10/minute")
async def replay_results(request: Request, response: Response, project_id: Label,
                         body: ReplayRequest, principal: Principal):
    _private(response)
    state = _current(project_id, principal, body)
    if body.baseline == body.candidate:
        raise HTTPException(422, "서로 다른 기준과 후보 이름을 지정하세요.")
    sample_ids = []
    try:
        result = await asyncio.to_thread(
            evaluate_replay, body.reference, body.predictions, minimum_gain=body.minimum_gain,
            max_null_drop=body.max_null_drop, max_latency_increase=body.max_latency_increase, sample_ids=sample_ids,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    return _stage(project_id, principal, state, "replay", {
        "baseline": body.baseline, "candidate": body.candidate, "result": result,
    }, replay_ids=sample_ids)


async def _apply_review(principal, state, details):
    keys = details["source_keys"]
    cards = await _resolve_pair(principal, state, keys)
    if not details["can_apply"]:
        raise HTTPException(422, "원문 표와 대조된 서로 다른 두 행이 필요합니다.")
    if not _matches_review(cards, details):
        raise HTTPException(409, CONFLICT)
    data = state["data"]
    design = details["plan"]
    old = data.get("experiment", {})
    if any(r["baseline"] or r["candidate"] for r in old.get("runs", [])):
        raise HTTPException(409, "기존 측정값을 보호하기 위해 적용을 중단했습니다. 판단 이력에 보관하고 측정값을 비운 후 다시 검토하세요.")
    comparison = keys + [k for k in data.get("comparison", []) if k not in keys]
    updated = {**data, **design, "comparison": comparison[:4]}
    evidence = [{k: c[k] for k in ("kind", "id", "key")} for c in cards]
    advice = details["advice"]
    mode = {"model": "AI 검토", "rules": "규칙 검토", "fallback": "AI 응답 제외 후 규칙 검토"}[advice["mode"]]
    comparison_note = ("직접 비교 보류 · " + details["pair"]["reason"] if details["pair"]["status"] == "hold"
                       else "동일 조건의 논문 보고값 대조 · 자체 검증 전")
    decision = {
        "status": "proposed", "text": "\n".join([
            "설계 승인 · " + details["goal"], mode + " · " + comparison_note,
            "주의할 점 · " + advice["risk"], "다음 행동 · " + advice["next_step"],
        ]),
        "plan": {k: design[k] for k in ("baseline", "hypothesis", "controls", "success_criteria")},
        "experiment": design["experiment"], "evidence": evidence,
    }
    return updated, decision


def _replay_decision(details):
    result = details["result"]
    limits = result["limits"]
    outcome = {"met": "수치 기준 충족", "missed": "수치 기준 미달", "pending": "판정 보류"}[result["verdict"]]
    overall = result["overall"]
    latency = result["latency"]
    lines = [
        f"기존 결과 재평가 · {outcome} · {result['count']}개 질문",
        f"{details['baseline']} → {details['candidate']} · 정확도 {overall['baseline']} → "
        f"{overall['candidate']} ({overall['delta']})",
        *result["reasons"],
    ]
    if latency:
        lines.append(f"p95 {latency['baseline_ms']}ms → {latency['candidate_ms']}ms")
    return {
        "status": "experiment_result", "text": "\n".join(lines), "evidence": [],
        "plan": {
            "hypothesis": f"{details['candidate']}의 정확도와 지연 시간을 기존 예측 파일로 검토한다.",
            "baseline": details["baseline"],
            "controls": f"{result['dataset_version']} · {result['split']} · 동일 질문 ID · 완전 일치",
            "success_criteria": f"전체 +{limits['minimum_gain']}%p 이상 · Null 하락 {limits['max_null_drop']}%p 이내 · "
                                f"p95 증가 {limits['max_latency_increase']}% 이내",
        },
    }


async def _resolve(project_id, proposal_id, principal, body, approve):
    if not body.confirm:
        raise HTTPException(422, "승인 또는 반려를 직접 확인해 주세요.")
    state = _state(project_id, principal)
    proposal = next((p for p in _proposals(project_id, principal) if p["id"] == proposal_id), None)
    if proposal is None:
        raise HTTPException(404, "제안을 찾을 수 없습니다.")
    status = "approved" if approve else "rejected"
    data = state["data"]
    revision = state["revision"]
    if proposal["status"] != "pending":
        if proposal["status"] != status:
            raise HTTPException(409, "이미 처리된 제안입니다.")
        # Lost responses can be retried without adding a second decision.
        book = await _render(principal, state, data, revision)
        return {"proposal": await _visible_proposal(proposal, {c["key"]: c for c in book["cards"]}),
                "workspace": book}
    if approve:
        if revision != body.revision or proposal["revision"] != revision:
            raise HTTPException(409, CONFLICT)
        if len(data.get("decisions", [])) >= 100:
            raise HTTPException(422, "프로젝트당 판단 기록 100건까지 저장할 수 있습니다.")
        if proposal["kind"] == "review":
            data, decision = await _apply_review(principal, state, proposal["details"])
        else:
            decision = _replay_decision(proposal["details"])
        now = datetime.now(timezone.utc).isoformat()
        data = {**data, "decisions": [*data.get("decisions", []), {**decision, "created_at": now}],
                "evidence_saved_at": now}
        with _account_guard(principal):
            ok = _get_conversation_db().write_workspace(
                project_id, *_owner(principal), state["project_revision"], revision, data, approval_id=proposal_id,
            )
        revision += 1
    else:
        with _account_guard(principal):
            ok = _get_conversation_db().reject_proposal(project_id, *_owner(principal), proposal_id)
    if not ok:
        raise HTTPException(409, CONFLICT)
    book = await _render(principal, state, data, revision)
    item = await _visible_proposal({**proposal, "status": status}, {c["key"]: c for c in book["cards"]})
    return {"proposal": item, "workspace": book}


@router.post("/{proposal_id}/approve")
async def approve_proposal(project_id: Label, proposal_id: Label, body: Confirmation,
                           principal: Principal, response: Response):
    _private(response)
    return await _resolve(project_id, proposal_id, principal, body, True)


@router.post("/{proposal_id}/reject")
async def reject_proposal(project_id: Label, proposal_id: Label, body: Confirmation,
                          principal: Principal, response: Response):
    _private(response)
    return await _resolve(project_id, proposal_id, principal, body, False)
