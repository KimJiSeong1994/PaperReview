"""Owner-approved, read-only report sharing with revocable links."""

from datetime import datetime, timedelta, timezone
import hashlib
import json
import secrets
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from .bookmarks import _account_guard, _belongs, _get_owned
from .deps import limiter
from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.storage import _get_bookmark_db

router = APIRouter(prefix="/api", tags=["share"])


class CreateShareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["snapshot", "live"] = "snapshot"
    expires_in_days: int = Field(default=30, strict=True, ge=1, le=90)
    include_report: StrictBool = True
    include_papers: StrictBool = True
    include_highlights: StrictBool = False
    include_highlight_memos: StrictBool = False
    include_notes: StrictBool = False
    preview_revision: str | None = None

    @model_validator(mode="after")
    def validate_scope(self):
        if self.include_highlight_memos and not self.include_highlights:
            raise ValueError("하이라이트와 함께 메모를 선택해 주세요.")
        if not any((self.include_report, self.include_papers, self.include_highlights, self.include_notes)):
            raise ValueError("공개할 항목을 선택해 주세요.")
        return self


def _strings(record: dict, *names: str) -> dict:
    return {key: record[key] for key in names if isinstance(record.get(key), str)}


def _public_content(bookmark: dict, scope: dict) -> dict:
    """Allowlist nested fields too. Query, account IDs, projects and local paths stay private."""
    result = _strings(bookmark, "title", "created_at")
    papers = []
    if scope.get("include_papers") is True:
        for paper in bookmark.get("papers") or []:
            if not isinstance(paper, dict):
                continue
            item = _strings(paper, "title", "doi", "year")
            for key in ("url", "pdf_url"):
                if isinstance(paper.get(key), str) and paper[key].startswith("https://"):
                    item[key] = paper[key]
            if isinstance(paper.get("year"), int):
                item["year"] = paper["year"]
            if isinstance(paper.get("authors"), list):
                item["authors"] = [author for author in paper["authors"] if isinstance(author, str)]
            papers.append(item)
    result.update(papers=papers, num_papers=len(papers))
    if scope.get("include_report") is True:
        result.update(_strings(bookmark, "report_markdown"))
    if scope.get("include_notes") is True:
        result.update(_strings(bookmark, "notes"))
    if scope.get("include_highlights") is True:
        highlights = []
        for mark in bookmark.get("highlights") or []:
            if not isinstance(mark, dict) or not isinstance(mark.get("text"), str) or not mark["text"]:
                continue
            item = {"id": str(len(highlights) + 1), **_strings(mark, "text", "color", "section")}
            if scope.get("include_highlight_memos") is True:
                item.update(_strings(mark, "memo"))
            highlights.append(item)
        result["highlights"] = highlights
    return result


def _preview(bookmark: dict, settings: CreateShareRequest) -> dict:
    scope = settings.model_dump(exclude={"preview_revision"})
    content = _public_content(bookmark, scope)
    if not any(content.get(key) for key in ("report_markdown", "papers", "highlights", "notes")):
        raise HTTPException(status_code=422, detail="선택한 항목에 공유할 내용이 없습니다.")
    # A concurrent edit or a changed option invalidates the owner's preview.
    payload = json.dumps([content, scope], ensure_ascii=False, sort_keys=True)
    return {"content": content, "revision": hashlib.sha256(payload.encode()).hexdigest()}


@router.post("/bookmarks/{bookmark_id}/share/preview")
async def preview_share_link(
    bookmark_id: str, request: CreateShareRequest,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    return _preview(_get_owned(bookmark_id, principal), request)


@router.post("/bookmarks/{bookmark_id}/share")
async def create_share_link(
    bookmark_id: str,
    request: CreateShareRequest = CreateShareRequest(),
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Create or replace one link. Store only approved content for a snapshot."""
    token = f"sh_{secrets.token_urlsafe(16)}"
    now = datetime.now(timezone.utc)
    info = {
        "token": token, "share_url": f"/share/{token}",
        "created_at": now.isoformat(),
        "expires_at": (now + timedelta(days=request.expires_in_days)).isoformat(),
        **request.model_dump(exclude={"preview_revision"}),
    }
    with _account_guard(principal) as account, _get_bookmark_db().transaction() as tx:
        bookmark = tx.get_by_id(bookmark_id)
        if not bookmark or not _belongs(bookmark, principal, account):
            raise HTTPException(status_code=404, detail="Bookmark not found")
        preview = _preview(bookmark, request)
        if request.preview_revision is not None and request.preview_revision != preview["revision"]:
            raise HTTPException(status_code=409, detail="내용이 변경됐습니다. 다시 미리보기 해 주세요.")
        bookmark["share"] = info
        tx.upsert(bookmark)
        if request.mode == "snapshot":
            tx.save_share_snapshot(bookmark_id, token, preview["content"])
    return info


@router.delete("/bookmarks/{bookmark_id}/share")
async def revoke_share_link(
    bookmark_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    with _account_guard(principal) as account, _get_bookmark_db().transaction() as tx:
        bookmark = tx.get_by_id(bookmark_id)
        if not bookmark or not _belongs(bookmark, principal, account) or "share" not in bookmark:
            raise HTTPException(status_code=404, detail="Share link not found")
        del bookmark["share"]
        tx.upsert(bookmark)
    return {"success": True, "message": "Share link revoked"}


@router.get("/shared/{share_token}")
@limiter.limit("30/minute")
async def get_shared_bookmark(share_token: str, request: Request, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    bookmark = _get_bookmark_db().get_by_share_token(share_token)
    share = (bookmark or {}).get("share") or {}
    if not bookmark or share.get("token") != share_token:
        raise HTTPException(status_code=404, detail="Shared bookmark not found")
    try:
        expiry = datetime.fromisoformat(share.get("expires_at") or "")
    except (TypeError, ValueError):
        raise HTTPException(status_code=410, detail="Share link has expired") from None
    if expiry <= datetime.now(expiry.tzinfo):
        raise HTTPException(status_code=410, detail="Share link has expired")

    if share.get("mode") == "snapshot":
        snapshot = bookmark.get("share_snapshot")
        if not isinstance(snapshot, dict):
            raise HTTPException(status_code=410, detail="Snapshot unavailable")
        return _public_content(snapshot, share)
    if share.get("mode") == "live":
        return _public_content(bookmark, share)
    # Legacy links never collected consent for private notes or annotations.
    return _public_content(bookmark, {"include_report": True, "include_papers": True})
