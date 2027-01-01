"""Link a private research thread and selected, server-observed papers to one project."""
import re
from datetime import datetime, timezone
from hashlib import sha256
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from .bookmarks import _account_guard, _belongs
from .deps.middleware import limiter
from .deps.storage import _get_bookmark_db, _get_conversation_db
from .project_workspace import CONFLICT, _private
from .research_agent import PrivateAgentRoute
from .research_projects import Label, Principal, ProjectBody

router = APIRouter(prefix="/research-projects", tags=["research-projects"], route_class=PrivateAgentRoute)
Revision = Annotated[int, Field(ge=1, le=2**53 - 1)]


class StartThread(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    mode: Literal["auto", "discuss", "search"] = "auto"
    new_project: bool = False
    project_id: Label | None = None
    project_revision: Revision | None = None

    @model_validator(mode="after")
    def target(self):
        if (self.project_id is None) != self.new_project or (self.project_revision is None) != self.new_project:
            raise ValueError("Choose one project")
        return self


class SaveResults(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    project_revision: Revision
    conversation_id: Label
    search_seq: Revision
    paper_indices: list[Annotated[int, Field(ge=1)]] = Field(min_length=1, max_length=4)


def _target(db, project_id, owner, revision):
    project = db.owned_project(project_id, *owner)
    if not project:
        raise HTTPException(404, "프로젝트를 찾을 수 없습니다.")
    if project.pop("revision") != revision:
        raise HTTPException(409, CONFLICT)
    try:
        return ProjectBody.model_validate(project).model_dump()
    except ValidationError as exc:
        raise HTTPException(409, "프로젝트 연결 정보와 질문을 확인하세요.") from exc


def _capacity(entries, additional):
    if len(entries) + additional > 500:
        raise HTTPException(409, "프로젝트 자료는 500건까지 연결할 수 있습니다.")


@router.post("/conversations", status_code=201)
@limiter.limit("20/minute")
def start_thread(request: Request, response: Response, body: StartThread, principal: Principal):
    _private(response)
    db = _get_conversation_db()
    owner = (principal.username, principal.account_incarnation)
    with _account_guard(principal):
        if body.new_project:
            project = ProjectBody(name=body.message[:60].strip(), questions=body.message).model_dump()
        else:
            project = _target(db, body.project_id, owner, body.project_revision)
        _capacity(project["entries"], 1)
        result = db.start_project_thread(*owner, body.project_id, body.project_revision or 0,
                                         project, body.message, body.mode)
        if not result:
            raise HTTPException(409, CONFLICT)
        return result


def _selection(db, owner, project_id, project, body):
    from app.assistant.turn_runner import _latest_search_block

    cid = body.conversation_id
    if {"kind": "history", "id": cid} not in project["entries"] or not db.owns_active(cid, *owner):
        raise HTTPException(404, "연결된 대화를 찾을 수 없습니다.")
    thread = db.get_conversation(cid, *owner)
    turns = thread["turns"] if thread else []
    if not turns or not any(b.get("type") == "project_thread" and b.get("project_id") == project_id
                            for b in turns[0]["blocks"]):
        raise HTTPException(404, "이 프로젝트에서 시작한 대화가 아닙니다.")
    latest = _latest_search_block(turns)
    anchor = next((t for t in turns if t["seq"] == body.search_seq), None)
    indices = body.paper_indices
    if (not latest or not anchor or _latest_search_block([anchor]) is not latest
            or len(set(indices)) != len(indices) or max(indices) > len(latest["papers"])):
        raise HTTPException(409, "최근 검색 결과에서 논문을 다시 선택해 주세요.")
    return [latest["papers"][i - 1] for i in indices]


def _bookmark(body, rank, paper, owner):
    # A lost response or an interrupted cross-store write must not create another bookmark.
    origin = f"{body.conversation_id}/{body.search_seq}/{rank}"
    bid = "bm_" + sha256(origin.encode()).hexdigest()[:32]
    title = str(paper.get("title") or "").strip()[:500]
    if not title:
        raise HTTPException(409, "논문 제목을 확인할 수 없습니다.")
    fields = ("year", "venue", "journal", "doi", "arxiv_id", "openalex_id",
              "semantic_scholar_id", "pmid", "url", "pdf_url", "source", "result_key")
    selected = {key: paper[key] for key in fields if isinstance(paper.get(key), (str, int))}
    selected["title"] = title
    authors = paper.get("authors")
    selected["authors"] = [a[:300] for a in authors[:200] if isinstance(a, str)] if isinstance(authors, list) else []
    if isinstance(paper.get("abstract"), str):
        selected["abstract"] = paper["abstract"][:30000]
    return {
        "id": bid, "username": owner[0], "account_incarnation": owner[1], "title": title,
        "topic": "연구 대화", "num_papers": 1, "papers": [selected], "report_markdown": "",
        "source_conversation_ids": [body.conversation_id], "created_at": datetime.now(timezone.utc).isoformat(),
        "session_id": "", "query": "", "tags": [],
    }


@router.post("/{project_id}/papers")
@limiter.limit("20/minute")
def save_results(request: Request, response: Response, project_id: Label, body: SaveResults, principal: Principal):
    _private(response)
    db = _get_conversation_db()
    owner = (principal.username, principal.account_incarnation)
    with _account_guard(principal) as account:
        revision = body.project_revision
        project = _target(db, project_id, owner, revision)
        papers = _selection(db, owner, project_id, project, body)
        records = [_bookmark(body, rank, paper, owner) for rank, paper in zip(body.paper_indices, papers, strict=True)]
        links = [{"kind": "saved", "id": record["id"]} for record in records]
        added = [link for link in links if link not in project["entries"]]
        _capacity(project["entries"], len(added))
        # Keep existing notes intact. A retry repairs any missing links without duplicating records.
        with _get_bookmark_db().transaction() as tx:
            for record in records:
                prior = tx.get_by_id(record["id"])
                if prior is None:
                    tx.upsert(record)
                elif not _belongs(prior, principal, account):
                    raise HTTPException(404, "자료를 확인할 수 없습니다.")
            # A failed project compare-and-swap rolls back the pending bookmark writes.
            if added:
                project["entries"].extend(added)
                if not db.write_project(*owner, project, project_id, revision):
                    raise HTTPException(409, CONFLICT)
                revision += 1
        return {"project_revision": revision, "bookmark_ids": [link["id"] for link in links]}


# Only a direct request by the user can read measurements. Model output and paper text
# never select this operation. No model or search provider receives the resulting numbers.
_MEASURE_REQUEST = re.compile(
    r"(?:(?:이|우리|내)\s*)?(?:프로젝트(?:에|의)?\s*)?(?:저장(?:한|된)\s*|기록한\s*)?"
    r"(?:실험\s*(?:결과|값|기록|수치|측정값)|측정값)(?:을|를|이|가|은|는)?\s*"
    r"(?:(?:다시|좀)\s*)?(?:(?:검토|검산|비교|확인|분석)(?:해\s*(?:줘|주세요|봐|줄래|줄래요)?)?"
    r"|어때(?:요)?|(?:수치\s*)?목표(?:를)?\s*(?:충족했|달성했|넘었)(?:어|나요|는지\s*확인해\s*줘))"
    r"[.?!？]*"
)


def requests_measurement(message: str) -> bool:
    return bool(_MEASURE_REQUEST.fullmatch(message.strip()))


async def measurement_reply(project_id: str, conversation_id: str, principal: Principal, message: str) -> str:
    """Apply the same scope, source validation and paired arithmetic as the lab."""
    from .project_workspace import _state
    from .research_workflow import WorkflowRequest, _run

    try:
        state = _state(project_id, principal)
        db = _get_conversation_db()
        if ({"kind": "history", "id": conversation_id} not in state["entries"]
                or not db.owns_active(conversation_id, principal.username, principal.account_incarnation)):
            return "이 대화가 프로젝트와 연결되어 있지 않습니다. 연구실에서 연결 상태를 확인해 주세요."
        if not state["data"].get("experiment"):
            return "아직 저장한 실험이 없습니다. AI 연구실의 ‘실험과 판단’에서 기준과 후보, 반복 측정값을 먼저 기록해 주세요."
        body = WorkflowRequest(revision=state["revision"], project_revision=state["project_revision"],
                               goal=message[:500], use_experiment=True)
        result, _, _ = await _run(project_id, principal, body)
    except HTTPException:
        return "실험 기록이나 연결된 근거를 확인할 수 없습니다. 연구실에서 최신 상태를 확인한 뒤 다시 요청해 주세요."
    m = result["measurement"]
    title = {"met": "수치 목표 충족", "missed": "수치 목표 미달", "pending": "판정 보류"}[m["status"]]
    lines = [f"**{title}** · {m['completed']}/{m['planned']}회 측정"]
    if m["completed"]:
        lines.append(f"기준 평균 {m['baseline_mean']} → 후보 평균 {m['candidate_mean']} (차이 {m['delta']})")
    if m["status"] == "pending":
        lines.append(m["reason"])
    else:
        lines.append(f"개선 {m['improved']}회 · 하락 {m['declined']}회 · 동일 {m['tied']}회")
    lines.append("저장된 측정값만 산술 비교했습니다. 통계적 유의성이나 가설의 참·거짓은 별도로 검증해야 합니다.")
    return "\n\n".join(lines)
