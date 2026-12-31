"""Conversational home endpoints.

  POST /api/conversations                  create (stores the first user turn)
  POST /api/conversations/{id}/turns       run the next assistant turn (SSE)
  GET  /api/me/conversations               caller's recent conversations
  GET  /api/conversations/{id}             conversation with turns
  PATCH /api/conversations/{id}            rename
  DELETE /api/conversations/{id}           delete it and its turns for good
  POST /api/conversations/{id}/archive     hide from the list
"""

import asyncio
import json
import logging
from typing import Annotated, Any, Dict, List, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StringConstraints

from app.assistant import turn_runner
from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.middleware import limiter
from .deps import storage
from .deps.storage import _get_conversation_db
from src.storage.conversation_db import CANCELLED_TEXT

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["conversations"])

KEEPALIVE_INTERVAL_SEC = 15.0
_TURN_FIELDS = ("id", "seq", "role", "content", "blocks", "intent", "status", "created_at")

# conversation_id → running turn task. Holds a strong reference so a turn keeps
# running after its client disconnects, and lets a new message cancel it.
_running_turns: Dict[str, asyncio.Task] = {}


class ResearchRef(BaseModel):
    kind: Literal["bookmark", "review", "document"]
    id: str = Field(min_length=1, max_length=200)
    # Documents only: find related papers instead of answering from the text.
    search: bool = False

    def block(self) -> Dict[str, Any]:
        """The user-turn block that keeps this source for a retry."""
        block = {"type": "research_ref", "kind": self.kind, "id": self.id.strip()}
        return {**block, "search": True} if self.search and self.kind == "document" else block


class CreateConversationRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    research_ref: Optional[ResearchRef] = None


class RenameRequest(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class TurnRequest(BaseModel):
    message: Optional[str] = Field(default=None, min_length=1, max_length=2000)
    research_ref: Optional[ResearchRef] = None


def _resolve_research_ref(ref: ResearchRef, principal: AuthenticatedPrincipal) -> Dict[str, Any]:
    """Resolve one explicit, owned source. Missing and foreign refs are both 404."""
    ref_id = ref.id.strip()
    if not ref_id:
        raise HTTPException(status_code=422, detail="연구 자료 ID가 비어 있습니다")
    if ref.kind == "bookmark":
        from routers.bookmarks import _get_owned

        return {"kind": "bookmark", "id": ref_id, "bookmark": _get_owned(ref_id, principal)}
    if ref.kind == "document":
        document = _get_conversation_db().use_document(ref_id, principal.username, principal.account_incarnation)
        if document is None:
            raise HTTPException(
                status_code=404, detail="PDF 본문의 보관 기간(30일)이 지났거나 삭제됐어요. PDF를 다시 열어 주세요."
            )
        return {"kind": "document", "id": ref_id, "document": document, "search": ref.search}
    from routers.reviews import resolve_owned_completed_review

    review = resolve_owned_completed_review(ref_id, principal)
    return {"kind": "review", "id": ref_id, "review": review}


def _stored_research_ref(turn: Dict[str, Any]) -> Optional[ResearchRef]:
    for block in turn.get("blocks") or []:
        if isinstance(block, dict) and block.get("type") == "research_ref":
            try:
                return ResearchRef.model_validate(block)
            except ValueError:
                return None
    return None


def _uses_document(turns: List[Dict[str, Any]]) -> bool:
    """Whether the user's own PDF was ever a source here, failed turns included."""
    return any((ref := _stored_research_ref(turn)) and ref.kind == "document" for turn in turns)


def _owned(conversation_id: str, principal: AuthenticatedPrincipal) -> Dict[str, Any]:
    """Return the caller's conversation or raise 404 (missing and foreign look alike)."""
    conv = _get_conversation_db().get_conversation(
        conversation_id, principal.username, principal.account_incarnation
    )
    if conv is None:
        raise HTTPException(status_code=404, detail="대화를 찾을 수 없습니다")
    return conv


@router.post("/conversations", status_code=201)
async def create_conversation(
    body: CreateConversationRequest,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Create a conversation titled after the first message and store that user turn."""
    message = body.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="메시지가 비어 있습니다")
    db = _get_conversation_db()
    resolved = _resolve_research_ref(body.research_ref, principal) if body.research_ref else None
    blocks = [body.research_ref.block()] if resolved else None
    conv = db.create_conversation(principal.username, principal.account_incarnation, message[:60].strip())
    turn = db.append_turn(conv["id"], "user", message, blocks=blocks)
    return {"id": conv["id"], "title": conv["title"], "turn_id": turn["id"]}


@router.post("/conversations/{conversation_id}/turns")
@limiter.limit("20/minute")
async def run_turn(
    request: Request,
    conversation_id: str,
    body: TurnRequest,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Optionally add a user message, then stream the assistant turn answering it.

    400 when the last user turn already has a (done or running) answer; a
    turn that ended in ``error`` may be re-run by posting without a message.
    A new message while a turn is running cancels it (stored as error "중단됨").
    """
    db = _get_conversation_db()
    turns = _owned(conversation_id, principal)["turns"]
    # Validate a new source before cancelling a running answer. A bad/foreign
    # reference must leave the current work and the conversation untouched.
    if body.research_ref and not (body.message or "").strip():
        raise HTTPException(status_code=422, detail="재시도는 기존 질문의 근거를 사용합니다.")
    resolved_body_ref = _resolve_research_ref(body.research_ref, principal) if body.research_ref else None
    # ponytail: check-then-append is race-free only because no await runs in
    # between on the single server process; move into one SQL transaction if
    # the server ever runs multiple workers.
    if body.message is not None and body.message.strip():
        last = turns[-1] if turns else None
        if last and last["role"] == "assistant" and last["status"] == "running":
            # A new message supersedes the running answer (the client's stop
            # button only closes its connection).
            running = _running_turns.pop(conversation_id, None)
            if running is not None:
                running.cancel()
            db.finish_turn(last["id"], CANCELLED_TEXT, [], None, "error", None, None)
            last["status"] = "error"
        blocks = [body.research_ref.block()] if resolved_body_ref else None
        turns.append(db.append_turn(conversation_id, "user", body.message.strip(), blocks=blocks))
    last_user = next((i for i in range(len(turns) - 1, -1, -1) if turns[i]["role"] == "user"), None)
    if last_user is None:
        raise HTTPException(status_code=400, detail="답변할 메시지가 없습니다")
    if any(t["status"] in ("done", "running") for t in turns[last_user + 1:]):
        raise HTTPException(status_code=400, detail="이미 답변했거나 답변 중인 메시지입니다")
    stored_ref = _stored_research_ref(turns[last_user])
    resolved_ref = resolved_body_ref or (_resolve_research_ref(stored_ref, principal) if stored_ref else None)
    # Only completed exchanges belong to the prompt. An abandoned question
    # may otherwise steer the next reply after its failed answer is filtered.
    history = []
    for turn in turns[: last_user + 1]:
        if turn["status"] != "done":
            continue
        if turn["role"] == "user" and history and history[-1]["role"] == "user":
            history.pop()
        history.append(turn)
    turn_id = db.append_turn(conversation_id, "assistant", "", status="running")["id"]

    queue: asyncio.Queue = asyncio.Queue()
    task = asyncio.create_task(
        turn_runner.run_turn(
            db, conversation_id, turn_id, principal, history, queue.put_nowait,
            research_ref=resolved_ref, private=_uses_document(turns),
        )
    )
    _running_turns[conversation_id] = task
    task.add_done_callback(
        lambda t: _running_turns.pop(conversation_id, None) if _running_turns.get(conversation_id) is t else None
    )

    async def event_stream():
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=KEEPALIVE_INTERVAL_SEC)
            except asyncio.TimeoutError:
                if task.done() and queue.empty():
                    # run_turn always emits a terminal event; this only guards a crash.
                    yield f"data: {json.dumps({'error': '응답이 중단되었습니다.'}, ensure_ascii=False)}\n\n"
                    return
                yield ": keepalive\n\n"
                continue
            yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
            if "done" in event or "error" in event:
                return

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@router.get("/me/conversations")
async def list_my_conversations(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
    include_links: bool = False,
):
    """List the caller's non-archived conversations, newest first.

    The library opts into explicit bookmark/review links. Other consumers keep
    the original compact response.
    """
    return _get_conversation_db().list_conversations(
        principal.username, principal.account_incarnation, limit, offset=offset,
        include_links=include_links,
    )


@router.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Return one conversation with its ordered turns."""
    conv = _owned(conversation_id, principal)
    return {
        "id": conv["id"],
        "title": conv["title"],
        "created_at": conv["created_at"],
        "updated_at": conv["updated_at"],
        "turns": [{k: t[k] for k in _TURN_FIELDS} for t in conv["turns"]],
    }


@router.patch("/conversations/{conversation_id}")
async def rename_conversation(
    conversation_id: str,
    body: RenameRequest,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Rename the caller's conversation."""
    if not _get_conversation_db().rename(
        conversation_id, body.title, principal.username, principal.account_incarnation
    ):
        raise HTTPException(status_code=404, detail="대화를 찾을 수 없습니다")
    return {"ok": True, "title": body.title}


@router.delete("/conversations/{conversation_id}")
async def delete_conversation(
    conversation_id: str,
    background: BackgroundTasks,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Delete the caller's conversation, its turns and what was remembered from it. Saved papers and reviews stay."""
    # First, so a failure here leaves the conversation in place to try again.
    if storage._get_soul_db().forget_conversation(principal.username, principal.account_incarnation, conversation_id):
        background.add_task(turn_runner.refresh_profile, principal)
    if not _get_conversation_db().delete(conversation_id, principal.username, principal.account_incarnation):
        raise HTTPException(status_code=404, detail="대화를 찾을 수 없습니다")
    running = _running_turns.pop(conversation_id, None)
    if running is not None:
        running.cancel()
    return {"ok": True}


@router.post("/conversations/{conversation_id}/archive")
async def archive_conversation(
    conversation_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Archive the caller's conversation."""
    if not _get_conversation_db().archive(conversation_id, principal.username, principal.account_incarnation):
        raise HTTPException(status_code=404, detail="대화를 찾을 수 없습니다")
    return {"ok": True}
