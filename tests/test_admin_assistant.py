"""Admin stats for the conversational product (routers/admin_assistant.py) and /api/admin/users enrichment.

Stores live under the per-test DATA_DIR from conftest; turn timestamps are
written directly so windows and KST bucketing are deterministic.
"""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from src.storage.soul_db import UNCHECKED

ENDPOINTS = ("/api/admin/conversations/stats", "/api/admin/souls/stats", "/api/admin/llm-usage", "/api/admin/search-runs")
NOW = datetime.now(timezone.utc)
SECRET = "SECRET-7f3a"


def _ago(**kw) -> str:
    return (NOW - timedelta(**kw)).isoformat()


@pytest.fixture
def client(auth_headers):  # noqa: ARG001 — seeds test-admin
    from api_server import app

    with TestClient(app, raise_server_exceptions=False) as c:
        yield c


@pytest.fixture
def conv_db():
    from routers.deps.storage import _get_conversation_db

    return _get_conversation_db()


@pytest.fixture
def soul_db():
    from routers.deps.storage import _get_soul_db

    return _get_soul_db()


def _user(username: str, role: str = "user", created_at: str = "") -> str:
    """Create an account and return its incarnation."""
    from routers.deps.storage import _get_user_db

    return _get_user_db().create_account(
        username, {"password_hash": "x", "role": role, "created_at": created_at}
    )["account_incarnation"]


def _bearer(username: str, role: str = "user") -> dict:
    from tests.conftest import _make_test_token

    return {"Authorization": f"Bearer {_make_test_token(username, role)}"}


def _conv(db, username: str, incarnation: str, created_at: str | None = None, title: str = "t") -> str:
    conv = db.create_conversation(username, incarnation, title)
    if created_at:
        _sql(db, "UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?",
             (created_at, created_at, conv["id"]))
    return conv["id"]


def _turn(db, conv_id: str, role: str, created_at: str, *, content: str = "", blocks=None,
          intent=None, status: str = "done", latency_ms=None) -> None:
    _sql(
        db,
        "INSERT INTO turns (id, conversation_id, seq, role, content, blocks_json, intent, status, model,"
        " latency_ms, created_at) VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM turns"
        " WHERE conversation_id = ?), ?, ?, ?, ?, ?, NULL, ?, ?)",
        (uuid4().hex, conv_id, conv_id, role, content, json.dumps(blocks or []), intent, status,
         latency_ms, created_at),
    )


def _sql(db, sql: str, params: tuple) -> None:
    with sqlite3.connect(db._db_path) as conn:
        conn.execute(sql, params)


def _stats(client, auth_headers, path="/api/admin/conversations/stats", days=7) -> dict:
    resp = client.get(path, params={"days": days}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


# ── Auth / params ────────────────────────────────────────────────────


def test_assistant_admin_endpoints_require_admin(client):
    _user("plain")
    for path in ENDPOINTS:
        assert client.get(path).status_code == 401
        assert client.get(path, headers=_bearer("plain")).status_code == 403


def test_assistant_admin_endpoints_reject_bad_window(client, auth_headers):
    for path in ENDPOINTS:
        assert client.get(path, params={"days": 30}, headers=auth_headers).status_code == 400


# ── Conversation stats ───────────────────────────────────────────────


def test_conversation_stats_empty_db_is_zero_not_error(client, auth_headers):
    body = _stats(client, auth_headers, days=28)
    assert body["totals"] == {"conversations": 0, "user_turns": 0, "assistant_turns": 0, "active_users": 0, "running": 0}
    assert body["error_rate"] is None
    assert len(body["daily"]) == 28 and all(d["user_turns"] == 0 for d in body["daily"])
    assert body["reviews"]["verification"]["verified_ratio"] is None
    assert body["source_continuity"]["exact_match_ratio"] is None
    assert body["comparison_evidence"]["whole"]["text_coverage_ratio"] is None
    assert body["comparison_evidence"]["mixed"]["all_cited_ratio"] is None
    assert body["qualified_searches"]["selection_supported_ratio"] is None
    assert body["latency"] == [] and body["intents"] == []
    assert "metric_definitions" in body


def test_conversation_stats_outcome_taxonomy(client, auth_headers, conv_db):
    cid = _conv(conv_db, "a", "inc-a")
    t = _ago(hours=1)
    _turn(conv_db, cid, "user", t, content="q")
    _turn(conv_db, cid, "assistant", t, intent="search", status="done", latency_ms=100)
    _turn(conv_db, cid, "assistant", t, intent="search", status="error", latency_ms=50)  # failed
    _turn(conv_db, cid, "assistant", t, content="중단됨", status="error")  # cancelled
    _turn(conv_db, cid, "assistant", t, content="", status="error")  # interrupted
    _turn(conv_db, cid, "assistant", t, status="running")
    body = _stats(client, auth_headers)
    assert body["outcomes"] == {"done": 1, "failed": 1, "cancelled": 1, "interrupted": 1}
    assert body["totals"]["running"] == 1 and body["totals"]["assistant_turns"] == 5
    assert body["error_rate"] == round(2 / 3, 3)
    assert body["intents"] == [{"intent": "search", "turns": 2, "failed": 1, "interrupted": 0}]


def test_conversation_stats_latency_is_per_intent(client, auth_headers, conv_db):
    cid = _conv(conv_db, "a", "inc-a")
    t = _ago(hours=1)
    for ms in (1000, 2000, 3000, 4000, 5000, 6000):
        _turn(conv_db, cid, "assistant", t, intent="search", latency_ms=ms)
    for ms in (900, 1100):
        _turn(conv_db, cid, "assistant", t, intent="review", latency_ms=ms)
    body = _stats(client, auth_headers)
    assert body["latency"] == [
        {"intent": "search", "samples": 6, "p50_ms": 3000, "p95_ms": 6000},
        {"intent": "review", "samples": 2, "p50_ms": 900, "p95_ms": None},
    ]


def test_conversation_stats_window_excludes_old_turns(client, auth_headers, conv_db):
    old = _conv(conv_db, "a", "inc-a", created_at=_ago(days=40))
    _turn(conv_db, old, "user", _ago(days=40))
    _turn(conv_db, old, "assistant", _ago(days=40), intent="chat")
    body = _stats(client, auth_headers)
    assert body["totals"]["conversations"] == 0 and body["totals"]["user_turns"] == 0
    assert _stats(client, auth_headers, days=90)["totals"]["user_turns"] == 1


def test_conversation_stats_daily_uses_kst(conv_db, monkeypatch):
    from routers import admin_assistant

    cid = _conv(conv_db, "a", "inc-a")
    _turn(conv_db, cid, "user", "2026-11-02T16:00:00+00:00")
    monkeypatch.setattr(admin_assistant, "_window", lambda days: (
        {"days": 7, "start": "2026-10-28T15:00:00+00:00", "end": "x", "timezone": "Asia/Seoul"},
        ["2026-11-02", "2026-11-03"],
    ))
    daily = {d["date"]: d for d in admin_assistant._conversation_stats(7)["daily"]}
    assert daily["2026-11-03"]["user_turns"] == 1 and daily["2026-11-02"]["user_turns"] == 0


def _review_block(session_id: str, mode: str | None) -> dict:
    block = {"type": "review_started", "session_id": session_id, "paper_title": SECRET}
    if mode:
        block["mode"] = mode
    return block


def test_conversation_stats_review_modes_and_verification(client, auth_headers, conv_db):
    from routers.deps import storage

    full_sid, fast_sid, old_sid = (f"review_20261101_120000_{h * 8}" for h in "abc")
    ws = Path(storage.WORKSPACE_DIR)
    (ws / full_sid / "verifications").mkdir(parents=True)
    (ws / full_sid / "metadata.json").write_text(json.dumps({"status": "completed"}))
    statuses = ["verified"] * 3 + ["partially_verified", "contradicted"]
    (ws / full_sid / "verifications" / "claims_20261101_120500.json").write_text(
        json.dumps({"claims": [{"verification_status": s, "text": SECRET} for s in statuses]})
    )
    cid = _conv(conv_db, "a", "inc-a")
    t = _ago(hours=2)
    _turn(conv_db, cid, "assistant", t, intent="review", blocks=[_review_block(full_sid, "full")])
    _turn(conv_db, cid, "assistant", t, intent="review", blocks=[_review_block(fast_sid, "fast")])
    _turn(conv_db, cid, "assistant", t, intent="review", blocks=[_review_block(old_sid, None)])
    reviews = _stats(client, auth_headers)["reviews"]
    assert reviews["started"] == 3
    assert reviews["by_mode"] == {"fast": 2, "full": 1} and reviews["mode_missing"] == 1
    assert reviews["outcomes"] == {"completed": 1, "failed": 0, "interrupted": 0, "running": 0, "unknown": 2}
    assert reviews["verification"] == {
        "sessions_with_claims": 1, "claims": 5, "verifiable_claims": 5, "interpretive_claims": 0,
        "verified": 3, "partially_verified": 1, "unverified": 0, "contradicted": 1,
        "verified_ratio": 0.6, "supported_ratio": 0.8,
        "verification_methods": {"legacy_unknown": 5},
    }


def test_conversation_stats_uses_durable_review_status_and_verifiable_denominator(
    client, auth_headers, conv_db,
):
    from routers.deps import storage

    failed_sid, stopped_sid, live_sid, full_sid = (
        f"review_20261101_130000_{letter * 8}" for letter in "defa"
    )
    ws = Path(storage.WORKSPACE_DIR)
    for sid, status in ((failed_sid, "failed"), (stopped_sid, "analyzing"), (live_sid, "analyzing")):
        (ws / sid).mkdir(parents=True)
        (ws / sid / "metadata.json").write_text(json.dumps({"status": status}))
    (ws / full_sid / "verifications").mkdir(parents=True)
    (ws / full_sid / "metadata.json").write_text(json.dumps({"status": "completed"}))
    (ws / full_sid / "verifications" / "claims_20261101.json").write_text(json.dumps({"claims": [
        {"claim_type": "quantitative", "verification_status": "verified", "verification_method": "exact_match"},
        {"claim_type": "interpretive", "verification_status": None},
        {"claim_type": "factual", "verification_status": None},
    ]}))
    storage.review_sessions[live_sid] = {"status": "analyzing"}
    cid = _conv(conv_db, "a", "inc-a")
    for sid, mode in ((failed_sid, "fast"), (stopped_sid, "fast"), (live_sid, "fast"), (full_sid, "full")):
        _turn(conv_db, cid, "assistant", _ago(hours=1), intent="review", blocks=[_review_block(sid, mode)])
    try:
        reviews = _stats(client, auth_headers)["reviews"]
    finally:
        storage.review_sessions.pop(live_sid, None)
    assert reviews["outcomes"] == {
        "completed": 1, "failed": 1, "interrupted": 1, "running": 1, "unknown": 0,
    }
    assert reviews["verification"] == {
        "sessions_with_claims": 1, "claims": 3, "verifiable_claims": 2, "interpretive_claims": 1,
        "verified": 1, "partially_verified": 0, "unverified": 1, "contradicted": 0,
        "verified_ratio": 0.5, "supported_ratio": 0.5,
        "verification_methods": {"exact_match": 1, "legacy_unknown": 1},
    }


def test_conversation_stats_counts_exact_source_ids_and_fit_metadata_without_text(
    client, auth_headers, conv_db,
):
    cid = _conv(conv_db, "a", "inc-a")
    t = _ago(hours=1)
    _turn(conv_db, cid, "user", t, blocks=["legacy-scalar"])
    _turn(conv_db, cid, "assistant", t, intent="chat", blocks=[7])
    _turn(conv_db, cid, "user", t, content=SECRET, blocks=[
        {"type": "research_ref", "kind": "bookmark", "id": "private-bookmark"},
    ])
    _turn(conv_db, cid, "assistant", t, intent="answer_from_bookmarks", blocks=[
        {"type": "bookmark_refs", "bookmarks": [{"id": "private-bookmark", "title": SECRET}]},
    ])
    _turn(conv_db, cid, "user", t, content=SECRET, blocks=[
        {"type": "research_ref", "kind": "review", "id": "private-review"},
    ])
    _turn(conv_db, cid, "assistant", t, intent="answer_from_review", blocks=[
        {"type": "review_ref", "session_id": "different-review", "title": SECRET},
    ])
    _turn(conv_db, cid, "assistant", t, intent="search", blocks=[{
        "type": "search_results", "query": SECRET, "summary_paper_indices": [1, 2, 3],
        "fit_verdicts": {"1": "yes", "2": "partial", "3": "no"},
    }])
    _turn(conv_db, cid, "user", t, content=SECRET)
    _turn(conv_db, cid, "assistant", t, intent="answer")
    body = _stats(client, auth_headers)
    assert body["source_continuity"] == {
        "requests": 2, "completed_answers": 2, "exact_matches": 1, "unresolved": 1,
        "exact_match_ratio": 0.5,
        "by_kind": {
            "bookmark": {"requests": 1, "exact_matches": 1},
            "review": {"requests": 1, "exact_matches": 0},
        },
    }
    assert body["qualified_searches"] == {
        "searches": 1, "selected_papers": 3, "selected_yes": 1, "selected_partial": 1,
        "selected_no": 1, "followup_answers": 1, "selection_supported_ratio": round(2 / 3, 3),
    }
    assert SECRET not in json.dumps(body)
    assert "private-bookmark" not in json.dumps(body) and "private-review" not in json.dumps(body)


def test_comparison_evidence_counts_only_completed_scoped_answers_and_keeps_text_private(
    client, auth_headers, conv_db,
):
    cid = _conv(conv_db, "a", "inc-a")
    now = _ago(hours=1)
    overall = {"type": "evidence_scope", "scope": "all", "total": 5,
               "paper_indices": [1, 2, 3, 4, 5], "abstract_indices": [1, 2, 3], "full_text_indices": [3, 4]}
    # Count unique ranks per turn. The full-text rank that also has an abstract counts once.
    _turn(conv_db, cid, "assistant", now, intent="answer", content=SECRET, blocks=[overall])
    _turn(conv_db, cid, "assistant", now, intent="answer", blocks=[{
        **overall, "paper_indices": [1, 1, 2, 6, True], "abstract_indices": [2, 3, 5], "full_text_indices": [],
    }])
    for state in ("running", "error"):
        _turn(conv_db, cid, "assistant", now, intent="answer", status=state, blocks=[overall])
    _turn(conv_db, cid, "assistant", _ago(days=14), intent="answer", blocks=[overall])
    _turn(conv_db, cid, "assistant", now, intent="answer", blocks=[{**overall, "scope": "summary"}])
    _turn(conv_db, cid, "assistant", now, intent="answer", blocks=[{**overall, "total": "invalid"}])
    _turn(conv_db, cid, "assistant", now, intent="answer", blocks=[])
    chosen = {**overall, "scope": "selection", "paper_indices": [1, 3]}
    bookmark = {"type": "bookmark_refs", "bookmarks": [{"id": "private-bookmark", "title": SECRET}]}
    review = {"type": "review_ref", "session_id": "private-review", "title": SECRET}
    document = {"type": "document_ref", "id": "private-pdf", "title": SECRET, "read_pages": 5, "partial_page": 6}
    for intent, ref, text in (
        ("answer_from_bookmarks", bookmark, "[B1] [1] [3]"),
        ("answer_from_review", review, "[1] [3] `[R1]`"),
        ("answer_from_review", review, "[R1] [1] [3](https://example.org)"),
        ("answer_from_document", document, "[P6] [1] [3]"),
        ("answer_from_document", document, "[P7] [3]"),
    ):
        _turn(conv_db, cid, "assistant", now, intent=intent, content=SECRET + text, blocks=[ref, chosen])
    body = _stats(client, auth_headers)
    assert body["comparison_evidence"] == {
        "whole": {"answers": 2, "requested_papers": 10, "supplied_papers": 7, "papers_with_text": 5,
                  "all_supplied_answers": 1, "text_coverage_ratio": 0.5},
        "mixed": {"answers": 5, "fully_cited": 2, "missing_source": 2, "missing_search_papers": 2,
                  "all_cited_ratio": 0.4},
    }
    serialized = json.dumps(body)
    for secret in (SECRET, cid, "private-pdf", "private-review", "private-bookmark", "https://example.org"):
        assert secret not in serialized
    assert _stats(client, auth_headers, days=28)["comparison_evidence"]["whole"]["answers"] == 3
    _turn(conv_db, cid, "assistant", now, intent="answer", blocks=[{
        **overall, "abstract_indices": [], "full_text_indices": [],
    }])
    # The no-abstract response is a local notice, without a call to the answer writer.
    whole = _stats(client, auth_headers)["comparison_evidence"]["whole"]
    assert whole["requested_papers"] == 15 and whole["supplied_papers"] == 7
    assert whole["papers_with_text"] == 5 and whole["all_supplied_answers"] == 1


def test_conversation_stats_ignores_unsafe_session_id(client, auth_headers, conv_db, monkeypatch):
    from routers import admin_assistant

    touched = []
    monkeypatch.setattr(admin_assistant, "Path", lambda *a: touched.append(a) or Path(*a))
    cid = _conv(conv_db, "a", "inc-a")
    _turn(conv_db, cid, "assistant", _ago(hours=1), intent="review",
          blocks=[_review_block("../../etc", "full")])
    reviews = _stats(client, auth_headers)["reviews"]
    assert reviews["outcomes"]["unknown"] == 1 and touched == []


def test_conversation_stats_activation(client, auth_headers, conv_db):
    fast = _user("fast_user", created_at=_ago(hours=5))
    _user("slow_user", created_at=_ago(days=3))
    _user("old_user", created_at=_ago(days=60))
    _conv(conv_db, "fast_user", fast, created_at=_ago(hours=4))
    assert _stats(client, auth_headers)["activation"] == {"signups": 2, "first_conversation_within_24h": 1}


# ── Soul stats ───────────────────────────────────────────────────────


def test_souls_stats_counts_by_kind_and_profile_fill(client, auth_headers, soul_db):
    soul_db.add_memories("a", "i1", [{"kind": "interest", "text": "graphs"}, {"kind": "topic", "text": "rag"}], None, UNCHECKED)
    soul_db.add_memories("a", "i1", [{"kind": "interest", "text": "graphs"}], None, UNCHECKED)  # hit → 2
    soul_db.add_memories("b", "i2", [{"kind": "topic", "text": "llm"}], None, UNCHECKED)
    soul_db.set_user_md("c", "i3", "about me")
    soul_db.save_profile("a", "i1", {"role": "student", "keywords": ["x"]}, "h", UNCHECKED)
    soul_db.save_profile("b", "i2", {"domain": "nlp", "keywords": []}, "h", UNCHECKED)
    _sql(soul_db, "UPDATE research_profiles SET updated_at = ? WHERE username = 'b'", (_ago(days=2),))
    body = _stats(client, auth_headers, "/api/admin/souls/stats")
    assert body["accounts"] == {"with_soul": 3, "with_memories": 2, "with_user_md": 1}
    assert [k["kind"] for k in body["memories"]["by_kind"]] == [
        "preference", "topic", "paper", "fact", "research", "interest"]
    kinds = {k["kind"]: k for k in body["memories"]["by_kind"]}
    assert kinds["topic"] == {"kind": "topic", "count": 2, "accounts": 2} and kinds["paper"]["count"] == 0
    assert body["memories"]["total"] == 3 and body["memories"]["new_in_window"] == 3
    assert body["memories"]["interest_avg_hits"] == 2
    assert body["profiles"] == {"total": 2, "stale_over_24h": 1, "with_role": 1, "with_domain": 1, "with_keywords": 1}


def test_souls_stats_empty_db(client, auth_headers):
    body = _stats(client, auth_headers, "/api/admin/souls/stats")
    assert body["memories"]["total"] == 0 and body["memories"]["interest_avg_hits"] is None
    assert body["profiles"]["total"] == 0 and len(body["memories"]["by_kind"]) == 6


# ── Privacy ──────────────────────────────────────────────────────────


def test_assistant_admin_responses_leak_no_user_text(client, auth_headers, conv_db, soul_db, tmp_path, monkeypatch):
    from src.utils import llm_usage

    ledger = tmp_path / "ledger.jsonl"
    ledger.write_text(json.dumps({"ts": NOW.timestamp(), "stage": "assistant_stream", "model": "m",
                                  "prompt_tokens": 1, "completion_tokens": 1}) + "\n")
    monkeypatch.setattr(llm_usage, "LEDGER_PATH", ledger)
    inc = _user("leaky")
    cid = _conv(conv_db, "leaky", inc, title=f"{SECRET} title")
    _turn(conv_db, cid, "user", _ago(hours=1), content=f"{SECRET} question")
    _turn(conv_db, cid, "assistant", _ago(hours=1), content=f"{SECRET} answer", intent="review",
          blocks=[_review_block("review_20261101_120000_dddddddd", "full")], latency_ms=5)
    soul_db.add_memories("leaky", inc, [{"kind": "fact", "text": f"{SECRET} memory"}], cid, UNCHECKED)
    soul_db.set_user_md("leaky", inc, f"{SECRET} user md")
    soul_db.save_profile("leaky", inc, {"summary": SECRET, "keywords": [SECRET], "role": SECRET}, "h", UNCHECKED)
    dumps = [json.dumps(_stats(client, auth_headers, p)) for p in ENDPOINTS]
    users = client.get("/api/admin/users", headers=auth_headers)
    assert users.status_code == 200
    dumps.append(users.text)
    for text in dumps:
        assert SECRET not in text and cid not in text and "review_20261101" not in text


# ── /api/admin/users enrichment ──────────────────────────────────────


def _users_by_name(client, auth_headers) -> dict:
    resp = client.get("/api/admin/users", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    return {u["username"]: u for u in resp.json()["users"]}


def test_admin_users_enriched_with_current_incarnation_only(client, auth_headers, conv_db, soul_db):
    inc = _user("bob")
    _conv(conv_db, "bob", "previous-incarnation")
    _conv(conv_db, "bob", inc, created_at=_ago(days=1))
    last = _conv(conv_db, "bob", inc)
    soul_db.add_memories("bob", inc, [{"kind": "topic", "text": "a"}, {"kind": "fact", "text": "b"}], None, UNCHECKED)
    soul_db.add_memories("bob", "previous-incarnation", [{"kind": "topic", "text": "old"}], None, UNCHECKED)
    soul_db.save_profile("bob", inc, {"role": "x"}, "h", UNCHECKED)
    bob = _users_by_name(client, auth_headers)["bob"]
    assert bob["conversation_count"] == 2 and bob["memory_count"] == 2
    assert bob["last_conversation_at"] == conv_db.get_conversation(last, "bob", inc)["updated_at"]
    assert bob["profile_updated_at"] is not None
    admin = _users_by_name(client, auth_headers)["test-admin"]
    assert (admin["conversation_count"], admin["last_conversation_at"], admin["memory_count"],
            admin["profile_updated_at"]) == (0, None, 0, None)


def test_admin_users_counts_drop_to_zero_after_user_delete(client, auth_headers, conv_db, soul_db, tmp_path, monkeypatch):
    from filelock import FileLock

    from routers.deps import user_deletion
    from routers.deps.storage import _get_user_db
    from src.recommendation_state import RecommendationState

    # Isolate every cascade path (module globals are captured at import), as test_admin_delete_user does.
    events_db = Path(os.environ["EVENTS_DB_PATH"])
    for name, value in {
        "EVENTS_DB_PATH": events_db,
        "PROFILE_DB_PATH": tmp_path / "profile.db",
        "EMBEDDINGS_USERS_DIR": tmp_path / "embeddings" / "users",
        "GDPR_AUDIT_LOG": tmp_path / "audit.jsonl",
        "BLOG_POSTS_FILE": tmp_path / "blog.json",
        "BLOG_POSTS_LOCK": FileLock(str(tmp_path / "blog.lock")),
        "CURRICULA_DIR": tmp_path / "curricula",
        "PAPERS_FILE": tmp_path / "papers.json",
        "RECOMMENDATIONS_DIR": tmp_path / "recommendations",
        "RECOMMENDATION_CANDIDATES_DIR": tmp_path / "candidates",
    }.items():
        monkeypatch.setattr(user_deletion, name, value)
    RecommendationState.initialize(events_db, authority=_get_user_db())
    inc = _user("gone")
    cid = _conv(conv_db, "gone", inc)
    _turn(conv_db, cid, "user", _ago(hours=1))
    soul_db.add_memories("gone", inc, [{"kind": "topic", "text": "a"}], None, UNCHECKED)
    assert _stats(client, auth_headers)["totals"]["user_turns"] == 1
    resp = client.delete("/api/admin/users/gone", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert "gone" not in _users_by_name(client, auth_headers)
    assert _stats(client, auth_headers)["totals"]["user_turns"] == 0
    assert _stats(client, auth_headers, "/api/admin/souls/stats")["memories"]["total"] == 0


# ── LLM usage ────────────────────────────────────────────────────────


def test_llm_usage_missing_ledger_is_unavailable(client, auth_headers, tmp_path, monkeypatch):
    from src.utils import llm_usage

    monkeypatch.setattr(llm_usage, "LEDGER_PATH", tmp_path / "none.jsonl")
    body = _stats(client, auth_headers, "/api/admin/llm-usage")
    assert body["available"] is False and body["reason"] == "ledger not found"
    assert body["totals"]["calls"] == 0 and len(body["daily"]) == 7


def test_llm_usage_aggregates_window_and_skips_malformed(client, auth_headers, tmp_path, monkeypatch):
    from src.utils import llm_usage

    ledger = tmp_path / "u.jsonl"
    now = NOW.timestamp()
    rows = [
        {"ts": now, "stage": "fast_review", "model": "m1", "prompt_tokens": 100, "completion_tokens": 10, "cached_tokens": 40},
        {"ts": now, "stage": "fast_review", "model": "m1", "prompt_tokens": 50, "completion_tokens": 5},
        {"ts": now, "stage": "assistant_stream", "model": "m2", "prompt_tokens": 7, "completion_tokens": 3},
        {"ts": now - 40 * 86400, "stage": "old", "model": "m1", "prompt_tokens": 999, "completion_tokens": 999},
        {"ts": now + 86400, "stage": "future", "model": "m1", "prompt_tokens": 999, "completion_tokens": 999},
        {"ts": "yesterday", "stage": "bad_ts", "model": "m1", "prompt_tokens": 1},
    ]
    ledger.write_text("\n".join(json.dumps(r) for r in rows) + "\n{not json\n")
    monkeypatch.setattr(llm_usage, "LEDGER_PATH", ledger)
    body = _stats(client, auth_headers, "/api/admin/llm-usage")
    assert body["available"] is True and body["ledger"]["malformed_lines"] == 1
    assert body["totals"] == {"calls": 3, "prompt_tokens": 157, "completion_tokens": 18, "cached_tokens": 40}
    assert body["by_stage"] == [
        {"stage": "fast_review", "model": "m1", "calls": 2, "prompt_tokens": 150, "completion_tokens": 15,
         "cached_tokens": 40},
        {"stage": "assistant_stream", "model": "m2", "calls": 1, "prompt_tokens": 7, "completion_tokens": 3},
    ]
    assert sum(d["prompt_tokens"] for d in body["daily"]) == 157
    assert body["coverage"]["unrecorded_stages"] == ["claim_verification"]
    assert all(row["stage"] != "future" for row in body["by_stage"])
    assert datetime.fromisoformat(body["ledger"]["last_at"]) < NOW + timedelta(minutes=1)


# ── Search runs ──────────────────────────────────────────────────────


def _run(**fields):
    return {"ts": NOW.timestamp(), "channel": "web", "status": "ok", "cache_hit": False, "elapsed_ms": 1000,
            "results": 5, "analysis": "unified_llm", "reading": "ok", "titles": 0, "author_searched": False, "lookup": "skipped", "confirmed": 0,
            "author_papers": 0, "ranks": [], "degraded": [], "failed_sources": {}, **fields}


def test_search_runs_without_records_are_unavailable_not_zero(client, auth_headers, tmp_path, monkeypatch):
    from src.utils import search_runs

    monkeypatch.setattr(search_runs, "LEDGER_PATH", tmp_path / "none.jsonl")
    monkeypatch.setenv("ANALYTICS_DB_PATH", str(tmp_path / "none.db"))
    body = _stats(client, auth_headers, "/api/admin/search-runs")
    assert body["available"] is False and body["clicks"] is None and "searches" not in body


def test_search_runs_count_what_was_confirmed_and_placed(client, auth_headers, tmp_path, monkeypatch):
    from src.analytics.first_party import AppAnalyticsEvent, record_app_analytics_event
    from src.utils import search_runs

    rows = [
        _run(titles=2, lookup="ok", confirmed=2, ranks=[2, 1], elapsed_ms=3000),
        _run(titles=2, lookup="ok", confirmed=2, ranks=[1, 7], elapsed_ms=2000),
        _run(titles=1, lookup="ok", confirmed=1, ranks=[None], channel="mcp"),
        _run(titles=1, author_searched=True, lookup="provider_error", degraded=["search_named_mode:provider_error"]),
        _run(titles=1, author_searched=True, lookup="ok", author_papers=3),
        _run(analysis="low_confidence_original_query",
             degraded=["query_analysis_mode:original_query_fallback_returned"]),
        _run(reading="fallback_TimeoutError", results=0, degraded=["search_expected_mode:fallback_TimeoutError"]),
        _run(cache_hit=True, reading="skipped", elapsed_ms=1, degraded=["source_incomplete"]),
        _run(degraded=["source_incomplete"], failed_sources={"connected_papers": "error"}),
        _run(status="failed", degraded=["never shown"]),
        _run(ts=(NOW - timedelta(days=40)).timestamp()),
    ]
    ledger = tmp_path / "runs.jsonl"
    ledger.write_text("\n".join(json.dumps(row) for row in rows) + "\n{not json\n")
    monkeypatch.setattr(search_runs, "LEDGER_PATH", ledger)
    analytics = tmp_path / "analytics.db"
    monkeypatch.setenv("ANALYTICS_DB_PATH", str(analytics))
    for name, payload in (
        # As long as production's: analytics cuts the value at 128 characters.
        ("search", {"search_id": "s1", "ranking_variant": "named=1;ce_w=0.0;jev=" + "x" * 120}),
        ("paper_select", {"search_id": "s1", "rank": 1}),
        ("search", {"search_id": "s2", "ranking_variant": "ce_w=0.0"}),
        ("paper_select", {"search_id": "s2", "rank": 9}),
        ("paper_select", {"search_id": "s2", "rank": 4}),
        ("search", {"search_id": "s3", "ranking_variant": "ce_w=0.0"}),
        ("search", {"search_id": "s4"}),  # failed or not academic: nothing was ranked
        ("paper_select", {"search_id": "gone", "rank": 1}),
    ):
        record_app_analytics_event(analytics, AppAnalyticsEvent(None, "client_1234", "session_1234", name, "/", payload))

    body = _stats(client, auth_headers, "/api/admin/search-runs")

    assert body["malformed_lines"] == 1
    assert body["outcomes"] == {"ok": 9, "failed": 1} and body["channels"] == {"web": 9, "mcp": 1}
    assert body["searches"] == {"total": 9, "cached": 1, "empty": 1, "degraded": 2, "source_missing": 1}
    assert body["elapsed_ms"] == {"p50": 1000, "p95": 3000}  # a cached answer says nothing about speed
    assert body["reading"] == {"run": 8, "failed": 1}
    assert body["lookup"] == {
        "run": 5, "failed": 1, "titles": 6, "confirmed": 5, "authors": 1, "authors_found": 1, "pinned": 5, "led": 3,
    }
    assert {item["marker"] for item in body["problems"]} == {
        "search_named_mode:provider_error", "search_expected_mode:fallback_TimeoutError", "connected_papers:error",
    }
    assert body["clicks"] == {
        "named": {"impressions": 1, "ctr_at_1": 1.0, "ctr_at_5": 1.0, "mrr_at_10": 1.0},
        "other": {"impressions": 2, "ctr_at_1": 0.0, "ctr_at_5": 0.5, "mrr_at_10": 0.125},
    }


def test_search_runs_of_a_single_search_are_numbers(client, auth_headers, tmp_path, monkeypatch):
    from src.analytics.first_party import AppAnalyticsEvent, record_app_analytics_event
    from src.utils import search_runs

    analytics = tmp_path / "analytics.db"
    monkeypatch.setenv("ANALYTICS_DB_PATH", str(analytics))
    record_app_analytics_event(  # a search that failed: nothing was ranked, so nothing could be clicked
        analytics, AppAnalyticsEvent(None, "client_1234", "session_1234", "search", "/", {"search_id": "s1"})
    )

    ledger = tmp_path / "runs.jsonl"
    ledger.write_text(json.dumps(_run(lookup="ok")) + "\n")
    monkeypatch.setattr(search_runs, "LEDGER_PATH", ledger)
    body = _stats(client, auth_headers, "/api/admin/search-runs")
    counts = [*body["searches"].values(), *body["reading"].values(), *body["lookup"].values()]
    assert all(type(count) is int for count in counts)
    assert body["clicks"]["other"]["impressions"] == 0


def test_project_counts_are_scoped_to_account_incarnation(conv_db):
    conv_db.write_project("alice", "current", {"name": "one"})
    conv_db.write_project("alice", "current", {"name": "two"})
    conv_db.write_project("alice", "old", {"name": "old"})
    conv_db.write_project("bob", "only", {"name": "other"})
    assert conv_db.project_counts_by_owner() == {
        ("alice", "current"): 2, ("alice", "old"): 1, ("bob", "only"): 1,
    }


# ── Schema ───────────────────────────────────────────────────────────


def test_conversation_db_has_turns_created_index(conv_db):
    with sqlite3.connect(conv_db._db_path) as conn:
        names = [r[1] for r in conn.execute("PRAGMA index_list(turns)")]
    assert "idx_turns_created" in names


def test_source_matching_stops_at_next_question_and_counts_last_retry(client, auth_headers, conv_db):
    cid = _conv(conv_db, "a", "inc-a")
    t = _ago(hours=1)
    ref = [{"type": "research_ref", "kind": "review", "id": "same-id"}]
    answer = [{"type": "review_ref", "session_id": "same-id"}]
    _turn(conv_db, cid, "user", t, blocks=ref)
    _turn(conv_db, cid, "user", t, blocks=ref)
    _turn(conv_db, cid, "assistant", t, status="error", intent="answer_from_review")
    _turn(conv_db, cid, "assistant", t, blocks=answer, intent="answer_from_review")
    source = _stats(client, auth_headers)["source_continuity"]
    assert source["requests"] == 2 and source["exact_matches"] == 1 and source["completed_answers"] == 1
