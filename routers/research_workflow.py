"""Project-scoped research agent. All tool selection is local and all writes require review."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import Field, StrictBool, ValidationError, model_validator

from app.assistant import research_logic as logic
from app.assistant.project_evidence import collect_evidence
from app.assistant.research_comparison import inspect_pair
from app.assistant.research_planner import propose_design
from app.assistant.research_workflow import (
    check_goal, decide, evidence_selection, matches_metric, needs_peer, public_evidence,
)
from app.assistant.semantic_evidence import semantic_evidence
from app.assistant.semantic_runtime import identity, runtime
from app.assistant.workflow_measurement import measure_experiment
from .bookmarks import _account_guard
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db
from .project_workspace import CONFLICT, EvidenceKey, Experiment, Gain, Source, _allowed, _private, _render
from .research_agent import PrivateAgentRoute, Versioned, _current, _owner, _stage
from .research_logic import ArgumentRequest, _bind, _slots
from .research_projects import Label, Principal

router = APIRouter(prefix="/research-projects/{project_id}/workspace/agent/workflow",
                   tags=["research-projects"], route_class=PrivateAgentRoute)


class WorkflowRequest(Versioned):
    project_revision: int = Field(ge=1, le=2**53 - 1)
    goal: str = Field(min_length=1, max_length=500)
    source_keys: list[EvidenceKey] = Field(default_factory=list, max_length=6)
    sources: list[Source] = Field(default_factory=list, max_length=4)
    semantic: StrictBool = False
    use_experiment: StrictBool = False
    benchmark_id: Label | None = None
    direction: Literal["", "higher", "lower"] = ""
    minimum_gain: Gain = ""
    repetitions: int = Field(ge=1, le=30, default=3)

    @model_validator(mode="after")
    def check_scope(self):
        if (not self.goal.strip() or len(set(self.source_keys)) != len(self.source_keys)
                or len({(s.kind, s.id) for s in self.sources}) != len(self.sources)
                or (self.semantic and not self.sources)):
            raise ValueError("invalid selection")
        return self


class WorkflowApproval(WorkflowRequest):
    receipt_id: EvidenceKey
    confirm: StrictBool


def _scope(project_id, principal, body):
    state = _current(project_id, principal, body)
    if body.project_revision != state["project_revision"]:
        raise HTTPException(409, CONFLICT)
    docs = state["data"].get("document_ids", [])
    if any(not _allowed(s.kind, s.id, state, docs) for s in body.sources):
        raise HTTPException(404, "선택한 자료의 연결 상태를 확인하세요.")
    return state


async def _live(principal, state, refs):
    if not refs:
        return []
    data = {"cards": refs, "document_ids": state["data"].get("document_ids", [])}
    live = (await _render(principal, state, data, state["revision"]))["cards"]
    if any(not item["passage"] or item["passage"]["key"] != item["key"] for item in live):
        raise HTTPException(409, "원문이 변경되었거나 접근할 수 없습니다. 근거를 다시 선택하세요.")
    return live


def _ref(card):
    return {key: card[key] for key in ("kind", "id", "key")}


async def _search(project_id, principal, body, *, expand=False):
    refs = [s.model_dump() for s in body.sources]
    if body.semantic and not expand:
        sources, info = await semantic_evidence(principal, refs, body.goal, identity(principal, project_id))
    else:
        sources = await collect_evidence(principal, refs, body.goal, limit=24 if expand else 6)
        info = {"mode": "terms", "reason": "ok", "candidate_count": sum(len(s["passages"]) for s in sources)}
    if (len(sources) != len(refs)
            or any(s["status"] == "unavailable" or (s["kind"], s["id"]) != (ref["kind"], ref["id"])
                   for s, ref in zip(sources, refs, strict=True))):
        raise HTTPException(409, "검색할 자료가 변경되었습니다. 자료 연결을 다시 확인하세요.")
    cards = [{"kind": s["kind"], "id": s["id"], "key": p["key"], "passage": p,
              "title": p.get("paper_title") or s["title"]} for s in sources for p in s["passages"]]
    return cards, info, any(len(s["passages"]) >= 6 for s in sources)


async def _discover(project_id, principal, body, explicit):
    """Observe, compare, and retry once on a saturated candidate pool, within the original scope."""
    hits, info, saturated = await _search(project_id, principal, body)
    semantic = info["mode"] == "hybrid"
    selected, why = evidence_selection(body.goal, explicit, hits, semantic=semantic)
    expanded = False
    if saturated and needs_peer(body.goal, explicit) and (
        len(selected) < 2 or check_goal(inspect_pair(*selected), selected, body.goal, automatic=True)["status"] != "conditional"
    ):
        _scope(project_id, principal, body)
        extra, _, _ = await _search(project_id, principal, body, expand=True)
        # No second model call. The same sources contribute up to 24 lexical candidates each.
        union = {c["key"]: c for c in [*hits, *extra]}
        hits = list(union.values())
        # A larger pool may require several thousand bounded comparisons.
        selected, why = await asyncio.to_thread(evidence_selection, body.goal, explicit, hits, semantic=semantic)
        expanded = True
        info = {**info, "candidate_count": len(hits)}
    message = ("의미·용어" if semantic else "용어") + f" 검색 후보 {len(hits)}건"
    if expanded:
        message += " · 처음 찾은 근거로 비교할 수 없어 같은 자료에서 용어로 한 번 추가 탐색했습니다."
    return selected, why, info, message


async def _verify(project_id, principal, body):
    # Bind only the stored, completed benchmark. Never parse a formula from natural language.
    source = ArgumentRequest(revision=body.revision, title="실측 기준 검산", labels={}, premises=[],
                             conclusion="A", benchmark_id=body.benchmark_id)
    labels, facts = _bind(project_id, principal, source)
    criteria = [{"symbol": k, "label": labels[k], "met": met}
                for k, (_, met) in logic._checked_facts(facts).items()]
    async with _slots:
        proof = await asyncio.to_thread(logic.verify_argument, [], " & ".join(labels), facts=facts)
    if (labels, facts) != _bind(project_id, principal, source):
        raise HTTPException(409, CONFLICT)
    return {"benchmark_id": body.benchmark_id, "criteria": criteria,
            **{k: proof[k] for k in ("status", "lean_status", "lean_version")}}


def _digest(project_id, principal, body, result):
    # This binds the reviewed inputs to observed outputs. Authorization always
    # comes from the current principal and owner-checked database transaction.
    canonical = [project_id, _owner(principal), body.model_dump(), result]
    raw = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


async def _execute(project_id, principal, body):
    state = _scope(project_id, principal, body)
    data = state["data"]
    stored = {c["key"]: c for c in data.get("cards", [])}
    experiment = data.get("experiment") or {}
    linked = experiment.get("source_keys", []) if body.use_experiment else []
    keys = list(dict.fromkeys([*body.source_keys, *linked]))
    if any(k not in stored for k in keys):
        raise HTTPException(409, "저장한 근거를 다시 선택하세요.")
    live = await _live(principal, state, [_ref(stored[k]) for k in keys])
    by_key = {c["key"]: c for c in live}
    result = {
        "protocol": "research-workflow-v1", "revision": body.revision,
        "project_revision": body.project_revision, "steps": [], "blockers": [],
        "evidence": [], "design": None, "comparison": None, "measurement": None,
        "verification": None, "search_info": None, "external_calls": 0,
    }

    def step(tool, message, *, held=False):
        result["steps"].append({"tool": tool, "message": message, "status": "held" if held else "done"})

    has_scope = bool(body.sources or body.source_keys or body.use_experiment or body.benchmark_id)
    step("scope", f"근거 {len(body.source_keys)}건과 자료 {len(body.sources)}건의 범위를 확인했습니다."
         if has_scope else "검토 대상을 지정하지 않았습니다.", held=not has_scope)
    explicit = [by_key[k] for k in body.source_keys]
    design = None
    if body.sources:
        selected, why, info, message = await _discover(project_id, principal, body, explicit)
        result["search_info"] = info
        step("retrieve", message, held=not selected)
    else:
        selected, why = evidence_selection(body.goal, explicit, [])
    result["evidence"] = [public_evidence(c, stored) for c in selected]
    if body.sources and not selected and (body.use_experiment or body.benchmark_id):
        result["blockers"].append("요청한 자료에서 근거를 찾지 못해 기록과 연결할 수 없습니다.")
    if len(selected) == 2:
        automatic = bool(body.sources) or len(body.source_keys) != 2
        pair = check_goal(inspect_pair(*selected), selected, body.goal, automatic=automatic)
        comparable = pair["status"] == "conditional"
        result["comparison"] = pair
        step("compare", why + (" 같은 조건의 표 행입니다." if comparable else " " + pair["reason"]), held=not comparable)
        if comparable and not body.use_experiment and not body.benchmark_id:
            try:
                Experiment.model_validate({"unit": pair["unit"], "minimum_gain": body.minimum_gain})
            except ValidationError:
                raise HTTPException(422, "선택한 지표와 최소 개선 폭을 확인하세요.") from None
            design = await propose_design(selected, pair, goal=body.goal.strip(), direction=body.direction,
                                          minimum_gain=body.minimum_gain, repetitions=body.repetitions, use_ai=False)
            result["design"] = {**{k: design["plan"][k] for k in ("hypothesis", "controls", "success_criteria")},
                                **{k: design["advice"][k] for k in ("risk", "falsifier")},
                                "repetitions": body.repetitions}
            step("design", "발표 수치와 자체 측정값을 분리해 가설, 통제 조건과 기각 기준을 작성했습니다.")
    elif body.sources or body.source_keys:
        step("compare", "검토할 근거가 두 건 미만입니다. 수치로 우열을 판단할 수 없습니다.", held=True)
    if body.use_experiment:
        measurement = measure_experiment(data)
        if linked:
            cells = [by_key[key] for key in linked]
            pair = check_goal(inspect_pair(*cells), cells, body.goal)
            if pair["status"] != "conditional":
                measurement.update(status="pending", reason="실험에 연결한 표를 다시 대조하세요. " + pair["reason"])
            elif (data.get("baseline") != cells[0]["passage"]["row"]
                  or experiment.get("candidate") != cells[1]["passage"]["row"]
                  or experiment.get("metric") != pair["metric"] or experiment.get("unit") != pair["unit"]):
                measurement.update(status="pending", reason="저장한 방법·지표·단위가 연결된 원문 표와 다릅니다.")
        elif experiment and not matches_metric(body.goal, {"column": experiment.get("metric", "")}):
            measurement.update(status="pending", reason="질문과 저장한 측정 지표가 다릅니다. 실험 대상을 확인하세요.")
        if selected and [c["key"] for c in selected] != linked:
            result["blockers"].append("선택한 근거와 저장한 실험의 출처가 달라 한 결과로 해석할 수 없습니다.")
        result["measurement"] = measurement
        step("measure", measurement["reason"] + " 통계적 유의성은 별도 검토가 필요합니다.",
             held=measurement["status"] != "met")
    if body.benchmark_id:
        proof = await _verify(project_id, principal, body)
        result["verification"] = proof
        ok = sum(c["met"] for c in proof["criteria"])
        step("verify", f"실측 조건 {len(proof['criteria'])}개 중 {ok}개 충족. 저장된 수치에 한해 검토했습니다.",
             held=proof["lean_status"] != "verified" or proof["status"] != "entailed")

    # Expensive scoring or formal checks may outlive a project or a source.
    current = _scope(project_id, principal, body)
    checked = {c["key"]: c for c in [*live, *selected]}
    again = await _live(principal, current, [_ref(c) for c in checked.values()])
    if any(checked[c["key"]]["passage"] != c["passage"] for c in again):
        raise HTTPException(409, CONFLICT)
    _scope(project_id, principal, body)
    decide(result, goal=body.goal, has_scope=has_scope, capacity=40 - len(stored), measured=body.use_experiment,
           has_existing_runs=any(r["baseline"] or r["candidate"] for r in experiment.get("runs", [])))
    if result["comparison"]:
        result["comparison"] = {k: v for k, v in result["comparison"].items() if k not in ("verified", "controlRows")}
    step("decide", result["summary"], held=result["status"] == "blocked")
    result["receipt_id"] = _digest(project_id, principal, body, result)
    return result, design, current


async def _run(project_id, principal, body):
    try:
        return await _execute(project_id, principal, body)
    except (HTTPException, ValueError) as exc:
        if body.semantic:
            await asyncio.to_thread(runtime.discard, identity(principal, project_id))
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(422, "근거와 기록을 검산할 수 없습니다. 입력을 확인하세요.") from None


@router.post("")
@limiter.limit("10/minute")
async def preview(request: Request, response: Response, project_id: Label, body: WorkflowRequest, principal: Principal):
    _private(response)
    result, _, _ = await _run(project_id, principal, body)
    return result


@router.post("/advance")
@limiter.limit("10/minute")
async def advance(request: Request, response: Response, project_id: Label, body: WorkflowApproval, principal: Principal):
    _private(response)
    if body.confirm is not True:
        raise HTTPException(422, "검토 결과를 먼저 확인하세요.")
    inputs = WorkflowRequest.model_validate(body.model_dump(exclude={"receipt_id", "confirm"}))
    if body.use_experiment or body.benchmark_id:
        raise HTTPException(409, "측정 검토에서는 노트나 제안을 변경할 수 없습니다.")
    result, design, state = await _run(project_id, principal, inputs)
    if not hmac.compare_digest(result["receipt_id"], body.receipt_id):
        raise HTTPException(409, "조건이나 근거가 달라졌습니다. 다시 실행하세요.")
    if result["action"] == "propose" and design:
        proposal = _stage(project_id, principal, state, "review", design)
        return {"action": "propose", "revision": body.revision, "proposal_id": proposal["id"]}
    if result["action"] != "pin":
        raise HTTPException(409, "승인할 작업이 없습니다.")
    data = state["data"]
    added = [{**_ref(c), "note": ""} for c in result["evidence"] if not c["saved"]]
    updated = {**data, "cards": [*data.get("cards", []), *added]}
    with _account_guard(principal):
        if not _get_conversation_db().write_workspace(
            project_id, *_owner(principal), body.project_revision, body.revision, updated,
        ):
            raise HTTPException(409, CONFLICT)
    return {"action": "pin", "revision": body.revision + 1, "proposal_id": None}
