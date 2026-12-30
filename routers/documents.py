"""Text of a user's own PDF, extracted in their browser. The file itself is never received.

  POST   /api/documents        store the page texts
  GET    /api/me/documents     the caller's stored documents, without text
  DELETE /api/documents/{id}
"""

from typing import Annotated, List

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .bookmarks import _account_guard
from .deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from .deps.middleware import limiter
from .deps.storage import _get_conversation_db

router = APIRouter(prefix="/api", tags=["documents"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]

# The client cuts to the same limits (web-ui/src/utils/pdfText.ts); 200k Hangul
# characters are about 600 KB, inside the proxy's 1 MB request limit.
MAX_PAGES = 999
MAX_PAGE_CHARS = 20_000
MAX_TOTAL_CHARS = 200_000
MIN_TEXT_CHARS = 200
MAX_DOCUMENTS = 20


class DocumentBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    pages: List[Annotated[str, StringConstraints(max_length=MAX_PAGE_CHARS)]] = Field(min_length=1, max_length=MAX_PAGES)
    page_count: int = Field(ge=1, le=100_000)


@router.post("/documents", status_code=201)
@limiter.limit("10/minute")
def create_document(request: Request, body: DocumentBody, principal: Principal):
    """Store the text for 30 days after its last use."""
    size = sum(map(len, body.pages))
    if size > MAX_TOTAL_CHARS:
        raise HTTPException(413, "PDF 본문이 너무 길어요.")
    if sum(len("".join(page.split())) for page in body.pages) < MIN_TEXT_CHARS:
        raise HTTPException(422, "PDF에서 글자를 거의 찾지 못했어요. 스캔한 문서는 아직 질문할 수 없어요.")
    # The guard serializes the write with account deletion.
    with _account_guard(principal):
        saved = _get_conversation_db().add_document(
            principal.username, principal.account_incarnation, body.title, body.pages,
            max(body.page_count, len(body.pages)), max_documents=MAX_DOCUMENTS,
        )
    if saved is None:
        raise HTTPException(409, f"PDF는 {MAX_DOCUMENTS}개까지 보관할 수 있어요. 자료 목록에서 지운 뒤 다시 시도해 주세요.")
    return saved


@router.get("/me/documents")
def list_documents(principal: Principal):
    return _get_conversation_db().list_documents(principal.username, principal.account_incarnation)


@router.delete("/documents/{document_id}")
def delete_document(document_id: str, principal: Principal):
    if not _get_conversation_db().delete_document(document_id, principal.username, principal.account_incarnation):
        raise HTTPException(404, "PDF 본문을 찾을 수 없어요.")
    return {"ok": True}
