"""Only synthetic data. Reporting may never turn a click into a relevance label."""

import json
import sqlite3
import time
from types import SimpleNamespace

import pytest

from scripts.review_search_feedback import review
from src import search_feedback as feedback


def test_missing_db_never_created(tmp_path):
    path = tmp_path / "missing.db"
    with pytest.raises(sqlite3.OperationalError):
        review(path, 0)
    assert not path.exists()


def test_aggregate_suppresses_small_groups_deduplicates_and_keeps_failures(
    tmp_path, monkeypatch
):
    path = tmp_path / "events.db"
    monkeypatch.setenv("GRAPH_LEARNING_DB_PATH", str(path))
    now = int(time.time())
    with feedback.ledger() as db:
        db.execute(
            "INSERT INTO consent VALUES('private-owner','private-grant',0,?)", (now,)
        )
    assert review(path, now)["review"] == ["insufficient_opt_in_accounts"]
    for i in range(20):
        grant = f"actor{i}"
        with feedback.ledger() as db:
            db.execute(
                "INSERT INTO consent VALUES(?,?,?,?)", (f"owner{i}", grant, i % 2, now)
            )
        ctx = SimpleNamespace(
            grant=grant, search_id=f"search{i}", surface="search", cache_hit=False
        )
        for _ in range(2 if i == 0 else 1):
            a, _ = feedback.begin(f"owner{i}", ctx)
            if i == 1:
                feedback.complete(f"owner{i}", a, {"stop_reason": "failed"}, 5)
                continue
            feedback.complete(
                f"owner{i}",
                a,
                {
                    "reason": "weak",
                    "stop_reason": "no_progress",
                    "additions": [{"via": "similar"}],
                },
                8,
            )
            feedback.observe(
                f"owner{i}", SimpleNamespace(kind="retained", slots=[1], attempt=a)
            )
            if not i:
                for kind in ("expanded", "opened"):
                    feedback.observe(
                        "owner0",
                        SimpleNamespace(kind=kind, slots=[1], slot=1, attempt=a),
                    )
    before = path.read_bytes()
    report = review(path, now + 10)
    assert path.read_bytes() == before
    assert report["decision"] == "hold" and report["accounts_per_arm"] == [10, 10]
    assert not any(
        key in json.dumps(report) for key in ["actor0", "owner0", "private", "search0"]
    )
    counts = report["counts"]
    assert (
        counts["searches"] == 20 and counts["retries"] == 1 and counts["failure"] == 1
    )
    assert counts["opened"] == 1 and counts["helpful"] == 0 and counts["retained"] == 19
    assert "no_explicit_judgments" in report["review"]
    assert review(path, now + feedback.WINDOW + 10)["review"] == [
        "insufficient_opt_in_accounts"
    ]
    feedback.erase("owner0")
    assert review(path, now + 10)["review"] == ["insufficient_opt_in_accounts"]
