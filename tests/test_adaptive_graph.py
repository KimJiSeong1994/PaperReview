"""Exercise the default, local-only graph policy with synthetic public records."""

import sqlite3
import threading
import time
from contextlib import closing
from unittest.mock import Mock

import networkx as nx
import pytest

from app.SearchAgent.adaptive_graph import adaptive_graph
from src.collector.paper import kci_citation_graph, kci_searcher


def paper(i, **updates):
    return {
        "doi": f"10.1000/{i}",
        "title": f"Graph method {i}",
        "year": str(2020 + i),
        "abstract": f"Graph retrieval improved accuracy in experiment {i}.",
        "source": "openalex",
        **updates,
    }


def graph():
    index = nx.MultiDiGraph()
    for i in range(1, 6):
        index.add_node(f"doi:10.1000/{i}", **paper(i), full_text="never expose")
    for src, dst, edge in [(2, 1, "CITES"), (1, 3, "CITES"), (1, 4, "SIMILAR_TO")]:
        index.add_edge(f"doi:10.1000/{src}", f"doi:10.1000/{dst}", edge_type=edge)
    return index


def run(query, papers, **kwargs):
    kwargs.setdefault("deadline", time.monotonic() + 5)
    kwargs.setdefault("stop", threading.Event())
    kwargs.setdefault("load_graph", graph)
    return adaptive_graph(query, papers, **kwargs)


@pytest.mark.parametrize(
    "query", ["Graph METHOD 1!", "https://doi.org/10.1000/1", "arXiv:2401.12345"]
)
def test_lookup_does_not_expand(query):
    load = Mock()
    result = run(query, [paper(1)], load_graph=load)
    assert result["reason"] == "exact" and not result["needs_external"]
    assert not result["steps"] and not result["additions"]
    load.assert_not_called()


def test_quality_gate_does_not_count_irrelevant_or_duplicate_abstracts():
    load = Mock(return_value=None)
    assert run("graph retrieval", [], load_graph=load)["reason"] == "empty"
    enough = run("graph retrieval", [paper(2), paper(1)], load_graph=load)
    assert enough["reason"] == "sufficient" and not enough["needs_external"]
    assert [e["rank"] for e in enough["evidence"]] == [1, 2]
    load.assert_not_called()
    weak = run(
        "graph retrieval",
        [paper(1), paper(1), paper(5, abstract="Irrelevant.")],
        load_graph=load,
    )
    assert weak["reason"] == "weak" and weak["needs_external"]
    assert len(weak["evidence"]) == 1
    load.assert_called_once()


@pytest.mark.parametrize(
    ("query", "reason", "target"),
    [
        ("Graph method 1의 후속 연구", "citing", 2),
        ("References of graph method 1", "references", 3),
        ("Graph method 1 관련 논문", "related", 4),
        ("Graph 최신 연구 동향", "recent", 2),
        ("graph vs retrieval", "comparison", 4),
    ],
)
def test_plan_respects_direction_and_exposes_only_public_fields(query, reason, target):
    result = run(query, [paper(1)])
    assert result["reason"] == reason
    candidate = result["additions"][0]
    assert candidate["url"] == f"https://doi.org/10.1000/{target}"
    assert (
        candidate["seed_rank"] == 1 and candidate["via"] == result["steps"][0]["action"]
    )
    assert "never expose" not in str(result)
    if reason in {"citing", "references"}:
        assert not result["evidence"]
        assert all(step["action"] == reason for step in result["steps"])


def test_evidence_uses_original_rank_and_keeps_qualification():
    abstract = (
        "Graph retrieval improved accuracy. However, this effect may be temporary."
    )
    result = run(
        "graph retrieval",
        [paper(1, abstract=""), paper(5, abstract=abstract), paper(2)],
    )
    assert result["reason"] == "weak"
    assert {"rank": 2, "excerpt": abstract, "signal": "uncertain"} in result["evidence"]


def test_duplicate_candidates_and_unknown_or_out_of_range_years_are_hidden():
    g = graph()
    g.nodes["doi:10.1000/5"].pop("year")
    g.add_edge("doi:10.1000/5", "doi:10.1000/1", edge_type="CITES")
    papers = [paper(1), paper(2)]
    first = run(
        "graph 후속 논문", papers, load_graph=lambda: g, year_start=2021, year_end=2022
    )
    assert first["additions"] == []
    second = run("graph 후속 논문", [paper(1)], load_graph=lambda: g, year_end=2021)
    assert not second["additions"]


def test_upper_bounds_and_graph_load_once():
    g = graph()
    load = Mock(return_value=g)
    result = run("graph 후속 연구", [paper(i) for i in [1, 3, 4, 5]], load_graph=load)
    assert len(result["steps"]) <= 3
    load.assert_called_once()
    for i in range(6, 16):
        g.add_node(f"doi:10.1000/{i}", **paper(i))
        g.add_edge(f"doi:10.1000/{i}", "doi:10.1000/1", edge_type="CITES")
    result = run("graph 후속 연구", [paper(1)], load_graph=load)
    assert len(result["additions"]) == 6
    assert result["stop_reason"] == "candidates_found" and len(result["steps"]) == 1


def test_missing_or_failed_index_does_not_erase_initial_evidence():
    load = Mock(side_effect=OSError("sensitive filesystem path"))
    result = run("graph retrieval", [paper(1)], load_graph=load)
    assert result["stop_reason"] == "index_unavailable" and result["evidence"]
    assert "sensitive" not in str(result)
    load.assert_called_once()


def test_deadlines_and_cancellation_skip_or_discard_late_results():
    stop = threading.Event()
    load = Mock()
    assert (
        run("graph", [paper(1)], deadline=0, load_graph=load)["stop_reason"]
        == "deadline"
    )
    stop.set()
    assert (
        run("graph", [paper(1)], stop=stop, load_graph=load)["stop_reason"]
        == "cancelled"
    )
    load.assert_not_called()
    stop.clear()

    def cancel():
        stop.set()
        return graph()

    result = run("graph", [paper(1)], load_graph=cancel, stop=stop)
    assert result["stop_reason"] == "cancelled" and not result["additions"]


def test_kci_uses_direct_doi_links_in_local_index(tmp_path, monkeypatch):
    path = tmp_path / "local.db"
    monkeypatch.setenv("KCI_DB_PATH", str(path))
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript(kci_searcher._SCHEMA)
        db.executemany(
            "INSERT INTO kci(rowid,title,year) VALUES (?,?,?)",
            [(1, "연구", 2020), (2, "후속편", 2021), (3, "제목만 일치", 2021)],
        )
    with closing(sqlite3.connect(kci_citation_graph.graph_path(path))) as db, db:
        db.executescript(kci_citation_graph._SCHEMA)
        db.executemany(
            "INSERT INTO kci_cites VALUES (?,?,?)", [(2, 1, "doi"), (3, 1, "title")]
        )
    load = Mock()
    result = run(
        "국내 후속 연구", [{"title": "연구", "kci_id": "ART000000001"}], load_graph=load
    )
    (item,) = result["additions"]
    assert item["via"] == "kci_citing" and item["url"].endswith("ART000000002")
    assert item["source"] == "KCI" and item["title"] == "후속편"
    load.assert_not_called()


def test_unresolved_seed_does_not_consume_following_probes():
    # The best lexical hit is missing in the graph. The next seed has a real edge.
    missing = paper(6, title="Graph retrieval variants")
    result = run("graph retrieval", [missing, paper(1, abstract="")])
    assert result["steps"][0]["status"] == "unresolved_seed"
    assert result["additions"][0]["seed_rank"] == 2
    assert len(result["steps"]) <= 3


def test_local_controller_replans_up_to_three_times_without_overclaiming():
    g = graph()
    for _, node in g.nodes(data=True):
        node["abstract"] = ""
    result = run("graph vs retrieval", [paper(1, abstract="")], load_graph=lambda: g)
    assert [step["action"] for step in result["steps"]] == [
        "similar",
        "citing",
        "references",
    ]
    assert result["stop_reason"] == "action_limit" and result["needs_external"]
    assert len(result["additions"]) == 3


def test_two_abstracts_matching_only_a_generic_term_are_not_sufficient():
    result = run("graph aviation safety", [paper(1), paper(2)], load_graph=lambda: None)
    assert result["reason"] == "weak" and result["needs_external"]


def test_only_verified_public_targets_are_linked():
    g = graph()
    g.add_node(
        "unverified", title="Unverified", url="javascript:alert(1)", abstract="X" * 140
    )
    g.add_edge("unverified", "doi:10.1000/1", edge_type="CITES", weight=20)
    g.nodes["doi:10.1000/2"]["url"] = "https://example.org/private-link"
    result = run("graph 후속 논문", [paper(1)], load_graph=lambda: g)
    assert [paper["url"] for paper in result["additions"]] == [
        "https://doi.org/10.1000/2"
    ]
    assert "javascript:" not in str(result) and "private-link" not in str(result)


def test_no_progress_stops_before_consuming_all_actions():
    result = run("graph 후속 논문", [paper(i) for i in (4, 5, 3)], load_graph=graph)
    assert len(result["steps"]) == 2 and result["stop_reason"] == "no_progress"


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("Graph method 1 후속연구", "citing"),
        ("Graph method 1의 선행연구", "references"),
        ("Graph method 1의 참고 문헌", "references"),
        ("Graph method 1의 피인용 논문", "citing"),
    ],
)
def test_spacing_and_aliases_never_switch_direction(query, expected):
    result = run(query, [paper(1)])
    assert result["additions"]
    assert {step["action"] for step in result["steps"]} == {expected}
    assert {row["via"] for row in result["additions"]} == {expected}


def test_explicit_id_and_version_constrain_eligible_seed():
    found = run("10.1000/1의 후속연구", [paper(3), paper(1)])
    assert [item["seed_rank"] for item in found["additions"]] == [2]
    assert found["reason"] == "citing"
    for missing in (
        "10.1000/10의 후속연구",
        "arXiv:2401.12345v2의 선행연구",
        "ART000000001의 피인용 논문",
    ):
        load = Mock()
        result = run(missing, [paper(1, arxiv_id="2401.12345v1")], load_graph=load)
        assert result["stop_reason"] == "unresolved_seed" and result["needs_external"]
        assert not result["steps"] and not result["additions"]
        load.assert_not_called()


def test_both_directions_have_room_and_a_link_is_not_text_evidence():
    g = graph()
    for n in range(7, 17):
        g.add_node(f"doi:10.1000/{n}", **paper(n))
        g.add_edge("doi:10.1000/1", f"doi:10.1000/{n}", edge_type="CITES")
    result = run("선행연구 및 후속연구", [paper(1)], load_graph=lambda: g)
    assert result["reason"] == "both"
    assert {item["via"] for item in result["additions"]} == {"citing", "references"}
    assert len(result["additions"]) <= 6
    assert result["stop_reason"] == "candidates_found" and not result["needs_external"]
    result = run("선행연구 및 후속연구", [paper(2)], load_graph=lambda: g)
    assert result["needs_external"] and result["stop_reason"] != "sufficient"


def test_recent_comparison_only_follows_requested_direction():
    g = graph()
    for i in (6, 7):
        g.add_node(f"doi:10.1000/{i}", **paper(i, abstract=""))
        g.add_edge(f"doi:10.1000/{i}", "doi:10.1000/1", edge_type="CITES", weight=7 - i)
    result = run("최신 후속연구의 방법 비교", [paper(1)], load_graph=lambda: g)
    assert [p["year"] for p in result["additions"]] == ["2027", "2026", "2022"]
    assert all(step["action"] == "citing" for step in result["steps"])
    assert result["needs_external"]


def test_preference_applies_only_to_unconstrained_first_seed():
    for query in ("graph", "graph 관련 연구"):
        result = run(query, [paper(1)], preferred_relation="references")
        assert result["steps"][0]["action"] == "references"
    for query, expected in [
        ("graph 후속연구", "citing"),
        ("graph 비교", "similar"),
        ("최근 연구", "citing"),
        ('"graph retrieval"', "similar"),
        ("graph 2023", "similar"),
    ]:
        assert (
            run(query, [paper(1)], preferred_relation="references")["steps"][0][
                "action"
            ]
            == expected
        )
    for extra in (
        {"preferred_relation": "invalid"},
        {"preferred_relation": "citing", "year_end": 2027},
    ):
        assert run("graph", [paper(1)], **extra)["steps"][0]["action"] == "similar"


def test_unmatched_ids_do_not_force_a_stop_before_third_seed():
    result = run("후속 연구", [paper(6), paper(7), paper(1)])
    assert [row["seed_rank"] for row in result["additions"]] == [3]
    assert len(result["steps"]) == 3


def test_unsupported_preference_and_incomplete_evidence_do_not_leak():
    result = run("graph", [paper(1)], preferred_relation="kci_references")
    assert result["steps"][0]["action"] == "similar"
    result = run('후속연구에서 "not in the abstract" 검증', [paper(1)])
    assert result["needs_external"] and result["stop_reason"] != "sufficient"
    assert all("excerpt" not in row for row in result["additions"])
