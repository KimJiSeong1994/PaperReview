"""Append-only ledger of how each ``/api/search`` ran, and its summary.

One JSON line per search from the web, a conversation or an MCP client: which
steps ran, what they confirmed, where the confirmed papers ended up. Rows hold
states, counts and timings only. The consent banner promises that search words
and paper titles are not collected, so neither they nor a user id belong here.
"""
from __future__ import annotations

import json
import math
import os
import sqlite3
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List

from src.utils.llm_usage import append_row

# Under ./data so the docker-compose volume keeps it across container rebuilds.
LEDGER_PATH = Path(os.getenv("SEARCH_RUN_LEDGER", "data/logs/search_runs.jsonl"))


def record_search_run(row: Dict[str, Any]) -> None:
    append_row(LEDGER_PATH, row)


def _percentile(values: List[int], share: int) -> int | None:
    """Nearest-rank percentile; None without values."""
    return sorted(values)[math.ceil(len(values) * share / 100) - 1] if values else None


def summarize_search_runs(since: float, until: float) -> Dict[str, Any]:
    """Totals for rows with ``since <= ts <= until`` (epoch seconds)."""
    if not LEDGER_PATH.is_file():
        return {"available": False}
    malformed = 0
    outcomes, channels, reading, lookup, problems = (Counter() for _ in range(5))
    searches = Counter()
    elapsed: List[int] = []
    # ponytail: reads the whole file per request, as the LLM usage report does;
    # rotate monthly when it grows past what an admin page can wait for.
    with LEDGER_PATH.open(encoding="utf-8", errors="replace") as handle:
        for line in handle:
            try:
                row = json.loads(line)
                if not since <= row["ts"] <= until:
                    continue
                outcomes[row["status"]] += 1
                channels[row["channel"]] += 1
                if row["status"] != "ok":
                    continue  # nobody saw its results
                searches["total"] += 1
                searches["empty"] += row["results"] == 0
                if row["cache_hit"]:
                    searches["cached"] += 1
                    continue  # ran no step and asked no source
                # Which source was missing says more than that one was, and a source
                # that is always down must not hide a step that broke.
                steps = set(row["degraded"]) - {"source_incomplete"}
                if row["analysis"] == "low_confidence_original_query":
                    # The analysis worked and judged the query vague.
                    steps.discard("query_analysis_mode:original_query_fallback_returned")
                searches["degraded"] += bool(steps)
                searches["source_missing"] += bool(row["failed_sources"])
                problems.update(steps)
                problems.update(f"{source}:{mode}" for source, mode in row["failed_sources"].items())
                elapsed.append(row["elapsed_ms"])
                if row["reading"] != "skipped":
                    reading["run"] += 1
                    reading["failed"] += row["reading"] != "ok"
                if row["lookup"] != "skipped":
                    lookup["run"] += 1
                    lookup["failed"] += row["lookup"] != "ok"
                if row["lookup"] == "ok":  # a refused lookup says nothing about the titles
                    lookup["titles"] += row["titles"]
                    lookup["confirmed"] += row["confirmed"]
                    lookup["authors"] += row["author_searched"]
                    lookup["authors_found"] += row["author_papers"] > 0
                # n confirmed papers are in order when they hold places 1..n
                ranks = row["ranks"]
                lookup["pinned"] += len(ranks)
                lookup["led"] += sum(rank is not None and rank <= len(ranks) for rank in ranks)
            except (ValueError, KeyError, TypeError):
                malformed += 1
    return {
        "available": True,
        "malformed_lines": malformed,
        "outcomes": dict(outcomes),
        "channels": dict(channels),
        "searches": {key: searches[key] for key in ("total", "cached", "empty", "degraded", "source_missing")},
        "elapsed_ms": {"p50": _percentile(elapsed, 50), "p95": _percentile(elapsed, 95)},
        "reading": {key: reading[key] for key in ("run", "failed")},
        "lookup": {
            key: lookup[key]
            for key in ("run", "failed", "titles", "confirmed", "authors", "authors_found", "pinned", "led")
        },
        "problems": [{"marker": marker, "searches": count} for marker, count in problems.most_common(10)],
    }


def summarize_search_clicks(analytics_db: Path, start: str, end: str) -> Dict[str, Any] | None:
    """Where consenting visitors clicked, for searches that led with a confirmed paper and the rest.

    None when nothing could be measured, which is not the same as no clicks.
    """
    if not analytics_db.is_file():
        return None
    clicks = {group: {"impressions": 0, "ctr_at_1": 0.0, "ctr_at_5": 0.0, "mrr_at_10": 0.0} for group in ("named", "other")}
    try:
        conn = sqlite3.connect(f"file:{analytics_db}?mode=ro", uri=True)
        try:
            rows = conn.execute(
                """
                WITH events AS (
                    SELECT event_name, json_extract(payload, '$.search_id') AS search_id,
                           json_extract(payload, '$.ranking_variant') AS variant,
                           json_extract(payload, '$.rank') AS rank
                      FROM app_analytics_events
                     WHERE event_name IN ('search', 'paper_select')
                       AND julianday(created_at) BETWEEN julianday(?) AND julianday(?)
                ), best AS (
                    SELECT search_id, MIN(rank) AS rank FROM events
                     WHERE event_name = 'paper_select' AND rank >= 1 GROUP BY search_id
                ), shown AS (
                    SELECT search_id, MAX(variant LIKE 'named=1;%') AS named FROM events
                     WHERE event_name = 'search' AND variant IS NOT NULL GROUP BY search_id
                )
                SELECT named, COUNT(*), AVG(COALESCE(rank = 1, 0)), AVG(COALESCE(rank <= 5, 0)),
                       AVG(CASE WHEN rank <= 10 THEN 1.0 / rank ELSE 0 END)
                  FROM shown LEFT JOIN best USING (search_id)
                 WHERE search_id IS NOT NULL GROUP BY named
                """,
                (start, end),
            ).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    for named, *values in rows:
        clicks["named" if named else "other"] = dict(zip(clicks["other"], values))
    return clicks
