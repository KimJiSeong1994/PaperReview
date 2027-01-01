"""Feedback is explicit, scoped to an account generation and separate from analytics."""

import asyncio
import json
import threading
import sqlite3
from unittest.mock import Mock

import pytest

from app.SearchAgent import adaptive_graph
from routers import graph_learning
from src import search_feedback as feedback

PATH = "/api/search/graph-learning"
FOLLOW = "/api/search/graph-followup"
QUERY = {
    "query": "private query text",
    "papers": [{"title": "private seed", "abstract": "private abstract"}],
}
OUT = {
    "reason": "weak",
    "stop_reason": "candidates_found",
    "additions": [
        {"title": "hidden doc", "url": "https://doi.org/10.1234/abc", "via": "citing"},
        {"title": "other doc", "url": "https://doi.org/10.1234/def", "via": "similar"},
    ],
    "steps": [{"action": "citing", "status": "ok", "new": 1}],
    "evidence": [],
    "needs_external": False,
}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("JH_GRAPH_AGENTIC_RAG", "1")
    monkeypatch.setenv("JH_GRAPH_FOLLOWUP", "1")
    monkeypatch.setenv("JH_GRAPH_LEARNING", "1")
    monkeypatch.setenv("GRAPH_LEARNING_DB_PATH", str(tmp_path / "learning.db"))
    graph_learning.limiter.reset()
    run = Mock(return_value=OUT)
    monkeypatch.setattr(adaptive_graph, "adaptive_graph", run)
    yield run
    graph_learning.limiter.reset()


async def prepare(client, headers):
    response = await client.post(PATH + "/prepare", headers=headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()


async def change(client, headers, enabled):
    edit = (await prepare(client, headers))["edit"]
    return await client.put(
        PATH, headers=headers, json={"enabled": enabled, "edit": edit}
    )


async def start(client, headers, grant, number):
    data = {
        **QUERY,
        "learning": {
            "grant": grant,
            "search_id": f"{number:032x}",
            "surface": "search",
            "cache_hit": True,
        },
    }
    response = await client.post(FOLLOW, headers=headers, json=data)
    assert response.status_code == 200, response.text
    return response.json()


async def event(client, headers, attempt, kind, status=200, **values):
    response = await client.post(
        PATH + "/events",
        headers=headers,
        json={"attempt": attempt, "kind": kind, **values},
    )
    assert response.status_code == status, response.text
    return response.json()


async def test_default_off_strict_and_revocable(
    client, auth_headers, store, monkeypatch
):
    assert (await client.get(PATH)).status_code == 401
    assert (await client.get(PATH, headers=auth_headers)).json()["grant"] is None
    assert (await client.post(FOLLOW, headers=auth_headers, json=QUERY)).json() == OUT
    assert not feedback.feedback_path().exists()
    assert (
        await client.put(PATH, headers=auth_headers, json={"enabled": "true"})
    ).status_code == 422
    grant = (await change(client, auth_headers, True)).json()["grant"]
    assert (
        await client.post(
            FOLLOW,
            headers=auth_headers,
            json={**QUERY, "learning": {"grant": grant, "query": "bad"}},
        )
    ).status_code == 422
    attempt = (await start(client, auth_headers, grant, 1))["attempt"]
    await event(client, auth_headers, attempt, "helpful", 409, slot=1)
    await event(client, auth_headers, attempt, "expanded", 409, slots=[3])
    await event(client, auth_headers, attempt, "expanded", 422, slots=[1, 1])
    await event(client, auth_headers, attempt, "expanded", 422, slots=[1], text="raw")
    await event(client, auth_headers, attempt, "expanded", slots=[2])
    await event(client, auth_headers, attempt, "opened", 409, slot=1)
    await event(client, auth_headers, attempt, "viewed", slot=2)
    await event(client, auth_headers, attempt, "opened", slot=2)
    with feedback.ledger() as db:
        dump = " ".join(db.iterdump())
        assert all(
            v not in dump
            for v in ["test-admin", "private", "doi.org", "hidden doc", "other doc"]
        )
        assert tuple(
            db.execute(
                "SELECT surface,cache_hit,expanded,retained FROM attempts"
            ).fetchone()
        ) == ("search", 1, 1, 1)
        assert tuple(
            db.execute(
                "SELECT position,viewed,opened,rating FROM candidates WHERE slot=2"
            ).fetchone()
        ) == (1, 1, 1, 0)
    monkeypatch.setenv("JH_GRAPH_LEARNING", "0")
    assert (await change(client, auth_headers, False)).json()["grant"] is None
    assert (await change(client, auth_headers, True)).status_code == 404
    monkeypatch.setenv("JH_GRAPH_LEARNING", "1")
    grant2 = (await change(client, auth_headers, True)).json()["grant"]
    assert grant2 != grant
    await event(client, auth_headers, attempt, "helpful", 409, slot=2)
    assert "attempt" not in await start(client, auth_headers, grant, 2)
    with feedback.ledger() as db:
        for table in ("attempts", "candidates"):
            assert not db.execute(f"SELECT * FROM {table}").fetchall()


async def test_clicks_retries_and_directional_results_do_not_train(
    client, auth_headers, store
):
    grant = (await change(client, auth_headers, True)).json()["grant"]
    for i in [1, 1, 2, 3]:
        result = await start(client, auth_headers, grant, i)
        assert "preferred_relation" not in store.call_args.kwargs
        attempt = result["attempt"]
        await event(client, auth_headers, attempt, "expanded", slots=[1, 2])
        await event(client, auth_headers, attempt, "opened", slot=2)
        for _ in range(2):
            info = await event(client, auth_headers, attempt, "helpful", slot=1)
            assert info["preferred"] == ("citing" if i == 3 else None)
    await start(client, auth_headers, grant, 4)
    assert store.call_args.kwargs["preferred_relation"] == "citing"
    assert (await client.get(PATH, headers=auth_headers)).json()["votes"] == 3
    assert (await event(client, auth_headers, attempt, "irrelevant", slot=1))[
        "preferred"
    ] is None
    assert (await event(client, auth_headers, attempt, "clear", slot=1))[
        "preferred"
    ] is None
    store.return_value = {**OUT, "reason": "citing"}
    for i in range(5, 8):
        attempt = (await start(client, auth_headers, grant, i))["attempt"]
        await event(client, auth_headers, attempt, "expanded", slots=[1])
        assert (await event(client, auth_headers, attempt, "helpful", slot=1))[
            "preferred"
        ] is None


def test_account_isolation_expiry_and_late_write(store, monkeypatch):
    grant = feedback.settings("account1", True, feedback.prepare("account1")["edit"])[
        "grant"
    ]
    context = graph_learning.LearningContext(
        grant=grant, search_id="f" * 32, surface="conversation"
    )
    assert feedback.begin("account2", context) is None
    attempt, _ = feedback.begin("account1", context)
    assert not feedback.complete("account2", attempt, OUT, 1)
    assert feedback.complete("account1", attempt, OUT, 1)
    seen = graph_learning.Observation(attempt=attempt, kind="expanded", slots=[1])
    with pytest.raises(feedback.StaleFeedback):
        feedback.observe("account2", seen)
    now = feedback.time.time()
    monkeypatch.setattr(feedback.time, "time", lambda: now + feedback.WINDOW + 2)
    with pytest.raises(feedback.StaleFeedback):
        feedback.observe("account1", seen)
    again, _ = feedback.begin("account1", context)
    feedback.erase("account1")
    assert not feedback.complete("account1", again, OUT, 2)
    with feedback.ledger() as db:
        assert not db.execute("SELECT * FROM attempts").fetchall()


async def test_optional_measurement_failure_preserves_results(
    client, auth_headers, store, monkeypatch
):
    grant = (await change(client, auth_headers, True)).json()["grant"]
    monkeypatch.setattr(
        feedback, "begin", Mock(side_effect=sqlite3.OperationalError("private path"))
    )
    assert await start(client, auth_headers, grant, 1) == OUT


async def test_edit_is_account_bound_single_use_and_expires(
    client, auth_headers, store, monkeypatch
):
    assert (await client.post(PATH + "/prepare")).status_code == 401
    assert (
        await client.put(PATH, headers=auth_headers, json={"enabled": True})
    ).status_code == 422
    first = await prepare(client, auth_headers)
    assert first["grant"] is None

    async def enable(edit):
        return await client.put(
            PATH, headers=auth_headers, json={"enabled": True, "edit": edit}
        )

    newer = await prepare(client, auth_headers)
    assert (await enable(first["edit"])).status_code == 409
    assert (await enable(feedback.prepare("other")["edit"])).status_code == 409
    assert (await enable(newer["edit"])).status_code == 200
    assert (await enable(newer["edit"])).status_code == 409
    before = await prepare(client, auth_headers)
    assert (
        before["grant"]
        == (await client.get(PATH, headers=auth_headers)).json()["grant"]
    )
    assert (await change(client, auth_headers, False)).status_code == 200
    assert (await enable(before["edit"])).status_code == 409
    expired = await prepare(client, auth_headers)
    now = feedback.time.time()
    monkeypatch.setattr(feedback.time, "time", lambda: now + 121)
    assert (await enable(expired["edit"])).status_code == 409
    assert (await client.get(PATH, headers=auth_headers)).json()["grant"] is None


def test_concurrent_confirm_uses_one_edit_once(store):
    from concurrent.futures import ThreadPoolExecutor

    edit = feedback.prepare("alice")["edit"]

    def confirm():
        try:
            return feedback.settings("alice", True, edit)["grant"]
        except feedback.StaleFeedback:
            return None

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(lambda _: confirm(), range(2)))
    assert sum(result is not None for result in results) == 1


async def test_optional_budget_blocks_late_begin_after_account_lock(store, monkeypatch):
    from contextlib import contextmanager
    from types import SimpleNamespace
    from routers.deps.auth import AuthenticatedPrincipal

    grant = feedback.settings("alice", True, feedback.prepare("alice")["edit"])["grant"]
    context = graph_learning.LearningContext(
        grant=grant, search_id="2" * 32, surface="search"
    )
    release = threading.Event()
    finished = threading.Event()

    @contextmanager
    def slow_guard(*args):
        try:
            release.wait(3)
            yield
        finally:
            finished.set()

    monkeypatch.setattr(
        graph_learning,
        "_get_user_db",
        lambda: SimpleNamespace(account_guard=slow_guard),
    )
    try:
        result = await asyncio.wait_for(
            graph_learning.optional(
                AuthenticatedPrincipal("alice", "alice"), feedback.begin, context
            ),
            timeout=1,
        )
        assert result is None
    finally:
        release.set()
    assert await asyncio.to_thread(finished.wait, 2)
    with feedback.ledger() as db:
        assert not db.execute("SELECT * FROM attempts").fetchall()


def test_unknown_grants_and_attempts_do_not_create_storage(store):
    context = graph_learning.LearningContext(
        grant="a" * 32, search_id="b" * 32, surface="search"
    )
    assert feedback.begin("missing", context) is None
    assert not feedback.complete("missing", "c" * 32, OUT, 1)
    with pytest.raises(feedback.StaleFeedback):
        feedback.observe(
            "missing",
            graph_learning.Observation(attempt="c" * 32, kind="viewed", slot=1),
        )
    assert not feedback.feedback_path().exists()


def test_expired_observation_cannot_undo_retention_cleanup(store, monkeypatch):
    owner = "reader"
    grant = feedback.settings(owner, True, feedback.prepare(owner)["edit"])["grant"]
    context = graph_learning.LearningContext(
        grant=grant, search_id="a" * 32, surface="search"
    )
    attempt, _ = feedback.begin(owner, context)
    assert feedback.complete(owner, attempt, OUT, 10)
    expired = feedback.prepare(owner)["edit"]
    now = feedback.time.time()
    monkeypatch.setattr(feedback.time, "time", lambda: now + feedback.WINDOW + 1)
    with pytest.raises(feedback.StaleFeedback):
        feedback.observe(
            owner,
            graph_learning.Observation(attempt=attempt, kind="expanded", slots=[1]),
        )
    with sqlite3.connect(feedback.feedback_path()) as db:
        for table in ("attempts", "candidates", "edits"):
            assert not db.execute(f"SELECT 1 FROM {table}").fetchone()
    with pytest.raises(feedback.StaleFeedback):
        feedback.settings(owner, False, expired)
    assert feedback.settings(owner)["grant"] == grant


def test_sqlite_math_extensions_are_not_required(store):
    grant = feedback.settings("reader", True, feedback.prepare("reader")["edit"])[
        "grant"
    ]
    with feedback.ledger() as db:
        # Reject sign() even on developer systems compiled with math extensions.
        def deny_sign(code, first, second, database, origin):
            if code == sqlite3.SQLITE_FUNCTION and second == "sign":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        db.set_authorizer(deny_sign)
        assert feedback.preference(db, grant) is None


async def test_real_graph_prefers_only_after_three_votes_and_forgets_on_revoke(
    client, auth_headers, tmp_path, monkeypatch
):
    import networkx as nx
    from routers import search as search_router

    monkeypatch.setenv("JH_GRAPH_AGENTIC_RAG", "1")
    monkeypatch.setenv("JH_GRAPH_FOLLOWUP", "1")
    monkeypatch.setenv("JH_GRAPH_LEARNING", "1")
    monkeypatch.setenv("GRAPH_LEARNING_DB_PATH", str(tmp_path / "real.db"))
    graph_learning.limiter.reset()
    seed = {"title": "Graph discovery", "doi": "10.9999/1", "year": "2020"}
    g = nx.MultiDiGraph()
    g.add_node("doi:10.9999/1", **seed)
    g.add_node("doi:10.9999/2", title="Independent study", doi="10.9999/2", year="2024")
    g.add_edge("doi:10.9999/2", "doi:10.9999/1", edge_type="CITES")
    monkeypatch.setattr(search_router, "_load_graph_cached", lambda: g)
    grant = (await change(client, auth_headers, True)).json()["grant"]

    async def check(i, query="관련 논문"):
        response = await client.post(
            FOLLOW,
            headers=auth_headers,
            json={
                "query": query,
                "papers": [seed],
                "learning": {
                    "grant": grant,
                    "search_id": f"{i:032x}",
                    "surface": "conversation",
                },
            },
        )
        assert response.status_code == 200, response.text
        return response.json()

    for i in range(3):
        result = await check(i)
        assert [s["action"] for s in result["steps"]] == ["similar", "citing"]
        assert result["additions"][0]["via"] == "citing"
        attempt = result["attempt"]
        await event(client, auth_headers, attempt, "expanded", slots=[1])
        await event(client, auth_headers, attempt, "helpful", slot=1)
    preferred = await check(3)
    assert [s["action"] for s in preferred["steps"]] == ["citing"]
    constrained = await check(4, "이 논문의 선행연구")
    assert [s["action"] for s in constrained["steps"]] == ["references"]
    assert (await change(client, auth_headers, False)).json()["grant"] is None
    restored = await check(5)
    assert "attempt" not in restored
    assert [s["action"] for s in restored["steps"]] == ["similar", "citing"]
    graph_learning.limiter.reset()


@pytest.mark.parametrize("switch", ["JH_GRAPH_FOLLOWUP", "JH_GRAPH_AGENTIC_RAG"])
async def test_disable_search_keeps_withdrawal_available(
    client, auth_headers, store, monkeypatch, switch
):
    await change(client, auth_headers, True)
    monkeypatch.setenv(switch, "0")
    caps = (await client.get("/api/version")).json()["capabilities"]
    assert "graph_learning_settings" in caps and "graph_followup" not in caps
    assert (await client.get(PATH, headers=auth_headers)).json()["available"] is False
    assert (await change(client, auth_headers, False)).json()["grant"] is None
    assert (await change(client, auth_headers, True)).status_code == 404
