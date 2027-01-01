"""Measure real paired retrieval. Raw inputs live only in the submitting process."""
from __future__ import annotations

import asyncio
from contextlib import contextmanager
import hashlib
import json
import logging
import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.assistant import research_embedding as embeddings
from app.assistant.research_inference import analyze_pairs
from app.assistant.research_discovery import discovery_summary, prepare_discovery, ranks
from app.assistant.research_audit import review_case, summarize_cases
from app.assistant.research_replay import MAX_FILE_BYTES, _SCALE, _scaled
from app.assistant.research_retrieval import RetrievalEngine, e5_available, minilm_available, model_version, prepare_inputs
from src.storage import research_benchmarks as ledger
from src.storage.research_runs import Conflict, encode, stamp, write
from .bookmarks import _account_guard
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db
from .project_workspace import CONFLICT, Gain, _private, _render, _state
from .research_agent import Confirmation, PrivateAgentRoute, Versioned, _current, _owner
from .research_projects import Label, Principal

router = APIRouter(prefix="/research-projects/{project_id}/workspace/agent/benchmarks",
                   tags=["research-projects"], route_class=PrivateAgentRoute)
logger = logging.getLogger(__name__)
_jobs: set[asyncio.Task] = set()


class RetrievalPlan(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    title: Label
    mode: Literal["tfidf", "minilm", "embedding", "e5", "hybrid"]
    case_review: StrictBool = False
    top_k: int = Field(ge=2, le=10)
    threshold: Gain
    minimum_gain: Gain
    max_latency_increase: Gain
    max_seconds: int = Field(ge=5, le=300)
    source_run_id: Label | None = None


class BenchmarkInput(Versioned):
    corpus: str = Field(min_length=1, max_length=MAX_FILE_BYTES)
    queries: str = Field(min_length=1, max_length=MAX_FILE_BYTES)
    program: RetrievalPlan


class Approval(BenchmarkInput):
    quote_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirm: StrictBool
    allow_external: StrictBool = False
    max_tokens: int = Field(ge=0, le=10_000_000, default=0)
    max_cost_microusd: int = Field(ge=0, le=10**12, default=0)


def _source(project_id, principal, plan):
    if not plan.source_run_id:
        return
    with _account_guard(principal):
        rows = _get_conversation_db()._read(
            """SELECT r.details FROM research_runs r JOIN research_projects p ON p.id=r.project_id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND r.id=? AND r.status='completed'""",
            (project_id, *_owner(principal), plan.source_run_id),
        )
    if not rows or json.loads(rows[0]["details"]).get("best_threshold") != plan.threshold:
        raise HTTPException(409, "완료된 반복 실험과 선택 임계값이 일치하지 않습니다.")


def _prepare(body, project_id, state):
    p = body.program
    limit = _scaled(p.threshold, "임계값")
    if limit > _SCALE or _scaled(p.minimum_gain, "최소 개선 폭") > 100 * _SCALE:
        raise ValueError("임계값은 0~1, 최소 개선 폭은 0~100%p 범위로 입력하세요.")
    _scaled(p.max_latency_increase, "지연 증가 한도")
    if p.mode == "hybrid":
        docs, questions, alternatives = prepare_discovery(body.corpus, body.queries)
        if p.top_k < 5:
            raise ValueError("통합 검색은 후보 수를 5~10개로 지정하세요.")
    else:
        docs, questions = prepare_inputs(body.corpus, body.queries)
        alternatives = None
    if p.top_k > len(docs):
        raise ValueError("재정렬 후보 수는 문서 수 이하여야 합니다.")
    version = model_version(p.mode)
    routed = sum(_scaled(q[3], "분류 점수") >= limit for q in questions)
    if not routed:
        raise ValueError("후보 경로를 사용하는 질문이 없습니다. 임계값을 확인하세요.")
    budget = {"max_tokens": 0, "max_cost_microusd": 0, "max_calls": 0, "usd_per_million": None, "model": version}
    if p.mode == "embedding":
        budget = embeddings.quote_embedding(docs, questions, top_k=p.top_k, threshold=p.threshold)
        if budget["max_cost_microusd"] > ledger.daily_cap():
            raise ValueError("서버의 일일 외부 호출 한도를 확인하세요.")
    quote = {
        "program": p.model_dump(), "model_version": version, "baseline": "BM25+ (delta=0)",
        "documents": len(docs), "questions": len(questions), "routed": routed, "budget": budget,
        "corpus_sha256": hashlib.sha256(body.corpus.encode()).hexdigest(),
        "queries_sha256": hashlib.sha256(body.queries.encode()).hexdigest(),
        "protocol": "paired-top1-v3" if alternatives is not None else "paired-top1-v2",
    }
    if alternatives is not None:
        quote["judged_multiple"] = sum(bool(v) for v in alternatives)
    binding = [project_id, state["project_revision"], state["revision"], quote]
    quote["quote_id"] = hashlib.sha256(encode(binding).encode()).hexdigest()
    return quote, docs, questions, alternatives


async def _validated(project_id, principal, body):
    state = _current(project_id, principal, body)
    _source(project_id, principal, body.program)
    try:
        return state, await asyncio.to_thread(_prepare, body, project_id, state)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


class EndRun(Exception):
    pass


@contextmanager
def _live(db, key):
    project_id, principal, identity = key
    with _account_guard(principal), write(db) as conn:
        try:
            row = ledger.fetch(conn, project_id, _owner(principal), identity)
        except LookupError:
            raise EndRun from None
        if row["status"] != "running":
            raise EndRun
        data = json.loads(row["details"])
        if ledger.stale(row) or time.time() >= row["deadline"]:
            data["reason"] = "프로젝트가 변경되었거나 실측 시간이 만료되었습니다."
            ledger.save(conn, row, data, "expired")
        else:
            yield conn, row, data
            return
    raise EndRun


def _remote(db, key, query, texts):
    # Commit a conservative reservation before dispatch. Never hold a DB lock during inference.
    with _live(db, key) as (conn, row, d):
        budget, usage = d["budget"], d["usage"]
        tokens, cost = embeddings.request_budget(query, texts, budget)
        reserved = conn.execute(
            "SELECT reserved_microusd FROM retrieval_daily_budget WHERE day=?", (usage["day"],),
        ).fetchone()
        if (not reserved or reserved[0] > ledger.daily_cap() or usage["pending"] or usage["calls"] >= budget["max_calls"]
                or usage["tokens"] + tokens > budget["max_tokens"]
                or usage["cost_microusd"] + cost > budget["max_cost_microusd"]
                or usage["day"] != stamp(time.time())[:10]):
            raise ValueError("budget")
        usage["pending"] = {"tokens": tokens, "cost_microusd": cost}
        usage["calls"] += 1
        deadline = row["deadline"]
        ledger.save(conn, row, d, "running")
    winner, actual_tokens, charged = embeddings.rerank_embedding(
        query, texts, quote=budget, timeout=min(25, deadline - time.time()),
    )
    if not (0 < actual_tokens <= tokens and 0 < charged <= cost):
        raise ValueError("usage")
    with _live(db, key) as (conn, row, d):
        usage = d["usage"]
        usage["tokens"] += actual_tokens
        usage["cost_microusd"] += charged
        usage["pending"] = None
        ledger.save(conn, row, d, "running")
    return winner


def _measure(db, key, docs, questions, alternatives=None):
    engine = None
    try:
        with _live(db, key) as (_, row, data):
            p = data["program"]
            deadline = row["deadline"]
        start = time.perf_counter()
        engine = RetrievalEngine(docs, mode=p["mode"], top_k=p["top_k"], threshold=p["threshold"],
                                 rerank=lambda query, batch: _remote(db, key, query, batch),
                                 **({"deadline": deadline} if p["mode"] in ("minilm", "e5", "hybrid") else {}))
        if engine.model_version != data["model_version"]:
            raise ValueError("model changed")
        setup = round((time.perf_counter() - start) * 1000, 3)
        outcomes, before, after, cases = [], [], [], []
        for i, (_, query, expected, score) in enumerate(questions):
            # Alternate execution order on the same query. No labels reach the retriever.
            correct = [False, False]
            choices = [None, None]
            for use_candidate in (i % 2, 1 - i % 2):
                with _live(db, key):
                    pass
                t = time.perf_counter_ns()
                choice = engine.candidate(query, score) if use_candidate else engine.baseline(query)
                elapsed = max(time.perf_counter_ns() - t, 1) / 1e6
                (after if use_candidate else before).append(elapsed)
                choices[use_candidate] = choice
                correct[use_candidate] = choice == expected
            cases.append(review_case(i, expected, score, p, engine, choices))
            if alternatives is not None:
                ranking = ranks(engine, expected, alternatives[i], p["top_k"])
                if (ranking["hybrid"]["rank"] == 1) != correct[1]:
                    raise ValueError("inconsistent candidate ranking")
                cases[-1]["ranking"] = ranking
                cases[-1]["near_tie_swap"] = engine.experimental_swap(query)
            outcomes.append(tuple(correct))
            with _live(db, key) as (conn, row, d):
                d["completed_pairs"] = i + 1
                ledger.save(conn, row, d, "running")
        report = analyze_pairs(outcomes, minimum_gain=p["minimum_gain"], baseline_ms=before,
                               candidate_ms=after, max_latency_increase=p["max_latency_increase"])
        report["audit"] = summarize_cases(cases, questions, report, max_latency_increase=p["max_latency_increase"])
        if alternatives is not None:
            report["discovery"] = discovery_summary(cases, p["top_k"], data["judged_multiple"])
        with _live(db, key) as (conn, row, d):
            if p["case_review"]:
                conn.execute("INSERT INTO retrieval_case_reviews(benchmark_id,cases) VALUES (?,?)",
                             (row["id"], encode(cases)))
            d.update(result=report, setup_ms=setup)
            ledger.save(conn, row, d, "completed")
    except EndRun:
        return
    except Exception:
        # Provider and parser exceptions may include submitted text. Never log their contents.
        logger.warning("Paired retrieval stopped without publishing partial results")
        try:
            with _live(db, key) as (conn, row, d):
                d["reason"] = ("호출 사용량을 확인할 수 없어 예약을 유지하고 재시도를 차단했습니다."
                               if d["usage"]["pending"] else "실측을 완료하지 못해 부분 결과를 제외했습니다.")
                ledger.save(conn, row, d, "failed")
        except (EndRun, HTTPException):
            pass
    finally:
        if engine is not None and callable(getattr(engine, "close", None)):
            engine.close()


@router.get("")
async def benchmarks(project_id: Label, principal: Principal, response: Response):
    _private(response)
    _state(project_id, principal)
    with _account_guard(principal):
        records = ledger.listing(_get_conversation_db(), project_id, _owner(principal))
    service = embeddings.settings()
    service["enabled"] = service["enabled"] and ledger.daily_cap() > 0
    local = e5_available()
    return {"benchmarks": records, "providers": {"e5": local, "hybrid": local, "minilm": minilm_available(), "embedding": service}}


@router.get("/{benchmark_id}/cases")
async def read_cases(project_id: Label, benchmark_id: Label, principal: Principal, response: Response):
    _private(response)
    with _account_guard(principal):
        result = _get_conversation_db()._read(
            """SELECT c.cases FROM retrieval_case_reviews c
               JOIN retrieval_benchmarks b ON b.id=c.benchmark_id
               JOIN research_projects p ON b.project_id=p.id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=?
               AND b.id=? AND b.status='completed'""",
            (project_id, *_owner(principal), benchmark_id),
        )
    if not result:
        raise HTTPException(404, "저장한 문항별 진단이 없습니다.")
    return {"cases": json.loads(result[0]["cases"])}


@router.post("/quote")
@limiter.limit("10/minute")
async def estimate(request: Request, response: Response, project_id: Label, body: BenchmarkInput, principal: Principal):
    _private(response)
    _, (quote, _, _, _) = await _validated(project_id, principal, body)
    return quote


@router.post("/start")
@limiter.limit("5/minute")
async def start(request: Request, response: Response, project_id: Label, body: Approval, principal: Principal):
    _private(response)
    if not body.confirm or (body.program.mode == "embedding" and not body.allow_external):
        raise HTTPException(422, "실측 및 외부 전송 범위를 먼저 승인하세요.")
    state, (quote, docs, questions, alternatives) = await _validated(project_id, principal, body)
    if quote["quote_id"] != body.quote_id:
        raise HTTPException(409, "파일, 단가 또는 계획이 달라졌습니다. 조건을 다시 확인하세요.")
    if (body.max_cost_microusd < quote["budget"]["max_cost_microusd"]
            or body.max_tokens < quote["budget"]["max_tokens"]):
        raise HTTPException(422, "승인한 토큰 또는 비용 한도가 부족합니다.")
    db = _get_conversation_db()
    try:
        with _account_guard(principal):
            result, fresh = ledger.create(db, project_id, _owner(principal), state, quote, questions, {
                "max_tokens": body.max_tokens, "max_cost_microusd": body.max_cost_microusd,
            })
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from None
    if fresh:
        task = asyncio.create_task(asyncio.to_thread(_measure, db, (project_id, principal, result["id"]), docs, questions, alternatives))
        _jobs.add(task)
        task.add_done_callback(_jobs.discard)
    return result


def _decision(data, identity):
    r, p, u = data["result"], data["program"], data["usage"]
    label = {"supported": "목표 지지", "missed": "기준 미달", "inconclusive": "근거 부족"}[r["verdict"]]
    h = r["hypothesis"]
    return {
        "status": "experiment_result", "evidence": [],
        "text": "\n".join([
            f"검색 실측 · {p['title']} · {label} · {r['count']}문항",
            f"정답 수 {r['baseline_correct']} → {r['candidate_correct']} · 차이 {r['delta_pp']:+.2f}%p",
            f"95% 구간 [{r['ci_low_pp']:.2f}, {r['ci_high_pp']:.2f}]%p · McNemar p={r['p_value']:.5g}",
            f"검색 p95 {r['baseline_p95_ms']:.3f} → {r['candidate_p95_ms']:.3f}ms · API {u['tokens']}토큰",
            *([f"후보 누락 {r['audit']['missed_shortlist']}건 · 후보 내 오답 {r['audit']['within_shortlist_misses']}건"]
              if "audit" in r else []),
            "후속 가설 · " + h["question"], "변경점 · " + h["change"], "실측 ID · " + identity,
        ]),
        "plan": {
            "hypothesis": p["title"], "baseline": data["baseline"],
            "controls": f"{data['model_version']} · 상위 {p['top_k']}개 · 임계값 {p['threshold']} · {data['protocol']}",
            "success_criteria": h["falsifier"],
        },
    }


def _resolve(db, project_id, principal, identity, action, body):
    with write(db) as conn:
        row = ledger.fetch(conn, project_id, _owner(principal), identity)
        data = json.loads(row["details"])
        if action == "stop":
            if row["status"] not in ("running", "stopped"):
                raise Conflict("이미 종료된 실측입니다.")
            data["reason"] = "사용자가 중단했습니다. 이미 전송된 요청은 취소되지 않을 수 있습니다."
            return ledger.save(conn, row, data, "stopped")
        if row["status"] != "completed":
            raise Conflict("완료된 실측만 기록할 수 있습니다.")
        if data["recorded"]:
            return ledger.save(conn, row, data, "completed")
        if ledger.stale(row) or body.revision != row["revision"]:
            raise Conflict(CONFLICT)
        current = conn.execute("SELECT document FROM project_workspaces WHERE project_id=?", (project_id,)).fetchone()
        book = json.loads(current[0]) if current else {}
        now = stamp(time.time())
        decisions = book.setdefault("decisions", [])
        if len(decisions) >= 100:
            raise HTTPException(422, "프로젝트당 판단 기록 100건까지 저장할 수 있습니다.")
        decisions.append({**_decision(data, identity), "created_at": now})
        book["evidence_saved_at"] = now
        conn.execute(
            """INSERT INTO project_workspaces(project_id,document,revision) VALUES (?,?,?)
               ON CONFLICT(project_id) DO UPDATE SET document=excluded.document, revision=excluded.revision""",
            (project_id, encode(book), row["revision"] + 1),
        )
        data["recorded"] = True
        return ledger.save(conn, row, data, "completed")


@router.post("/{benchmark_id}/{action}")
async def resolve_benchmark(project_id: Label, benchmark_id: Label, action: Literal["record", "stop"],
                            body: Confirmation, principal: Principal, response: Response):
    _private(response)
    if not body.confirm:
        raise HTTPException(422, "작업을 직접 확인해 주세요.")
    try:
        with _account_guard(principal):
            benchmark = _resolve(_get_conversation_db(), project_id, principal, benchmark_id, action, body)
    except LookupError:
        raise HTTPException(404, "실측 기록을 찾을 수 없습니다.") from None
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from None
    result = {"benchmark": benchmark}
    if action == "record":
        state = _state(project_id, principal)
        result["workspace"] = await _render(principal, state, state["data"], state["revision"])
    return result
