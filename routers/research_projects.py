"""Private research collections. A project holds links, never copies of user documents."""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .bookmarks import _account_guard, _belongs
from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.storage import _get_bookmark_db, _get_conversation_db
from .reviews import _session_for_request

router = APIRouter(prefix="/research-projects", tags=["research-projects"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=140)]


class ProjectEntry(BaseModel):
    kind: Literal["history", "saved", "reviews"]
    id: Label


class ProjectBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Label
    goal: str = Field("", max_length=2000)
    findings: str = Field("", max_length=6000)
    conflicts: str = Field("", max_length=3000)
    questions: str = Field("", max_length=3000)
    entries: list[ProjectEntry] = Field(default_factory=list, max_length=500)

    @model_validator(mode="after")
    def distinct_links(self):
        if len({(e.kind, e.id) for e in self.entries}) != len(self.entries):
            raise ValueError("Duplicate research link")
        return self


def _save(body: ProjectBody, principal: AuthenticatedPrincipal, project_id=None, revision=0):
    db = _get_conversation_db()
    owner = (principal.username, principal.account_incarnation)
    with _account_guard(principal) as account:
        current = set()
        if project_id is not None:
            existing = next((p for p in db.list_projects(*owner) if p["id"] == project_id), None)
            if existing is None:
                raise HTTPException(404, "프로젝트를 찾을 수 없습니다.")
            current = {(item["kind"], item["id"]) for item in existing["entries"]}
        # Existing links are just ids. A vanished report must not block editing a project.
        for item in body.entries:
            if (item.kind, item.id) in current:
                continue
            if item.kind == "history":
                allowed = db.owns_active(item.id, *owner)
            else:
                record = (_get_bookmark_db().get_by_id(item.id) if item.kind == "saved"
                          else _session_for_request(item.id))
                allowed = record is not None and _belongs(record, principal, account)
            if not allowed:
                raise HTTPException(404, "선택한 자료가 없거나 접근할 수 없습니다.")
        saved = db.write_project(*owner, body.model_dump(), project_id, revision)
    if saved is None:
        raise HTTPException(409, "다른 화면에서 수정한 프로젝트입니다. 다시 불러오세요.")
    return saved


@router.get("")
def projects(principal: Principal):
    with _account_guard(principal):
        return _get_conversation_db().list_projects(principal.username, principal.account_incarnation)


@router.post("", status_code=201)
def create_project(body: ProjectBody, principal: Principal):
    return _save(body, principal)


@router.put("/{project_id}")
def update_project(project_id: str, body: ProjectBody, principal: Principal, revision: int = Query(ge=1)):
    return _save(body, principal, project_id, revision)


@router.delete("/{project_id}")
def delete_project(project_id: str, principal: Principal, revision: int = Query(ge=1)):
    with _account_guard(principal):
        if not _get_conversation_db().remove_project(
            principal.username, principal.account_incarnation, project_id, revision
        ):
            raise HTTPException(409, "프로젝트를 다시 확인해 주세요.")
    return {"ok": True}
