"""Offline, read-only review of the graph feedback funnel. No raw identifiers or policy writes."""

import argparse
import json
import math
import sqlite3
import time
from collections import Counter
from contextlib import closing
from pathlib import Path

from src.search_feedback import POLICY, WINDOW

# Suppression for an internal report. This is not a statistical power criterion.
MIN_ACCOUNTS = 10


def review(path: Path, now: int) -> dict:
    """Deduplicate retries and keep failed and unexpanded searches in the denominator."""
    output = {"policy": POLICY, "decision": "hold", "window_days": WINDOW // 86400}
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    ) as db:
        db.execute("PRAGMA query_only=ON")
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        args = (POLICY, now - WINDOW, now)
        cohorts = dict(
            db.execute(
                """
            SELECT c.cohort, count(DISTINCT c.grant_id)
            FROM attempts a JOIN consent c ON a.grant_id=c.grant_id
            WHERE policy=? AND started>? AND started<=?
            GROUP BY c.cohort""",
                args,
            )
        )
        if any(cohorts.get(arm, 0) < MIN_ACCOUNTS for arm in (0, 1)):
            return {**output, "review": ["insufficient_opt_in_accounts"]}
        # Group by the grant and random search ID, never by query or paper.
        rows = db.execute(
            """
            WITH trial AS (
              SELECT a.id, a.grant_id,a.search_id,a.stop,a.retained,a.expanded,a.cache_hit,
                     a.elapsed_ms,a.preference,a.snapshot,
                     count(c.slot) AS returned, max(c.viewed) AS seen, max(c.opened) AS opened,
                     max(c.rating=1) AS helpful, max(c.rating=-1) AS irrelevant
              FROM attempts a JOIN consent s ON s.grant_id=a.grant_id
              LEFT JOIN candidates c ON c.attempt=a.id
              WHERE a.policy=? AND a.started>? AND a.started<=? GROUP BY a.id
            )
            SELECT count(*) AS attempts, max(returned>0) AS returned,max(retained>0) AS retained,
                max(expanded) AS expanded, max(seen) AS seen,max(opened) AS opened,
                max(helpful) AS helpful, max(irrelevant) AS irrelevant,
                max(preference IS NOT NULL) AS preference_available,
                max(cache_hit IS NULL) AS unknown_cache,
                max(stop='pending') AS pending,
                max(stop IN ('failed','deadline','index_unavailable')) AS failure,
                max(stop='cancelled') AS cancelled,
                max(stop='unresolved_seed') AS unresolved_seed,
                max(stop IN ('no_progress','action_limit')) AS stalled,
                max(retained IS NULL AND stop NOT IN ('pending','failed','deadline','cancelled')) AS missing_render,
                max(elapsed_ms) AS slowest
            FROM trial GROUP BY grant_id,search_id""",
            args,
        )
        counts: Counter[str] = Counter()
        latencies = []
        for row in rows:
            counts["searches"] += 1
            counts["retries"] += row["attempts"] - 1
            for field in row.keys():
                if field not in {"attempts", "slowest"}:
                    counts[field] += int(bool(row[field]))
            if row["slowest"] is not None:
                latencies.append(row["slowest"])
        snapshots = db.execute(
            """SELECT count(DISTINCT snapshot) FROM attempts
                      WHERE policy=? AND started>? AND started<=?""",
            args,
        ).fetchone()[0]
    n = cohorts[0] + cohorts[1]
    imbalance = math.erfc(abs(cohorts[0] - cohorts[1]) / math.sqrt(2 * n))
    reasons = []
    if snapshots > 1:
        reasons.append("stratify_by_index_version")
    if imbalance < 0.01:
        reasons.append("investigate_assignment_imbalance")
    for col, reason in (
        ("pending", "check_interrupted_requests"),
        ("missing_render", "inspect_display_attribution"),
        ("unresolved_seed", "review_identity_coverage"),
        ("failure", "inspect_index_health"),
        ("stalled", "evaluate_alternative_seed_order"),
    ):
        if counts[col]:
            reasons.append(reason)
    if counts["returned"] > counts["retained"]:
        reasons.append("audit_deduplication_before_tuning")
    if counts["helpful"] + counts["irrelevant"] == 0:
        reasons.append("no_explicit_judgments")
    return {
        **output,
        "assignment": "A/A identical policy",
        "accounts_per_arm": [cohorts[0], cohorts[1]],
        "split_check_p_approx": round(imbalance, 6),
        "index_versions": snapshots,
        "counts": dict(counts),
        "slowest_attempt_per_search_p95_ms": sorted(latencies)[
            math.ceil(0.95 * len(latencies)) - 1
        ]
        if latencies
        else None,
        "review": [*reasons, "independent_relevance_review_required"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db", type=Path, required=True, help="Opt-in graph feedback SQLite database"
    )
    print(
        json.dumps(
            review(parser.parse_args().db, int(time.time())), indent=2, allow_nan=False
        )
    )
