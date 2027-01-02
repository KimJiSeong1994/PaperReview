"""A project's manuscript record: the draft, its claims, review rounds and a submission checklist.

The draft text stays in the owner's document store. This record keeps the owner's
statements and review comments whose quotes were found in the draft. Reviews are
written by the owner's own agents; the server only verifies and stores them.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

from app.assistant.manuscript_rubric import CHECKLIST, PROFILES, ROLES, SOURCES, rubric
from app.assistant.manuscript_text import QUOTE_MAX, QUOTE_MIN, Draft, ledger, lint
from src.storage import manuscripts
from .bookmarks import _account_guard
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db
from .project_workspace import EvidenceKey, _private
from .research_agent import PrivateAgentRoute
from .research_projects import Label, Principal

MAX_CLAIMS, MAX_ROUNDS, MAX_FINDINGS = 12, 20, 40
STALE = "원고 기록이 다른 곳에서 변경되었습니다. 다시 불러오세요."
_ITEMS = {item["id"] for item in CHECKLIST}


class _Route(PrivateAgentRoute):
    detail = (f"요청 형식을 확인하세요. 주장 {MAX_CLAIMS}건·400자, 인용 {QUOTE_MIN}~{QUOTE_MAX}자, 의견 600자, "
              f"제안 400자, 답변 1,500자, 회차당 지적 {MAX_FINDINGS}건까지 저장할 수 있습니다.")


router = APIRouter(prefix="/research-projects/{project_id}/manuscript", tags=["research-projects"],
                   route_class=_Route)
Quote = Annotated[str, StringConstraints(strip_whitespace=True, max_length=QUOTE_MAX)]


def _text(limit, minimum=0):
    return Annotated[str, StringConstraints(strip_whitespace=True, min_length=minimum, max_length=limit)]


class _Quoted(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quote: Quote = ""

    @model_validator(mode="after")
    def findable(self):
        if self.quote and len(self.quote) < QUOTE_MIN:
            raise ValueError("a quote must be long enough to identify one place")
        return self


class Claim(_Quoted):
    id: Annotated[str, StringConstraints(pattern=r"^[a-z0-9]{1,16}$")]
    text: _text(400, 1)
    evidence: list[EvidenceKey] = Field(default_factory=list, max_length=4)
    # The author's own evidence: a table number, a result file, a filter. Notebook cards hold other people's papers.
    support: _text(300) = ""


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: Literal["", "yes", "no", "na"]
    note: _text(300) = ""


class Reply(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["open", "fixed", "rebutted", "deferred"]
    note: _text(1500) = ""


class Record(BaseModel):
    """Every field is optional. An omitted field keeps its stored value."""
    model_config = ConfigDict(extra="forbid")
    document_id: Label | Literal[""] | None = None
    profile: str | None = Field(default=None, max_length=24)
    # "" follows the submission type. Venues of one type differ, so the author can say which it is.
    blind: Literal["", "yes", "no"] | None = None
    message: _text(300) | None = None
    claims: list[Claim] | None = Field(default=None, max_length=MAX_CLAIMS)
    checklist: dict[str, Answer] | None = Field(default=None, max_length=len(_ITEMS))
    responses: dict[str, Reply] | None = Field(default=None, max_length=MAX_ROUNDS * MAX_FINDINGS)

    @model_validator(mode="after")
    def distinct(self):
        claims = self.claims or []
        if len({c.id for c in claims}) != len(claims) or any(len(set(c.evidence)) != len(c.evidence) for c in claims):
            raise ValueError("claims and their evidence must be listed once")
        return self


class Finding(_Quoted):
    role: Annotated[str, StringConstraints(pattern=r"^[a-z]{1,16}$")]
    check: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9-]{0,16}$")] = ""
    severity: Literal["critical", "major", "minor"]
    comment: _text(600, 1)
    suggestion: _text(400) = ""
    basis: Literal["verified", "inferred"]


class Round(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0, le=2**53 - 1)
    confirm: StrictBool
    team: Literal["advisor", "peer"]
    label: _text(80) = ""
    summary: _text(1200) = ""
    findings: list[Finding] = Field(min_length=1, max_length=MAX_FINDINGS)


def _owner(principal):
    return principal.username, principal.account_incarnation


def _load(project_id, principal):
    with _account_guard(principal):
        db = _get_conversation_db()
        record = manuscripts.read(db, project_id, _owner(principal))
        workspace = db.read_workspace(project_id, *_owner(principal))
        if record is None or workspace is None:  # the project can be deleted between the two reads
            raise HTTPException(404, "프로젝트를 찾을 수 없습니다.")
        cards = workspace["data"].get("cards", [])
        record["keys"] = {card["key"] for card in cards}
        record["doc"] = _document(db, principal, record["data"].get("document_id"))
    return record


def _document(db, principal, document_id):
    # Reading the draft restarts its 30-day retention, like opening any stored document.
    return db.use_document(document_id, *_owner(principal)) if document_id else None


def _save(project_id, principal, record, data):
    with _account_guard(principal):
        saved = manuscripts.save(_get_conversation_db(), project_id, _owner(principal), record["revision"], data)
    if not saved:
        raise HTTPException(409, STALE)
    return _view({**record, "data": data, "revision": record["revision"] + 1})


def _view(record):
    data, doc = record["data"], record["doc"]
    draft = Draft(doc["pages"]) if doc else None
    profile = data.get("profile", "general")
    if profile not in PROFILES:  # a retired type must not lock the record
        profile = "general"
    blind = {"yes": True, "no": False}.get(data.get("blind", ""), PROFILES[profile]["blind"])
    claims = [{"support": "", **claim} for claim in data.get("claims", [])]
    answers = data.get("checklist", {})
    rounds = [{
        **{key: item[key] for key in ("id", "team", "label", "summary", "created_at")},
        # A round reviewed another version when the draft has changed since.
        "current": item["digest"] == (draft.digest if draft else ""),
        "findings": [{**f, "present": draft.locate(f["quote"]) is not None if draft and f["quote"] else None}
                     for f in item["findings"]],
    } for item in data.get("rounds", [])]
    return {
        "revision": record["revision"], "profile": profile, "message": data.get("message", ""),
        "blind": data.get("blind", ""), "blind_review": blind,
        "profiles": [{"id": key, **value} for key, value in PROFILES.items()],
        "roles": {team: [{"id": role["id"], "label": role["label"]} for role in roles] for team, roles in ROLES.items()},
        "document": {"id": data["document_id"], "title": doc["title"] if doc else "", "available": bool(doc),
                     "page_count": len(doc["pages"]) if doc else 0,
                     "char_count": sum(map(len, doc["pages"])) if doc else 0} if data.get("document_id") else None,
        "claims": [{**c, "page": draft.locate(c["quote"]) if draft and c["quote"] else None} for c in claims],
        "lint": (lint(draft, blind=blind) if draft else []) + ledger(claims, record["keys"], draft),
        "rounds": rounds,
        "checklist": [{"id": item["id"], "text": item["text"], "why": item["why"],
                       "source": SOURCES[item["source"]][0], "url": SOURCES[item["source"]][2],
                       **answers.get(item["id"], {"answer": "", "note": ""})}
                      for item in CHECKLIST if profile in item["profiles"] and (blind or not item.get("blind"))],
    }


@router.get("")
@limiter.limit("120/minute")
def manuscript(request: Request, response: Response, project_id: Label, principal: Principal):
    _private(response)
    return _view(_load(project_id, principal))


@router.get("/rubric")
def review_rubric(project_id: Label, principal: Principal, response: Response):
    """The roles and checks a review team applies, with the source of each check."""
    _private(response)
    _load(project_id, principal)
    return rubric()


@router.put("")
@limiter.limit("30/minute")
def save_manuscript(request: Request, response: Response, project_id: Label, body: Record,
                    principal: Principal, revision: int = Query(ge=0, le=2**53 - 1)):
    _private(response)
    record = _load(project_id, principal)
    if record["revision"] != revision:
        raise HTTPException(409, STALE)
    old = record["data"]
    data = {**old, **body.model_dump(exclude_none=True, exclude={"responses"})}
    if body.profile is not None and body.profile not in PROFILES:
        raise HTTPException(422, "투고 유형을 다시 선택하세요.")
    if body.checklist is not None:
        if not set(body.checklist) <= _ITEMS:
            raise HTTPException(422, "점검 항목을 다시 불러오세요.")
        # The view hides other submission types' items, so a save can only speak for the ids it lists.
        data["checklist"] = {**old.get("checklist", {}), **data["checklist"]}
    if data.get("document_id") != old.get("document_id"):
        with _account_guard(principal):
            record["doc"] = _document(_get_conversation_db(), principal, data.get("document_id"))
        if data.get("document_id") and not record["doc"]:
            raise HTTPException(404, "원고 본문이 없거나 보관 기간이 끝났습니다. 원고를 다시 올려 주세요.")
    draft = Draft(record["doc"]["pages"]) if record["doc"] else None
    before = {c["id"]: c for c in old.get("claims", [])}
    known = {key for c in before.values() for key in c["evidence"]}
    for claim in data.get("claims", []):
        # Only what this save adds is verified. A later draft or notebook edit shows up as a finding instead.
        if set(claim["evidence"]) - known - record["keys"]:
            raise HTTPException(409, "근거 노트에 저장한 근거만 주장에 연결할 수 있습니다.")
        changed = claim["quote"] != before.get(claim["id"], {}).get("quote", "")
        if claim["quote"] and changed and (draft is None or draft.locate(claim["quote"]) is None):
            raise HTTPException(409, "주장을 밝힌 문장을 현재 원고에서 찾지 못했습니다. 원고의 문장을 그대로 옮기세요.")
    if body.responses:
        findings = {f["id"]: f for item in data.get("rounds", []) for f in item["findings"]}
        if not set(body.responses) <= set(findings):
            raise HTTPException(409, STALE)
        data["rounds"] = [{**item, "findings": [
            {**f, "response": body.responses[f["id"]].model_dump()} if f["id"] in body.responses else f
            for f in item["findings"]]} for item in data["rounds"]]
    return _save(project_id, principal, record, data)


@router.post("/rounds")
@limiter.limit("20/minute")
def add_round(request: Request, response: Response, project_id: Label, body: Round, principal: Principal):
    """Store one team's review. Every quote must occur in the current draft."""
    _private(response)
    if not body.confirm:
        raise HTTPException(422, "검토 저장을 직접 확인해 주세요.")
    record = _load(project_id, principal)
    rounds = record["data"].get("rounds", [])
    content = body.model_dump(exclude={"revision", "confirm"})
    request_key = hashlib.sha256(json.dumps(content, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    def stored(record):
        return any(item["request"] == request_key and item.get("base") == body.revision
                   for item in record["data"].get("rounds", []))

    if stored(record):
        return _view(record)  # the first response was lost; do not store the round twice
    if record["revision"] != body.revision:
        raise HTTPException(409, STALE)
    roles = [role["id"] for role in ROLES[body.team]]
    if any(f.role not in roles for f in body.findings):
        raise HTTPException(422, "검토 역할은 다음 중 하나여야 합니다: " + ", ".join(roles))
    if len(rounds) >= MAX_ROUNDS:
        raise HTTPException(422, f"검토 회차는 {MAX_ROUNDS}개까지 보관합니다. 지난 회차를 내보낸 뒤 지우고 저장하세요.")
    draft = Draft(record["doc"]["pages"]) if record["doc"] else None
    pages = [draft.locate(f.quote) if draft and f.quote else None for f in body.findings]
    lost = [str(n) for n, (f, page) in enumerate(zip(body.findings, pages, strict=True), 1) if f.quote and page is None]
    if lost and draft is None:
        raise HTTPException(409, "원고가 연결되지 않아 인용문을 확인할 수 없습니다. 원고를 연결하거나 인용 없이 저장하세요.")
    if lost:
        # Name positions only. The submitted text is never echoed back.
        raise HTTPException(422, ", ".join(lost) + "번 지적의 인용문을 현재 원고에서 찾지 못했습니다. 원고의 문장을 그대로 옮기세요.")
    round_id = uuid4().hex[:12]
    item = {
        "id": round_id, "team": body.team, "label": body.label, "summary": body.summary,
        "created_at": datetime.now(timezone.utc).isoformat(), "request": request_key, "base": body.revision,
        "document_id": record["data"].get("document_id", ""), "digest": draft.digest if draft else "",
        "findings": [{**f.model_dump(), "id": f"{round_id}{n:02d}", "page": page, "response": {"status": "open", "note": ""}}
                     for n, (f, page) in enumerate(zip(body.findings, pages, strict=True))],
    }
    try:
        return _save(project_id, principal, record, {**record["data"], "rounds": [*rounds, item]})
    except HTTPException:
        # Two copies of one request can both pass the check above. The one that lost is a retry, not a conflict.
        record = _load(project_id, principal)
        if stored(record):
            return _view(record)
        raise


@router.delete("/rounds/{round_id}")
@limiter.limit("30/minute")
def remove_round(request: Request, response: Response, project_id: Label, round_id: Label, principal: Principal,
                 revision: int = Query(ge=0, le=2**53 - 1)):
    _private(response)
    record = _load(project_id, principal)
    if record["revision"] != revision:
        raise HTTPException(409, STALE)
    rounds = record["data"].get("rounds", [])
    kept = [item for item in rounds if item["id"] != round_id]
    if len(kept) == len(rounds):
        raise HTTPException(404, "검토 회차를 찾을 수 없습니다.")
    return _save(project_id, principal, record, {**record["data"], "rounds": kept})
