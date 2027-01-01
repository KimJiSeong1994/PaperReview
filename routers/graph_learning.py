"""Opt-in, account-bound feedback. Search succeeds independently of this ledger."""

import asyncio
import logging
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, StrictBool, model_validator

from app.SearchAgent.graph_research import followup_enabled
from src import search_feedback as feedback
from src.storage.user_db import AccountLifecycleError
from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.middleware import limiter
from .deps.storage import _get_user_db

router = APIRouter(prefix="/api/search/graph-learning", tags=["search"])
logger = logging.getLogger(__name__)
_ID = r"^[0-9a-f]{32}$"


class LearningContext(BaseModel, strict=True, extra="forbid"):
    grant: str = Field(pattern=_ID)
    search_id: str = Field(pattern=_ID)
    surface: Literal["search", "conversation"]
    cache_hit: StrictBool | None = None


class Setting(BaseModel, strict=True, extra="forbid"):
    enabled: StrictBool
    edit: str = Field(pattern=_ID)


class Observation(BaseModel, strict=True, extra="forbid"):
    attempt: str = Field(pattern=_ID)
    kind: Literal[
        "retained", "expanded", "viewed", "opened", "helpful", "irrelevant", "clear"
    ]
    slots: list[int] | None = Field(default=None, max_length=6)
    slot: int | None = Field(default=None, ge=1, le=6)

    @model_validator(mode="after")
    def bounded_candidates(self):
        if self.kind in ("retained", "expanded"):
            if (
                self.slot is not None
                or self.slots is None
                or len(set(self.slots)) != len(self.slots)
                or any(not 1 <= n <= 6 for n in self.slots)
            ):
                raise ValueError("Invalid display order")
        elif self.slot is None or self.slots is not None:
            raise ValueError("One displayed candidate required")
        return self


def _guarded(principal, operation, *args):
    try:
        with _get_user_db().account_guard(
            principal.username, principal.account_incarnation
        ):
            return operation(principal.account_incarnation, *args)
    except AccountLifecycleError:
        raise HTTPException(401, "Account unavailable") from None
    except feedback.StaleFeedback:
        raise HTTPException(409, "Feedback expired") from None
    except (sqlite3.Error, OSError):
        raise HTTPException(503, "Feedback storage unavailable") from None


def _enabled():
    return feedback.available() and followup_enabled()


async def optional(principal, operation, *args):
    if not principal or not _enabled():
        return None
    try:
        with feedback.budget(0.2):
            return await asyncio.wait_for(
                asyncio.to_thread(_guarded, principal, operation, *args), timeout=0.2
            )
    except Exception as exc:
        logger.warning("Optional search feedback unavailable (%s)", type(exc).__name__)
        return None


@router.get("")
def settings(
    response: Response,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    response.headers["Cache-Control"] = "private, no-store"
    return {**_guarded(principal, feedback.settings), "available": _enabled()}


@router.post("/prepare")
@limiter.limit("15/minute")
def prepare(
    request: Request,
    response: Response,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    # Keep revocation possible while collection is paused.
    response.headers["Cache-Control"] = "private, no-store"
    return _guarded(principal, feedback.prepare)


@router.put("")
@limiter.limit("15/minute")
def consent(
    request: Request,
    response: Response,
    payload: Setting,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    if payload.enabled and not _enabled():
        raise HTTPException(404, "Graph learning unavailable")
    response.headers["Cache-Control"] = "private, no-store"
    return {
        **_guarded(principal, feedback.settings, payload.enabled, payload.edit),
        "available": _enabled(),
    }


@router.post("/events")
@limiter.limit("180/minute")
def observe(
    request: Request,
    payload: Observation,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    if not _enabled():
        raise HTTPException(404, "Graph learning unavailable")
    return _guarded(principal, feedback.observe, payload)
