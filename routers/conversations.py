"""Conversational home endpoints.

  POST /api/conversations                  create (stores the first user turn)
  POST /api/conversations/{id}/turns       run the next assistant turn (SSE)
  POST /api/conversations/{id}/turns/{turn_id}/stop  cancel the specified answer
  GET  /api/me/conversations               caller's recent conversations
  GET  /api/conversations/{id}             conversation with turns
  PATCH /api/conversations/{id}            rename
  DELETE /api/conversations/{id}           delete it and its turns for good
  POST /api/conversations/{id}/archive     hide from the list
"""

import asyncio
import json
import logging
from dataclasses import dataclass
from typing import Annotated, Any, Dict, List, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, StrictBool, StringConstraints, model_validator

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

@dataclass
class _RunningTurn:
    turn_id: str
    task: asyncio.Task
    queue: asyncio.Queue
    text: list[str]
    blocks: list[dict]


# A disconnect leaves work running. Only a request for this exact turn or a
# superseding question may stop it, on the same process as the SSE request.
_running_turns: Dict[str, _RunningTurn] = {}


class ResearchRef(BaseModel):
    kind: Literal["bookmark", "review", "document", "results"]
    id: str = Field(min_length=1, max_length=200)
    search: bool = False
    search_seq: Optional[Annotated[int, Field(strict=True, ge=1)]] = None
    paper_indices: Optional[list[Annotated[int, Field(strict=True, ge=1, le=turn_runner.MAX_BLOCK_PAPERS)]]] = Field(
        default=None, min_length=1, max_length=8,
    )

    @model_validator(mode="after")
    def check_selection(self):
        if (self.search_seq is None) != (self.paper_indices is None):
            raise ValueError("비교할 논문과 검색 결과를 함께 선택해 주세요.")
        if self.paper_indices and len(set(self.paper_indices)) != len(self.paper_indices):
            raise ValueError("같은 논문을 여러 번 선택할 수 없습니다.")
        if self.kind == "results" and not self.paper_indices:
            raise ValueError("검색 논문을 한 편 이상 선택해 주세요.")
        if self.search and (self.kind != "document" or self.paper_indices):
            raise ValueError("관련 논문 검색과 자료 비교는 따로 요청해 주세요.")
        return self


class CreateConversationRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    research_ref: Optional[ResearchRef] = None


class RenameRequest(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class TurnRequest(BaseModel):
    fast_mode: StrictBool = False
    message: Optional[str] = Field(default=None, min_length=1, max_length=2000)
    research_ref: Optional[ResearchRef] = None


def _resolve_research_ref(
    ref: ResearchRef, principal: AuthenticatedPrincipal, turns: Optional[list[dict]] = None,
) -> Dict[str, Any]:
    """Resolve one explicit, owned source. Missing and foreign refs are both 404."""
    ref_id = ref.id.strip()
    if not ref_id:
        raise HTTPException(status_code=422, detail="연구 자료 ID가 비어 있습니다")
    source = ref.model_dump(exclude_none=True, exclude_defaults=True)
    source["id"] = ref_id
    if ref.paper_indices:
        if turns is None:
            raise HTTPException(status_code=422, detail="대화에서 검색한 논문만 비교할 수 있습니다.")
        latest = turn_runner._latest_search_block(turns)
        anchor = next((turn for turn in turns if turn["seq"] == ref.search_seq), None)
        if (not latest or not anchor or turn_runner._latest_search_block([anchor]) is not latest
                or max(ref.paper_indices) > len(latest.get("papers") or [])):
            raise HTTPException(status_code=409, detail="최근 검색 결과에서 비교할 논문을 다시 선택해 주세요.")
        if ref.kind == "results":
            if anchor["id"] != ref_id or not _thread_marker(turns):
                raise HTTPException(409, "이 연구 대화의 최근 검색에서 논문을 다시 선택해 주세요.")
            return source
    if ref.kind == "bookmark":
        from routers.bookmarks import _get_owned

        return {**source, "bookmark": _get_owned(ref_id, principal)}
    if ref.kind == "document":
        document = _get_conversation_db().use_document(ref_id, principal.username, principal.account_incarnation)
        if document is None:
            raise HTTPException(
                status_code=404, detail="PDF 본문의 보관 기간(30일)이 지났거나 삭제됐어요. PDF를 다시 열어 주세요."
            )
        return {**source, "document": document, "search": ref.search}
    from routers.reviews import resolve_owned_completed_review

    review = resolve_owned_completed_review(ref_id, principal)
    return {**source, "review": review}


def _source_blocks(source: Optional[dict]) -> Optional[list[dict]]:
    if not source:
        return None
    # Never persist the resolved bookmark or review in the conversation.
    return [{"type": "research_ref", **{key: source[key] for key in ResearchRef.model_fields if key in source and (key != "search" or source[key])}}]


def _stored_research_ref(turn: Dict[str, Any]) -> Optional[ResearchRef]:
    for block in turn.get("blocks") or []:
        if isinstance(block, dict) and block.get("type") == "research_ref":
            try:
                return ResearchRef.model_validate(block)
            except ValueError as exc:
                raise HTTPException(status_code=409, detail="저장된 자료를 다시 선택해 주세요.") from exc
    return None


def _thread_marker(turns: list[dict]) -> dict | None:
    if turns and turns[0]["role"] == "user":
        return next((b for b in turns[0]["blocks"] if b.get("type") == "project_thread"), None)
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
    blocks = _source_blocks(resolved)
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
    resolved_body_ref = _resolve_research_ref(body.research_ref, principal, turns) if body.research_ref else None
    # ponytail: check-then-append is race-free only because no await runs in
    # between on the single server process; move into one SQL transaction if
    # the server ever runs multiple workers.
    if body.message is not None and body.message.strip():
        last = turns[-1] if turns else None
        if last and last["role"] == "assistant" and last["status"] == "running":
            running = _running_turns.pop(conversation_id, None)
            if running is not None:
                running.task.cancel()
                running.queue.put_nowait({"error": CANCELLED_TEXT, "stopped": True})
            db.finish_turn(last["id"], CANCELLED_TEXT, [], None, "error", None, None)
            last["status"] = "error"
        blocks = _source_blocks(resolved_body_ref)
        turns.append(db.append_turn(conversation_id, "user", body.message.strip(), blocks=blocks))
    last_user = next((i for i in range(len(turns) - 1, -1, -1) if turns[i]["role"] == "user"), None)
    if last_user is None:
        raise HTTPException(status_code=400, detail="답변할 메시지가 없습니다")
    if any(t["status"] in ("done", "running") for t in turns[last_user + 1:]):
        raise HTTPException(status_code=400, detail="이미 답변했거나 답변 중인 메시지입니다")
    stored_ref = _stored_research_ref(turns[last_user])
    resolved_ref = resolved_body_ref
    if not resolved_ref and stored_ref:
        resolved_ref = _resolve_research_ref(stored_ref, principal, turns[:last_user])
    # Only completed exchanges belong to the prompt. An abandoned question
    # may otherwise steer the next reply after its failed answer is filtered.
    history = []
    for turn in turns[: last_user + 1]:
        if turn["status"] != "done":
            continue
        if turn["role"] == "user" and history and history[-1]["role"] == "user":
            history.pop()
        history.append(turn)
    assistant = db.append_turn(conversation_id, "assistant", "", status="running")
    turn_id = assistant["id"]
    queue: asyncio.Queue = asyncio.Queue()
    text: list[str] = []
    blocks_so_far: list[dict] = []

    def emit(event: dict):
        if "delta" in event:
            text.append(event["delta"])
        if "block" in event:
            blocks_so_far.append(event["block"])
        queue.put_nowait(event)

    marker = _thread_marker(turns)
    # Only the first question (including its retries) uses the explicit entry mode.
    mode = (marker["mode"] if last_user == 0 else "auto") if marker else None
    if marker and mode == "auto" and not resolved_ref:
        from .project_dialogue import requests_measurement

        if requests_measurement(turns[last_user]["content"]):
            resolved_ref = {"kind": "project_measurement", "id": marker["project_id"]}
    task = asyncio.create_task(
        turn_runner.run_turn(
            db, conversation_id, turn_id, principal, history, emit,
            research_ref=resolved_ref, private=bool(marker) or _uses_document(turns), fast_mode=body.fast_mode,
            **({"project_mode": mode} if mode else {}),
        )
    )
    active = _RunningTurn(turn_id, task, queue, text, blocks_so_far)
    _running_turns[conversation_id] = active

    def forget(_task):
        if _running_turns.get(conversation_id) is active:
            _running_turns.pop(conversation_id)

    task.add_done_callback(forget)

    async def event_stream():
        # SSE comment keeps existing data-only readers compatible, including across origins.
        yield f": turn {assistant['seq']} {turn_id}\n\n"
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


@router.post("/conversations/{conversation_id}/turns/{turn_id}/stop")
async def stop_turn(
    conversation_id: str,
    turn_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    turns = _owned(conversation_id, principal)["turns"]
    last = turns[-1] if turns else None
    active = _running_turns.get(conversation_id)
    if (not last or last["id"] != turn_id or last["status"] != "running"
            or not active or active.turn_id != turn_id or active.task.done()):
        raise HTTPException(status_code=409, detail="답변 상태가 변경됐어요. 현재 상태를 확인해 주세요.")

    # Keep the cancellation sentinel used by metrics, while restoring any text
    # already shown to the reader. Errors never enter the next answer's context.
    partial = {"type": "_stopped_partial", "content": "".join(active.text)}
    _get_conversation_db().finish_turn(
        turn_id, CANCELLED_TEXT, [*active.blocks, partial], None, "error", None, None,
    )
    active.task.cancel()
    active.queue.put_nowait({"error": CANCELLED_TEXT, "stopped": True})
    return {"ok": True}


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


def _public_turn(turn: dict) -> dict:
    result = {k: turn[k] for k in _TURN_FIELDS}
    if turn["status"] == "error" and turn["content"] == CANCELLED_TEXT:
        blocks = turn.get("blocks") or []
        if blocks and blocks[-1].get("type") == "_stopped_partial":
            result.update(stopped=True, content=blocks[-1]["content"], blocks=blocks[:-1])
    return result


@router.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: str,
    principal: AuthenticatedPrincipal = Depends(get_authenticated_principal),
):
    """Return one conversation with its ordered turns."""
    conv = _owned(conversation_id, principal)
    link = {}
    if (marker := _thread_marker(conv["turns"])) and not conv["archived"]:
        pid = marker["project_id"]
        project = _get_conversation_db().owned_project(pid, principal.username, principal.account_incarnation)
        if project and {"kind": "history", "id": conversation_id} in project.get("entries", []):
            link["project"] = {"id": pid, "name": project["name"], "revision": project["revision"]}
    return {
        **link,
        "id": conv["id"],
        "title": conv["title"],
        "created_at": conv["created_at"],
        "updated_at": conv["updated_at"],
        "turns": [_public_turn(t) for t in conv["turns"]],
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
    storage._get_soul_db().forget_conversation(principal.username, principal.account_incarnation, conversation_id)
    # Always: forgetting drops a profile build in progress even when nothing matched.
    background.add_task(turn_runner.refresh_profile, principal)
    if not _get_conversation_db().delete(conversation_id, principal.username, principal.account_incarnation):
        # Returned, not raised: an HTTPException would drop the scheduled refresh.
        return JSONResponse({"detail": "대화를 찾을 수 없습니다"}, status_code=404)
    running = _running_turns.pop(conversation_id, None)
    if running is not None:
        running.task.cancel()
        running.queue.put_nowait({"error": CANCELLED_TEXT, "stopped": True})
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
