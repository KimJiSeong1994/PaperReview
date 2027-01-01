"""Owner-only formal review of a bounded argument or a completed paired measurement."""
from __future__ import annotations

import asyncio
from fractions import Fraction
import hashlib
import json
import math
import re
import time
import unicodedata
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import Field, StrictBool, StringConstraints

from app.assistant import research_logic as logic
from app.assistant.research_inference import _inference
from src.storage.research_runs import encode, stamp, write
from .bookmarks import _account_guard
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db
from .project_workspace import CONFLICT, _private, _render, _state
from .research_agent import PrivateAgentRoute, Versioned, _current, _owner
from .research_projects import Label, Principal

router = APIRouter(prefix="/research-projects/{project_id}/workspace/agent/logic",
                   tags=["research-projects"], route_class=PrivateAgentRoute)
Formula = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Symbol = Annotated[str, StringConstraints(pattern=r"^[A-F]$")]
_TITLES = {"entailed": "논리적 귀결", "refuted": "결론의 부정이 귀결됨",
           "undetermined": "전제 부족", "inconsistent": "전제 모순"}
_slots = asyncio.Semaphore(2)


class ArgumentRequest(Versioned):
    title: Label
    labels: dict[Symbol, Label] = Field(max_length=6)
    premises: list[Formula] = Field(max_length=8)
    conclusion: Formula
    benchmark_id: Label | None = None


class RecordRequest(ArgumentRequest):
    check_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    confirm: StrictBool


def _fact(symbol, left, op, right):
    # A common denominator preserves the inequality. Shift a possibly negative
    # confidence bound before encoding it as an unsigned Lean numeral.
    a, b = Fraction(left), Fraction(right)
    denominator = math.lcm(a.denominator, b.denominator)
    return {"symbol": symbol, "left": int(a * denominator), "op": op, "right": int(b * denominator)}


def benchmark_facts(d):
    """Certify comparisons on recorded numbers, never the sampling assumptions or model."""
    r, p = d["result"], d["program"]
    count = r["count"]
    wins, losses = r["wins"], r["losses"]
    if (type(count) is not int or not 2 <= count <= 100
            or any(type(r[k]) is not int or not 0 <= r[k] <= count for k in
                   ("wins", "losses", "both_correct", "both_wrong", "candidate_correct", "baseline_correct"))
            or wins + losses + r["both_correct"] + r["both_wrong"] != count
            or r["candidate_correct"] != wins + r["both_correct"]
            or r["baseline_correct"] != losses + r["both_correct"]
            or not r["baseline_p95_ms"] or r["candidate_p95_ms"] is None):
        raise ValueError("측정 기록의 표본과 지연 시간을 확인하세요.")
    discordant = wins + losses
    denominator = 1 << discordant
    tail = sum(math.comb(discordant, i) for i in range(min(wins, losses) + 1))
    numerator = min(2 * tail, denominator)
    gain = Fraction(p["minimum_gain"])
    before, after = (Fraction(str(r[k])) for k in ("baseline_p95_ms", "candidate_p95_ms"))
    lower = Fraction(str(r["ci_low_pp"]))
    if not 0 <= gain <= 100 or before <= 0 or after < 0 or Fraction(p["max_latency_increase"]) < 0:
        raise ValueError("허용되지 않은 목표 또는 측정값입니다.")
    lo, hi, prob = _inference(wins, losses, count)
    if not all(math.isclose(float(r[k]), v, abs_tol=1e-8, rel_tol=0) for k, v in
               (("ci_low_pp", lo), ("ci_high_pp", hi), ("p_value", prob))):
        raise ValueError("저장된 통계량을 재현할 수 없습니다.")
    if lower != Fraction(str(lo)):
        raise ValueError("신뢰구간 하한이 현재 집계와 일치하지 않습니다.")
    labels = {
        "A": (f"정확도 개선 폭 ≥ {p['minimum_gain']}%p"
              f" · 정답 {r['baseline_correct']}/{count} → {r['candidate_correct']}/{count}"),
        "B": (f"검색 p95 증가율 ≤ {p['max_latency_increase']}%"
              f" · {float(before):.4g} → {float(after):.4g}ms"),
        "C": f"95% 구간 하한이 양수이고 최소 개선 폭 이상 · 하한 {lo:+.5g}%p",
        "D": f"양측 McNemar p값 < 0.05 · p = {numerator / denominator:.6g}",
    }
    # The p-value is recomputed from discordant counts, independently of display rounding.
    facts = [
        _fact("A", 100 * r["candidate_correct"], "ge", 100 * r["baseline_correct"] + gain * count),
        _fact("B", 100 * after, "le", before * (100 + Fraction(p["max_latency_increase"]))),
        _fact("C", lower + 100, "ge" if gain else "gt", gain + 100),
        _fact("D", numerator * 20, "lt", denominator),
    ]
    if "audit" in r:
        if any(type(r["audit"][k]) is not int or not minimum <= r["audit"][k] <= count
               for k, minimum in (("reranked", 0), ("distinct_targets", 1))):
            raise ValueError("정답 문서 또는 재정렬 건수가 잘못되었습니다.")
        labels["E"] = (f"정답 문서 2종 이상, 재정렬 1건 이상 · "
                       f"{r['audit']['distinct_targets']}종, {r['audit']['reranked']}건")
        facts.append(_fact("E", min(r["audit"]["reranked"], r["audit"]["distinct_targets"] - 1), "ge", 1))
    return labels, facts


def _bind(project_id, principal, body):
    labels, facts = {}, []
    if body.benchmark_id:
        with _account_guard(principal):
            rows = _get_conversation_db()._read(
                """SELECT b.details FROM retrieval_benchmarks b JOIN research_projects p ON p.id=b.project_id
                   WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND b.id=? AND b.status='completed'""",
                (project_id, *_owner(principal), body.benchmark_id),
            )
        if not rows:
            raise HTTPException(404, "완료된 검색 실측을 찾을 수 없습니다.")
        try:
            labels, facts = benchmark_facts(json.loads(rows[0]["details"]))
        except (KeyError, ValueError, TypeError, ZeroDivisionError, OverflowError):
            raise HTTPException(422, "실측 기록을 수치 전제로 사용할 수 없습니다.") from None
    if set(body.labels) & set(labels):
        raise HTTPException(422, "실측에 연결된 명제의 뜻은 바꿀 수 없습니다.")
    labels.update(body.labels)
    used = set(re.findall("[A-F]", " ".join([*body.premises, body.conclusion])))
    if not used.issubset(labels):
        raise HTTPException(422, "사용한 명제 기호마다 뜻을 입력하세요.")
    return labels, facts


async def _check(project_id, principal, body, state):
    labels, facts = _bind(project_id, principal, body)
    try:
        async with _slots:
            proof = await asyncio.to_thread(logic.verify_argument, body.premises, body.conclusion, facts=facts)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    definitions = [" ".join(unicodedata.normalize("NFC", labels[v]).split()) for v in proof["variables"]]
    if len(set(definitions)) != len(definitions):
        proof["warnings"].append("같은 뜻을 여러 기호에 입력했습니다. 기호는 독립된 명제로 취급하므로 같은 문장은 한 기호로 통일하세요.")
    result = {
        **body.model_dump(include={"title", "revision", "benchmark_id", "premises", "conclusion"}),
        "labels": labels, "facts": [{**f, "left": str(f["left"]), "right": str(f["right"])} for f in facts],
        **proof,
    }
    binding = json.dumps([project_id, state["project_revision"], result], ensure_ascii=False, sort_keys=True)
    result["check_id"] = hashlib.sha256(binding.encode()).hexdigest()
    return result


@router.get("")
async def history(project_id: Label, principal: Principal, response: Response):
    _private(response)
    _state(project_id, principal)
    with _account_guard(principal):
        rows = _get_conversation_db()._read(
            """SELECT a.id,a.title,a.status,a.created_at FROM argument_checks a
               JOIN research_projects p ON p.id=a.project_id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=? ORDER BY a.created_at DESC""",
            (project_id, *_owner(principal)),
        )
    return {"available": logic.available(), "checks": [dict(row) for row in rows]}


def _existing(project_id, principal, identity):
    with _account_guard(principal):
        rows = _get_conversation_db()._read(
            """SELECT a.details FROM argument_checks a JOIN research_projects p ON p.id=a.project_id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND a.id=?""",
            (project_id, *_owner(principal), identity),
        )
    return json.loads(rows[0]["details"]) if rows else None


@router.get("/{check_id}")
async def read_check(project_id: Label, check_id: Label, principal: Principal, response: Response):
    _private(response)
    found = _existing(project_id, principal, check_id)
    if not found:
        raise HTTPException(404, "기록을 찾을 수 없습니다.")
    return found


@router.post("/check")
@limiter.limit("12/minute")
async def check(request: Request, response: Response, project_id: Label, body: ArgumentRequest, principal: Principal):
    _private(response)
    state = _current(project_id, principal, body)
    result = await _check(project_id, principal, body, state)
    if _current(project_id, principal, body)["project_revision"] != state["project_revision"]:
        raise HTTPException(409, CONFLICT)
    return result


@router.post("/record")
@limiter.limit("10/minute")
async def record(request: Request, response: Response, project_id: Label, body: RecordRequest, principal: Principal):
    _private(response)
    if not body.confirm:
        raise HTTPException(422, "기록할 논증을 확인하세요.")
    result = _existing(project_id, principal, body.check_id)
    if result is not None:
        original_labels = {k: v for k, v in result["labels"].items() if k not in {f["symbol"] for f in result["facts"]}}
        if (original_labels != body.labels or any(result[k] != getattr(body, k)
                for k in ("title", "revision", "benchmark_id", "premises", "conclusion"))):
            raise HTTPException(409, "이미 기록된 논증과 입력이 다릅니다.")
    if result is None:
        state = _current(project_id, principal, body)
        result = await _check(project_id, principal, body, state)
        if result["lean_status"] != "verified" or result["check_id"] != body.check_id:
            raise HTTPException(409, "현재 입력과 일치하는 Lean 검증 결과가 필요합니다.")
        now = stamp(time.time())
        book = state["data"]
        decisions = book.setdefault("decisions", [])
        if len(decisions) >= 100:
            raise HTTPException(422, "판단 이력은 최대 100건입니다.")
        decisions.append({
            "status": "proposed" if result["status"] == "entailed" else "deferred",
            "created_at": now, "evidence": [],
            "text": (f"Lean 논증 검증 · {_TITLES[result['status']]}\n{body.title}\n"
                     f"결론 {body.conclusion} · 제시한 전제에 한정합니다.\n검증 ID · {body.check_id}"),
            "plan": {"hypothesis": body.title, "baseline": "", "controls": " / ".join(body.premises),
                     "success_criteria": body.conclusion},
        })
        book["evidence_saved_at"] = now
        with _account_guard(principal), write(_get_conversation_db()) as conn:
            current = conn.execute(
                """SELECT p.revision,COALESCE(w.revision,0) FROM research_projects p
                   LEFT JOIN project_workspaces w ON p.id=w.project_id
                   WHERE p.id=? AND p.username=? AND p.account_incarnation=?""",
                (project_id, *_owner(principal)),
            ).fetchone()
            if not current or tuple(current) != (state["project_revision"], state["revision"]):
                raise HTTPException(409, CONFLICT)
            conn.execute(
                """INSERT INTO argument_checks(id,project_id,title,status,created_at,details)
                   VALUES (?,?,?,?,?,?)""",
                (body.check_id, project_id, body.title, result["status"], now, encode(result)),
            )
            conn.execute(
                """INSERT INTO project_workspaces(project_id,document,revision) VALUES (?,?,?)
                   ON CONFLICT(project_id) DO UPDATE SET document=excluded.document,revision=excluded.revision""",
                (project_id, encode(book), body.revision + 1),
            )
    live = _state(project_id, principal)
    return {"check": result, "workspace": await _render(principal, live, live["data"], live["revision"])}
