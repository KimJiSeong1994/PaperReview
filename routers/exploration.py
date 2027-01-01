"""
Citation Tree Explorer endpoints:
  POST   /api/bookmarks/{bookmark_id}/citation-tree
  GET    /api/bookmarks/{bookmark_id}/citation-tree
  DELETE /api/bookmarks/{bookmark_id}/citation-tree
"""

import logging
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from starlette.requests import Request

from .deps import get_current_user, get_optional_user, limiter, load_bookmarks, modify_bookmarks
from .exploration_service import generate_citation_tree
from src.collector.paper.semantic_scholar_client import SemanticScholarClient
from src.utils.paper_utils import normalize_doi, normalize_title

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["exploration"])


# ── Request models ────────────────────────────────────────────────────

class CitationTreeRequest(BaseModel):
    depth: int = Field(default=1, ge=1, le=3)
    max_per_direction: int = Field(default=10, ge=1, le=30)


# ── Helpers ───────────────────────────────────────────────────────────

def _find_bookmark(data: dict, bookmark_id: str, username: str):
    for bm in data["bookmarks"]:
        if bm["id"] == bookmark_id:
            if bm.get("username") != username:
                raise HTTPException(status_code=403, detail="Access denied")
            return bm
    raise HTTPException(status_code=404, detail="Bookmark not found")


# ── Citation Tree endpoints ───────────────────────────────────────────

@router.post("/bookmarks/{bookmark_id}/citation-tree")
@limiter.limit("5/minute")
def create_citation_tree(
    request: Request,
    bookmark_id: str,
    body: CitationTreeRequest = CitationTreeRequest(),
    username: str = Depends(get_current_user),
):
    """Generate a citation tree for a bookmark's papers."""
    data = load_bookmarks(include_reports=False)
    bookmark = _find_bookmark(data, bookmark_id, username)

    papers = bookmark.get("papers", [])
    if not papers:
        raise HTTPException(status_code=400, detail="Bookmark has no papers")

    logger.info("Generating citation tree for bookmark %s (%d papers)", bookmark_id, len(papers))

    try:
        tree_data = generate_citation_tree(
            papers=papers,
            depth=body.depth,
            max_per_direction=body.max_per_direction,
        )
    except Exception as e:
        logger.exception("Citation tree generation failed for %s", bookmark_id)
        raise HTTPException(status_code=502, detail=f"Citation tree generation failed: {e}")

    # Build warning message based on skipped papers
    skipped = tree_data.get("skipped_papers", [])
    warning = None
    if skipped:
        if not tree_data.get("nodes"):
            titles = ", ".join(skipped[:3])
            if len(skipped) > 3:
                titles += f" and {len(skipped) - 3} more"
            warning = f"Could not find on Semantic Scholar: {titles}"
        else:
            warning = f"{len(skipped)} paper(s) could not be found and were excluded."

    # Save to bookmark
    with modify_bookmarks() as store:
        bm = _find_bookmark(store, bookmark_id, username)
        bm["citation_tree"] = tree_data

    result = {"success": True, "citation_tree": tree_data}
    if warning:
        result["warning"] = warning
    return result


@router.get("/bookmarks/{bookmark_id}/citation-tree")
async def get_citation_tree(bookmark_id: str, username: str = Depends(get_current_user)):
    """Retrieve the stored citation tree for a bookmark."""
    data = load_bookmarks(include_reports=False)
    bookmark = _find_bookmark(data, bookmark_id, username)

    tree = bookmark.get("citation_tree")
    if not tree:
        raise HTTPException(status_code=404, detail="Citation tree not generated yet")
    return tree


@router.delete("/bookmarks/{bookmark_id}/citation-tree")
async def delete_citation_tree(bookmark_id: str, username: str = Depends(get_current_user)):
    """Delete the stored citation tree for a bookmark."""
    with modify_bookmarks() as data:
        bm = _find_bookmark(data, bookmark_id, username)
        if "citation_tree" not in bm:
            raise HTTPException(status_code=404, detail="No citation tree to delete")
        del bm["citation_tree"]
    return {"success": True}


# ── Semantic Scholar Reader URL ──────────────────────────────────────

@router.get("/s2/reader-url")
@limiter.limit("20/minute")
def get_s2_reader_url(
    request: Request,
    title: str = "",
    doi: str = "",
    arxiv_id: str = "",
    _username: str = Depends(get_optional_user),
):
    """Resolve a paper to its Semantic Scholar Reader URL.

    Returns the reader URL (https://www.semanticscholar.org/reader/{paperId})
    if the paper is found on Semantic Scholar.

    Plain ``def``: the client is synchronous and sleeps between retries, so as
    a coroutine it froze every other request, including the viewer's own PDF.
    """
    if not title and not doi and not arxiv_id:
        raise HTTPException(status_code=400, detail="At least one of title, doi, or arxiv_id is required")

    paper = {"title": title, "doi": doi, "arxiv_id": arxiv_id}

    from .exploration_service import _resolve_paper

    s2_client = SemanticScholarClient()
    try:
        resolved = _resolve_paper(paper, s2_client)
        if not resolved:
            return {"reader_url": None, "paper_id": None, "pdf_url": None}

        paper_id = resolved["paperId"]
        resp = s2_client.request_with_retry(
            f"https://api.semanticscholar.org/graph/v1/paper/{paper_id}",
            params={"fields": "title,openAccessPdf,externalIds"},
            timeout=15,
        )
        data = resp.json()
        ids = data.get("externalIds") or {}
        s2_arxiv = ids.get("ArXiv")
        same_id = (doi and normalize_doi(ids.get("DOI") or "") == normalize_doi(doi)) or (
            arxiv_id and s2_arxiv and re.sub(r"^arxiv:\s*|v\d+$", "", arxiv_id.strip(), flags=re.I) == s2_arxiv
        )
        # The lookup falls back to the nearest title hit, which may be another paper.
        if title and not same_id and normalize_title(data.get("title") or "") != normalize_title(title):
            return {"reader_url": None, "paper_id": None, "pdf_url": None}

        pdf_url = (data.get("openAccessPdf") or {}).get("url") or None
        if not pdf_url and s2_arxiv:
            pdf_url = f"https://arxiv.org/pdf/{s2_arxiv}.pdf"
        return {
            "reader_url": f"https://www.semanticscholar.org/reader/{paper_id}",
            "paper_id": paper_id,
            "pdf_url": pdf_url,
        }
    except Exception as e:
        logger.debug("S2 reader lookup failed for %s: %s", title[:50], e)
        return {"reader_url": None, "paper_id": None, "pdf_url": None}
    finally:
        s2_client.close()
