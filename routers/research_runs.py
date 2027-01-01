"""Approved offline routing searches with a durable, cooperative queue."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.assistant.research_loop import result_decision, step, validate_progress
from app.assistant.research_replay import MAX_FILE_BYTES
from app.assistant.research_search import prepare_search
from src.storage import research_benchmarks
from src.storage import research_runs as store
from .bookmarks import _account_guard
from .deps.auth import AuthenticatedPrincipal
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db
from .project_workspace import CONFLICT, Gain, _private, _render, _state
from .research_agent import PrivateAgentRoute, Versioned, _current, _owner
from .research_projects import Label, Principal

router = APIRouter(prefix="/research-projects/{project_id}/workspace/agent/runs", tags=["research-projects"],
                   route_class=PrivateAgentRoute)
logger = logging.getLogger(__name__)


class Program(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    title: Label
    baseline: Label
    candidate: Label
    model_version: Label
    router_version: Label
    thresholds: list[Gain] = Field(min_length=2, max_length=15)
    minimum_gain: Gain
    max_null_drop: Gain
    max_latency_increase: Gain
    strategy: Literal["adaptive", "fixed"]
    max_evaluations: int = Field(ge=2, le=75000)
    max_seconds: int = Field(ge=1, le=1800)
    max_candidates: int = Field(ge=1, le=15)
    patience: int = Field(ge=1, le=15)


class RunRequest(Versioned):
    program: Program
    reference: str = Field(min_length=1, max_length=MAX_FILE_BYTES)
    predictions: str = Field(min_length=1, max_length=MAX_FILE_BYTES)


class Command(Versioned):
    confirm: StrictBool
    version: int = Field(ge=1)


def _stale(row):
    return row["revision"] != row["current_workspace"] or row["project_revision"] != row["current_project"]


def _event(details, action, now):
    details["events"].append({"at": store.stamp(now), "action": action})
    details["events"] = details["events"][-100:]


def _finish(conn, row, details, status, reason, now):
    details["reason"] = reason
    details["version"] += 1
    _event(details, status, now)
    store.update(conn, row, details, status, now)


def _record(conn, row, details, now):
    record = conn.execute("SELECT document FROM project_workspaces WHERE project_id=?", (row["project_id"],)).fetchone()
    book = json.loads(record[0]) if record else {}
    decisions = book.setdefault("decisions", [])
    if len(decisions) >= 100:
        raise HTTPException(422, "프로젝트당 판단 기록 100건까지 저장할 수 있습니다.")
    decisions.append({**result_decision(details, row["id"]), "created_at": store.stamp(now)})
    book["evidence_saved_at"] = store.stamp(now)
    # _stale already checked both revisions under the same BEGIN IMMEDIATE.
    conn.execute(
        """INSERT INTO project_workspaces(project_id,document,revision) VALUES (?,?,?)
           ON CONFLICT(project_id) DO UPDATE SET document=excluded.document, revision=excluded.revision""",
        (row["project_id"], store.encode(book), row["revision"] + 1),
    )
    details["recorded"] = True


def _command(db, project_id, owner, run_id, action, body):
    if action != "stop":
        store.retire_legacy(db, project_id, owner)
    with store.write(db) as conn:
        now = time.time()
        row = store.fetch(conn, project_id, owner, run_id)
        if not row:
            raise HTTPException(404, "실행을 찾을 수 없습니다.")
        run = store.public(row)
        status = run["status"]
        d = run["details"]
        retry = body.version + 1 == d["version"] and body.revision == row["revision"]
        if retry and ((action == "record" and d["recorded"]) or (action == "stop" and status == "stopped")
                      or (action == "start" and status in ("queued", "running") and body.version == 1)):
            return run
        if d.get("evaluator") == store.LEGACY and status == "expired":
            raise store.Conflict(store.LEGACY_REASON)
        if action == "record" and d["recorded"]:
            raise store.Conflict("이미 판단 이력에 기록했습니다.")
        if body.version != d["version"]:
            raise store.Conflict("실행 상태가 바뀌었습니다. 최신 상태를 확인하세요.")
        if action != "stop" and (body.revision != row["revision"] or _stale(row)):
            raise store.Conflict(CONFLICT)
        if status not in store.TERMINAL and now >= row["expires"]:
            raise store.Conflict("유효 시간이 지났습니다. 새 실험을 준비하세요.")
        expires = row["expires"]
        if action == "start" and status == "draft":
            if conn.execute(
                "SELECT 1 FROM research_runs WHERE project_id=? AND status IN ('queued','running','paused')",
                (project_id,),
            ).fetchone():
                raise store.Conflict("이 프로젝트에서 진행 중인 실행을 먼저 끝내세요.")
            if conn.execute("SELECT 1 FROM retrieval_benchmarks WHERE project_id=? AND status='running'",
                            (project_id,)).fetchone():
                raise store.Conflict("검색 실측이 끝난 뒤 반복 실험을 시작하세요.")
            store.check_samples(conn, row)
            status = "queued"
            expires = now + d["program"]["max_seconds"]
            d.update(started_at=store.stamp(now), deadline_at=store.stamp(expires))
        elif action == "pause" and status in ("queued", "running"):
            status = "paused"
        elif action == "resume" and status == "paused":
            status = "queued"
        elif action == "stop" and status in (*store.ACTIVE, "draft"):
            status = "stopped"
            d["reason"] = "사용자가 중단했습니다."
        elif action == "record" and status == "completed":
            _record(conn, row, d, now)
        else:
            raise store.Conflict("현재 상태에서는 이 작업을 할 수 없습니다.")
        d["version"] += 1
        _event(d, action, now)
        store.update(conn, row, d, status, now, expires=expires)
        return store.public(store.fetch(conn, project_id, owner, run_id))


def _advance(db, job, now, *, unauthorized=False):
    with store.write(db) as conn:
        row = store.fetch(conn, job["project_id"], (job["username"], job["account_incarnation"]), job["id"])
        if not row or row["status"] in store.TERMINAL:
            return False
        when = time.time() if now is None else now
        try:
            d = json.loads(row["details"])
            if (d["evaluator"] not in (store.EVALUATOR, store.LEGACY) or d["phase"] not in ("explore", "confirm")
                    or not isinstance(d["events"], list) or not isinstance(d["trials"], list)
                    or not isinstance(d["version"], int)):
                raise ValueError("unreadable run")
        except (ValueError, TypeError, KeyError, RecursionError):
            # Never feed an unrecognized program to a new evaluator or stall the queue.
            logger.error("Quarantined an unreadable offline research run")
            store.update(conn, row, {"reason": "지원하지 않는 실행 상태입니다."}, "failed", when)
            return True
        if d["evaluator"] == store.LEGACY:
            _finish(conn, row, d, "expired", store.LEGACY_REASON, when)
            return True
        if unauthorized or _stale(row) or when >= row["expires"]:
            reason = "실행 시간이 만료되었습니다." if when >= row["expires"] else "프로젝트 또는 접근 권한이 변경되었습니다."
            _finish(conn, row, d, "expired", reason, when)
            return True
        if row["status"] not in ("queued", "running"):
            return False
        phase = d["phase"]
        # Confirmation data is first read only after selection is frozen in a prior transaction.
        query = ("SELECT confirmation FROM research_runs WHERE id=?" if phase == "confirm"
                 else "SELECT exploration FROM research_runs WHERE id=?")
        try:
            validate_progress(d)
            if not d["trials"] or phase == "confirm":
                store.mark_samples(conn, row, phase)
            rows = json.loads(conn.execute(query, (row["id"],)).fetchone()[0])
            status = step(d, rows)
        except Exception:
            # A failed scorer must never block other projects or produce a zero score.
            logger.error("Offline research evaluator failed during a bounded step")
            _finish(conn, row, json.loads(row["details"]), "failed", "평가 중 오류가 발생해 중단했습니다.", when)
            return True
        end = time.time() if now is None else now
        if end >= row["expires"]:
            _finish(conn, row, json.loads(row["details"]), "expired", "시간 한도를 넘긴 결과는 제외했습니다.", end)
        elif status == "completed":
            _finish(conn, row, d, status, d["reason"], end)
        else:
            store.update(conn, row, d, status, end)
        return True


def advance_once(db, now: float | None = None):
    research_benchmarks.expire(db)
    job = store.next_job(db, time.time() if now is None else now)
    if job is None:
        return False
    try:
        with _account_guard(AuthenticatedPrincipal(job["username"], job["account_incarnation"])):
            return _advance(db, job, now)
    except HTTPException as exc:
        if exc.status_code != 401:
            raise
        return _advance(db, job, now, unauthorized=True)


async def run_worker(wake: asyncio.Event):
    """One fair step per tick, independent of the requesting browser's lifetime."""
    while True:
        wake.clear()
        try:
            active = await asyncio.to_thread(lambda: advance_once(_get_conversation_db()))
        except Exception:
            logger.error("Research run queue temporarily unavailable")
            active = False
        if active:
            await asyncio.sleep(0.65)
        else:
            try:
                await asyncio.wait_for(wake.wait(), 5)
            except asyncio.TimeoutError:
                pass


@router.get("")
async def list_runs(project_id: Label, principal: Principal, response: Response):
    _private(response)
    _state(project_id, principal)
    with _account_guard(principal):
        return {"runs": store.listing(_get_conversation_db(), project_id, _owner(principal))}


@router.post("")
@limiter.limit("10/minute")
async def draft_run(request: Request, response: Response, project_id: Label, body: RunRequest, principal: Principal):
    _private(response)
    state = _current(project_id, principal, body)
    p = body.program.model_dump()
    if p["baseline"] == p["candidate"] or p["max_candidates"] > len(p["thresholds"]):
        raise HTTPException(422, "두 방법은 달라야 하며 후보 한도는 지정한 임계값 수를 넘을 수 없습니다.")
    try:
        manifest, payload = await asyncio.to_thread(prepare_search, body.reference, body.predictions, p)
        if p["max_evaluations"] < manifest["explore_count"] + manifest["confirm_count"]:
            raise HTTPException(422, "평가 한도는 탐색 한 번과 최종 확인 한 번을 포함해야 합니다.")
        with _account_guard(principal):
            return store.create(_get_conversation_db(), project_id, _owner(principal), state,
                                p, manifest, payload, time.time())
    except store.Conflict as exc:
        raise HTTPException(409, str(exc)) from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.post("/{run_id}/{action}")
async def control_run(request: Request, response: Response, project_id: Label, run_id: Label,
                      action: Literal["start", "pause", "resume", "stop", "record"],
                      body: Command, principal: Principal):
    _private(response)
    if not body.confirm:
        raise HTTPException(422, "실행에 대한 명시적 확인이 필요합니다.")
    try:
        with _account_guard(principal):
            result = _command(_get_conversation_db(), project_id, _owner(principal), run_id, action, body)
    except store.Conflict as exc:
        raise HTTPException(409, str(exc)) from None
    if action in ("start", "resume") and (wake := getattr(request.app.state, "research_wake", None)):
        wake.set()
    if action == "record":
        state = _state(project_id, principal)
        return {"run": result, "workspace": await _render(principal, state, state["data"], state["revision"])}
    return {"run": result}
