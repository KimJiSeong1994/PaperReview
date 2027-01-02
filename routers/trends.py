"""Public, read-only list of the latest papers, built by ``python -m src.trends``.

  GET /api/trends    {generated_at, fields, items, picks}
"""

import json
from typing import Any, Dict, List, Set

from fastapi import APIRouter, Request

from src.trends import TRENDS_DIR, read_snapshot

from .deps.middleware import limiter

router = APIRouter(prefix="/api/trends", tags=["trends"])


def _picks(present: Set[str]) -> List[Dict[str, str]]:
    try:
        checked = json.loads((TRENDS_DIR / "picks.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(checked, dict):
        return []
    picks = [{"arxiv_id": i, "summary_ko": line} for i, line in checked.items() if i in present and isinstance(line, str)]
    return picks[:3]


@router.get("")
@limiter.limit("60/minute")
def get_trends(request: Request) -> Dict[str, Any]:
    """The latest list; empty until the first run. ``picks`` carry the lines a person checked for the home."""
    snapshot = read_snapshot(TRENDS_DIR)
    return {**snapshot, "picks": _picks({p["arxiv_id"] for p in snapshot["items"]})}
