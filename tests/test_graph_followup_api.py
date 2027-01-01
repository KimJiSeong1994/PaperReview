"""The default search can probe the local graph without rerunning or saving the query."""

import asyncio
import sys
import threading
import time
from types import SimpleNamespace
from unittest.mock import Mock

import networkx as nx
import pytest

import routers.search as router

PATH = "/api/search/graph-followup"
BODY = {
    "query": "  citation graph  ",
    "papers": [{"title": "First"}, {"title": "Second"}],
}
RESULT = {
    "reason": "exact",
    "stop_reason": "sufficient",
    "steps": [],
    "additions": [],
    "evidence": [],
    "needs_external": False,
}


@pytest.fixture
def local_only(monkeypatch):
    monkeypatch.setenv("JH_GRAPH_AGENTIC_RAG", "1")
    monkeypatch.delenv("JH_GRAPH_FOLLOWUP", raising=False)
    monkeypatch.setattr(router, "_router_shutdown", threading.Event())
    monkeypatch.setattr(router, "_router_request_stops", set())
    forbidden = Mock(side_effect=AssertionError("no external calls or saves"))
    for name in ("get_openai_client", "search_papers", "_admit_save"):
        monkeypatch.setattr(router, name, forbidden)
    router.limiter.reset()
    yield
    router.limiter.reset()
    forbidden.assert_not_called()
    assert not router._router_request_stops


@pytest.fixture
def followup(monkeypatch, local_only):
    worker = Mock(return_value=RESULT)
    monkeypatch.setitem(
        sys.modules,
        "app.SearchAgent.adaptive_graph",
        SimpleNamespace(adaptive_graph=worker),
    )
    return worker


async def test_real_engine_exact_lookup_then_local_comparison(
    client, auth_headers, local_only, monkeypatch
):
    seed = {
        "title": "Graph method",
        "doi": "10.1000/1",
        "year": "2023",
        "abstract": "Graph retrieval improves recall.",
    }
    graph = nx.MultiDiGraph()
    graph.add_node("doi:10.1000/1", **seed)
    graph.add_node(
        "doi:10.1000/2",
        title="Second method",
        doi="10.1000/2",
        year="2024",
        abstract="Graph retrieval improves precision.",
        full_text="private",
    )
    graph.add_edge("doi:10.1000/1", "doi:10.1000/2", edge_type="SIMILAR_TO")
    load = Mock(return_value=graph)
    monkeypatch.setattr(router, "_load_graph_cached", load)

    exact = await client.post(
        PATH, headers=auth_headers, json={"query": seed["title"], "papers": [seed]}
    )
    assert exact.status_code == 200
    assert exact.json()["reason"] == "exact" and not exact.json()["steps"]
    load.assert_not_called()

    comparison = await client.post(
        PATH,
        headers=auth_headers,
        json={"query": "graph vs retrieval", "papers": [seed]},
    )
    assert comparison.status_code == 200 and "private" not in comparison.text
    result = comparison.json()
    assert result["reason"] == "comparison"
    assert result["evidence"][0]["excerpt"] == seed["abstract"]
    (candidate,) = result["additions"]
    assert candidate["via"] == "similar" and candidate["seed_rank"] == 1
    assert candidate["url"] == "https://doi.org/10.1000/2"
    load.assert_called_once()


async def test_reuses_ranked_results_with_a_single_deadline(
    client, auth_headers, followup
):
    start = time.monotonic()
    response = await client.post(
        PATH, headers=auth_headers, json={**BODY, "year_start": 2022, "year_end": 2025}
    )
    assert response.status_code == 200 and response.json() == RESULT
    followup.assert_called_once()
    (query, papers), options = followup.call_args
    assert query == "citation graph"
    assert [p["title"] for p in papers] == ["First", "Second"]
    assert all(p["abstract"] == "" for p in papers)
    assert options["load_graph"] is router._load_graph_cached
    assert (options["year_start"], options["year_end"]) == (2022, 2025)
    assert start < options["deadline"] <= time.monotonic() + 15
    assert options["stop"].is_set()


async def test_followup_can_be_disabled_without_disabling_manual_search(
    client, auth_headers, followup, monkeypatch
):
    monkeypatch.setenv("JH_GRAPH_FOLLOWUP", "0")
    caps = (await client.get("/api/version")).json()["capabilities"]
    assert "graph_agentic" in caps and "graph_followup" not in caps
    assert (await client.post(PATH, json=BODY, headers=auth_headers)).status_code == 404
    followup.assert_not_called()


async def test_auth_and_feature_gate(client, auth_headers, followup, monkeypatch):
    assert (await client.post(PATH, json=BODY)).status_code == 401
    monkeypatch.delenv("JH_GRAPH_AGENTIC_RAG")
    assert (await client.post(PATH, json=BODY, headers=auth_headers)).status_code == 404
    followup.assert_not_called()


@pytest.mark.parametrize(
    "invalid",
    [
        {"query": "   "},
        {"query": "x" * 401},
        {"context": "secret"},
        {"save_papers": False},
        {"year_start": True},
        {"year_end": "2022"},
        {"year_start": 2024, "year_end": 2022},
        {"papers": [{"title": "title"}] * 11},
        {"papers": [{"title": " "}]},
        {"papers": [{"title": "x" * 501}]},
        {"papers": [{"title": "x", "abstract": "a" * 4001}]},
        {"papers": [{"title": "x", "private_note": "hidden"}]},
    ],
)
async def test_only_bounded_public_metadata(client, auth_headers, followup, invalid):
    response = await client.post(PATH, headers=auth_headers, json={**BODY, **invalid})
    assert response.status_code == 422
    followup.assert_not_called()


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (asyncio.TimeoutError(), 504),
        (router.SearchCapacityExceeded("search_graph"), 503),
        (RuntimeError("backend-secret"), 503),
    ],
)
async def test_failures_do_not_expose_worker_details(
    client, auth_headers, followup, error, status
):
    followup.side_effect = error
    response = await client.post(PATH, headers=auth_headers, json=BODY)
    assert response.status_code == status
    assert "backend-secret" not in response.text
    if isinstance(error, router.SearchCapacityExceeded):
        assert response.headers["Retry-After"] == "1"
    assert followup.call_args.kwargs["stop"].is_set()


@pytest.mark.parametrize(("reason", "status"), [("cancelled", 499), ("deadline", 504)])
async def test_no_partial_results_after_early_exit(
    client, auth_headers, followup, reason, status
):
    followup.return_value = {
        **RESULT,
        "stop_reason": reason,
        "additions": ["partial-result"],
    }
    response = await client.post(PATH, headers=auth_headers, json=BODY)
    assert response.status_code == status
    assert "partial-result" not in response.text


async def test_disconnect_suppresses_late_success(
    client, auth_headers, followup, monkeypatch
):
    started = threading.Event()

    async def disconnected(_request, stop):
        while not started.is_set():
            await asyncio.sleep(0.001)
        stop.set()

    def late_worker(*args, stop, **kwargs):
        started.set()
        assert stop.wait(2)
        return {**RESULT, "additions": ["late-result"]}

    monkeypatch.setattr(router, "_watch_graph_disconnect", disconnected)
    followup.side_effect = late_worker
    response = await client.post(PATH, headers=auth_headers, json=BODY)
    assert response.status_code == 499 and "late-result" not in response.text


async def test_per_minute_limit_blocks_before_worker(client, auth_headers, followup):
    for _ in range(20):
        assert (
            await client.post(PATH, headers=auth_headers, json=BODY)
        ).status_code == 200
    assert (await client.post(PATH, headers=auth_headers, json=BODY)).status_code == 429
    assert followup.call_count == 20
