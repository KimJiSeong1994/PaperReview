"""Offline graph identity checks, including mixed generations of node keys."""

import gc
import threading
import time
import weakref

import networkx as nx
import pytest

from app.SearchAgent import graph_research as gr


def record(**fields):
    return {"title": "Graph Retrieval", "doi": "10.1234/ex.1", "year": "2024", **fields}


def fixture():
    g = nx.MultiDiGraph()
    g.add_node("old-provider-id", **record())
    g.add_node(
        "new-provider-id",
        **record(title="Follow-up", doi="", arxiv_id="2501.10001v2", year="2025"),
        ingestion_query="private",
    )
    g.add_edge("new-provider-id", "old-provider-id", edge_type="CITES")
    return g


def probe(graph, stop=None, deadline=None):
    return gr.neighbors(
        graph,
        record(),
        "citing",
        seen=set(),
        limit=5,
        deadline=time.monotonic() + 5 if deadline is None else deadline,
        stop=stop or threading.Event(),
    )


def test_recover_unique_ids_on_both_ends_without_leaking_graph_fields():
    graph = fixture()
    assert (
        gr._anchor(graph, record(doi="https://doi.org/10.1234/EX.1"))
        == "old-provider-id"
    )
    assert (
        gr._anchor(
            graph,
            record(
                title="Follow-up",
                year="2025",
                doi="",
                url="https://arxiv.org/abs/2501.10001v2",
            ),
        )
        == "new-provider-id"
    )
    rows, status = probe(graph)
    assert status == "ok" and len(rows) == 1
    assert rows[0]["title"] == "Follow-up" and "ingestion_query" not in rows[0]
    assert rows[0]["graph_path"][0]["direction"] == "citing"


@pytest.mark.parametrize(
    "fields",
    [
        {"title": "Another study"},
        {"doi": ""},
        {"doi": "10.9999/missing"},
        {"year": "2023"},
        {"version": "2"},
        {"arxiv_id": "2501.10001v2"},
        {"arxiv_id": "2501.10002v1", "url": "https://arxiv.org/abs/2501.10002v2"},
    ],
)
def test_never_resolve_conflicting_or_title_only_input(fields):
    graph = fixture()
    graph.nodes["old-provider-id"]["version"] = "1"
    assert gr._anchor(graph, record(**fields)) is None


def test_edition_is_not_erased_by_arxiv_lookup():
    g = fixture()
    for edition in ["2501.10001v3", "2501.10001"]:
        assert (
            gr._anchor(
                g, record(title="Follow-up", year="2025", doi="", arxiv_id=edition)
            )
            is None
        )


def test_unique_text_at_known_key_still_works_but_duplicate_under_foreign_key_is_ambiguous():
    g = nx.MultiDiGraph()
    row = record(doi="", abstract="Same article and same abstract. " * 8)
    g.add_node("graph retrieval", **row)
    assert gr._anchor(g, row) == "graph retrieval"
    g.add_node("old-key", **row)
    assert gr._anchor(g, row) is None


def test_duplicate_identifier_even_behind_one_canonical_key_is_not_unique():
    g = fixture()
    g.add_node("doi:10.1234/ex.1", **record())
    assert gr._anchor(g, record()) is None
    assert not probe(g)[0]


def test_conflicting_ids_cannot_choose_between_two_nodes():
    g = fixture()
    assert gr._anchor(g, record(arxiv_id="2501.10001v2")) is None


def test_invalid_doi_and_missing_public_title_are_not_recovery_keys():
    g = nx.MultiDiGraph()
    g.add_node("legacy", **record(doi="not-doi"))
    assert gr._anchor(g, record(doi="not-doi")) is None
    g = fixture()
    assert gr._anchor(g, record(title="")) is None


def test_abort_and_deadline_skip_lookup_and_recovery_remains_available():
    g = fixture()
    stop = threading.Event()
    stop.set()
    assert probe(g, stop=stop) == ([], "deadline")
    assert probe(g, deadline=time.monotonic() - 1) == ([], "deadline")
    assert probe(g)[1] == "ok"


def test_reload_never_uses_previous_index_and_does_not_retain_graph():
    g = fixture()
    assert gr._anchor(g, record()) == "old-provider-id"
    old = weakref.ref(g)
    del g
    gc.collect()
    assert old() is None
    g = fixture()
    nx.relabel_nodes(g, {"old-provider-id": "reloaded"}, copy=False)
    assert gr._anchor(g, record()) == "reloaded"


def test_index_build_cancellation_does_not_publish_partial_snapshot(monkeypatch):
    from app.SearchAgent import graph_identity

    stop = threading.Event()
    original = graph_identity.source_facts

    def cancel_during_scan(paper):
        stop.set()
        return original(paper)

    g = fixture()
    with monkeypatch.context() as patch:
        patch.setattr(graph_identity, "source_facts", cancel_during_scan)
        assert probe(g, stop=stop) == ([], "deadline")
    assert probe(g)[1] == "ok"


def test_concurrent_readers_scan_each_snapshot_once(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from unittest.mock import Mock

    from app.SearchAgent import graph_identity

    g = fixture()
    count = Mock(wraps=graph_identity.source_facts)
    monkeypatch.setattr(graph_identity, "source_facts", count)
    with ThreadPoolExecutor(max_workers=4) as workers:
        assert all(state == "ok" for _, state in workers.map(probe, [g] * 20))
    assert count.call_count == g.number_of_nodes()


def test_edition_in_link_and_explicit_version_must_agree():
    g = fixture()
    item = record(
        title="Follow-up", doi="", arxiv_id="2501.10001v2", year=2025, version="v1"
    )
    assert gr._anchor(g, item) is None


def test_canonical_storage_id_must_not_contradict_record():
    g = nx.MultiDiGraph()
    g.add_node("doi:10.1234/not-me", **record())
    assert gr._anchor(g, record()) is None


def test_already_selected_result_must_agree_with_the_resolved_neighbor():
    g = fixture()
    wrong = record(title="Follow-up", doi="", arxiv_id="2501.10001v2", year=1999)
    key = gr._key(wrong)
    assert gr.neighbors(
        g,
        record(),
        "citing",
        seen={key},
        linkable={key: wrong},
        limit=3,
        stop=threading.Event(),
        deadline=time.monotonic() + 5,
    ) == ([], "no_neighbors")
