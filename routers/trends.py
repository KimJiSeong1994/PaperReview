"""Public, read-only list of the latest papers, built by ``python -m src.trends``.

  GET /api/trends            {generated_at, fields, items}
  GET /api/trends?home=true  the same with at most three items and no abstracts
"""

import json
from typing import Any, Dict

from fastapi import APIRouter, Request

from src.trends import TRENDS_DIR, read_snapshot

from .deps.middleware import limiter

router = APIRouter(prefix="/api/trends", tags=["trends"])


def _checked() -> Dict[str, str]:
    """Lines a person read and approved, by arXiv id, in the order they chose."""
    try:
        lines = json.loads((TRENDS_DIR / "picks.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {i: line for i, line in lines.items() if isinstance(line, str)} if isinstance(lines, dict) else {}


@router.get("")
@limiter.limit("60/minute")
def get_trends(request: Request, home: bool = False) -> Dict[str, Any]:
    """The latest list; empty until the first run. The home gets Korean lines only if a person checked them."""
    snapshot, checked = read_snapshot(TRENDS_DIR), _checked()
    items = [{**p, "summary_ko": checked.get(p["arxiv_id"], p.get("summary_ko"))} for p in snapshot["items"]]
    if home:
        by_id = {p["arxiv_id"]: p for p in items}
        chosen = [by_id[i] for i in checked if i in by_id] or [{**p, "summary_ko": None} for p in items]
        items = [{**p, "abstract": ""} for p in chosen[:3]]
    return {**snapshot, "items": items}
