"""Personal soul endpoints (USER.md profile + memories).

  GET    /api/me/soul                  profile, memories, rendered markdown and settings
  PUT    /api/me/soul                  replace the USER.md profile
  DELETE /api/me/soul/memories/{id}    forget one memory
  DELETE /api/me/soul                  forget everything
  DELETE /api/me/memory/sources/{id}   forget what one conversation taught; the conversation stays
  PUT    /api/me/memory/settings       turn automatic learning on or off
  GET    /api/me/research-profile      derived research profile card (no UI; recommendations/newsletter)
"""

import logging
from typing import Any, Dict, List

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from src.storage.soul_db import MAX_USER_MD, render_markdown
from .bookmarks import _account_guard
from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db, _get_soul_db
from .project_workspace import _private
from .research_agent import PrivateAgentRoute

logger = logging.getLogger(__name__)

# Successes get `no-store` from _private, errors from PrivateAgentRoute.
router = APIRouter(prefix="/api/me/soul", tags=["soul"], route_class=PrivateAgentRoute,
                   dependencies=[Depends(_private)])
memory_router = APIRouter(prefix="/api/me/memory", tags=["soul"], route_class=PrivateAgentRoute,
                          dependencies=[Depends(_private)])
profile_router = APIRouter(prefix="/api/me", tags=["soul"], route_class=PrivateAgentRoute,
                           dependencies=[Depends(_private)])


class UserMdRequest(BaseModel):
    user_md: str = Field(max_length=MAX_USER_MD)


class MemorySettingsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    auto_learn: StrictBool


def _source_titles(principal: AuthenticatedPrincipal, memories: List[Dict[str, Any]]) -> Dict[str, str]:
    """Titles of the caller's conversations the memories came from; {} when they cannot be read."""
    ids = list({m["source_conversation_id"] for m in memories if m["source_conversation_id"]})
    try:
        return _get_conversation_db().titles(ids, principal.username, principal.account_incarnation)
    except Exception as exc:
        logger.warning("memory source titles unavailable: %s", type(exc).__name__)
        return {}


@router.get("")
async def get_soul(principal: AuthenticatedPrincipal = Depends(get_authenticated_principal)):
    """Return the caller's profile, memories, the rendered USER.md/MEMORY.md text and the memory settings."""
    db = _get_soul_db()
    soul = db.get_soul(principal.username, principal.account_incarnation)
    titles = _source_titles(principal, soul["memories"])
    return {
        "user_md": soul["user_md"],
        "memories": [
            {**{k: m[k] for k in ("id", "kind", "text", "created_at", "hits", "source_conversation_id")},
             "source_title": titles.get(m["source_conversation_id"])}
            for m in soul["memories"]
        ],
        "markdown": render_markdown(soul),
        "settings": db.get_settings(principal.username, principal.account_incarnation),
    }


@router.put("")
@limiter.limit("10/minute")
async def put_user_md(
    request: Request, body: UserMdRequest, background: BackgroundTasks,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Replace the caller's USER.md profile."""
    from app.assistant.turn_runner import refresh_profile

    with _account_guard(principal):
        stored = _get_soul_db().set_user_md(principal.username, principal.account_incarnation, body.user_md)
    background.add_task(refresh_profile, principal)  # calls a model, so never inside the guard
    return {"user_md": stored}


@router.delete("/memories/{memory_id}")
async def delete_memory(
    memory_id: str, background: BackgroundTasks,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Forget one of the caller's memories."""
    from app.assistant.turn_runner import refresh_profile

    deleted = _get_soul_db().delete_memory(memory_id, principal.username, principal.account_incarnation)
    # Also on a miss, which drops a profile build in progress; an HTTPException would lose this task.
    background.add_task(refresh_profile, principal)
    if not deleted:
        return JSONResponse({"detail": "메모리를 찾을 수 없습니다"}, status_code=404,
                            headers={"Cache-Control": "private, no-store"})
    return {"ok": True}


@router.delete("")
async def clear_soul(principal: AuthenticatedPrincipal = Depends(get_authenticated_principal)):
    """Forget the caller's profile and all memories."""
    return {"deleted": _get_soul_db().clear(principal.username, principal.account_incarnation)}


@memory_router.put("/settings")
async def put_memory_settings(
    body: MemorySettingsRequest, principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Turn automatic learning on or off; existing memories stay and are still used."""
    with _account_guard(principal):
        return _get_soul_db().update_settings(principal.username, principal.account_incarnation, body.auto_learn)


@memory_router.delete("/sources/{source}")
async def forget_source(
    source: str, background: BackgroundTasks,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Forget what the assistant learned from one of the caller's conversations; the conversation stays."""
    from app.assistant.turn_runner import refresh_profile

    deleted = _get_soul_db().forget_conversation(principal.username, principal.account_incarnation, source)
    background.add_task(refresh_profile, principal)
    return {"deleted": deleted}


@profile_router.get("/research-profile")
@limiter.limit("30/minute")
async def get_research_profile(
    request: Request, principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Return ``{profile}``: the caller's derived research profile (rebuilt if stale), or null with no soul yet."""
    from app.assistant.turn_runner import current_profile

    return {"profile": await current_profile(principal)}
