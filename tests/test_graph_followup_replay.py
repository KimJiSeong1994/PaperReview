"""Aggregate-only audit of the default search, using synthetic local indexes."""

from contextlib import closing
import json
import pickle
import sqlite3
import sys

import networkx as nx
import pytest

from scripts import audit_graph_followup_replay as audit
from src.collector.paper import kci_citation_graph, kci_searcher


@pytest.fixture
def snapshots(tmp_path):
    graph = nx.MultiDiGraph()
    graph.add_node(
        "doi:10.1000/first",
        doi="10.1000/first",
        title="private-title",
        year="2019",
        notes="never print",
    )
    graph.add_node(
        "doi:10.1000/last", doi="10.1000/last", title="Later paper", year="2021"
    )
    graph.add_node("unknown", title="No stable identifier")
    graph.add_edge("doi:10.1000/last", "doi:10.1000/first", edge_type="CITES")
    graph.add_edge("doi:10.1000/last", "unknown", edge_type="SIMILAR_TO")
    path = tmp_path / "private-file.pkl"
    path.write_bytes(pickle.dumps(graph))

    db = tmp_path / "local.db"
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript(kci_searcher._SCHEMA)
        conn.executemany(
            "INSERT INTO kci(rowid,title,year) VALUES (?,?,?)",
            [(1, "private-title", 2019), (2, "중간", 2020), (3, "인용", 2021)],
        )
    with closing(sqlite3.connect(kci_citation_graph.graph_path(db))) as conn, conn:
        conn.executescript(kci_citation_graph._SCHEMA)
        conn.executemany(
            "INSERT INTO kci_cites VALUES (?,?,?)",
            [(2, 1, "doi"), (3, 1, "doi"), (3, 2, "title"), (1, 1, "doi")],
        )
    return path, db


def test_replay_checks_graph_and_local_doi_edges_without_leaking_snapshots(
    snapshots, monkeypatch, capsys
):
    graph, kci = snapshots
    monkeypatch.setenv("KCI_DB_PATH", "do-not-use")
    monkeypatch.setattr(
        sys, "argv", ["audit", "--graph", str(graph), "--kci", str(kci)]
    )
    audit.main()
    raw = capsys.readouterr().out
    assert all(
        token not in raw
        for token in (
            "private-title",
            "never print",
            "private-file",
            "10.1000",
            "ART000",
            str(graph),
        )
    )
    result = json.loads(raw)
    assert result["graph"]["identity"] == {"self": 2, "different": 0, "unresolved": 1}
    assert result["graph"]["citation_edges"] == 1
    assert result["kci"]["doi_pairs"] == 2
    for source, direction, count in [
        ("graph", "citing", 1),
        ("graph", "references", 1),
        ("kci", "references", 2),
        ("kci", "citing", 1),
    ]:
        rows = result[source][direction]
        assert rows["eligible"] == count
        for mode in ("spaced", "joined"):
            assert rows[mode]["verified_hits"] == count
            assert rows[mode]["wrong_direction"] == rows[mode]["invalid_edges"] == 0
        assert rows["mismatched_sets"] == 0


def test_no_private_path_or_exception_detail_on_malformed_graph(
    tmp_path, monkeypatch, capsys
):
    bad = tmp_path / "do-not-print.pkl"
    bad.write_bytes(pickle.dumps({"not": "graph"}))
    monkeypatch.setattr(sys, "argv", ["audit", "--graph", str(bad)])
    with pytest.raises(SystemExit):
        audit.main()
    captured = capsys.readouterr()
    assert "do-not-print" not in captured.err + captured.out
    assert json.loads(captured.out) == {"error": "invalid_snapshot"}


def test_missing_kci_sidecar_is_never_created(tmp_path):
    db = tmp_path / "missing.db"
    db.touch()
    with pytest.raises(sqlite3.Error):
        audit.audit_kci(db)
    assert not kci_citation_graph.graph_path(db).exists()


def test_wrong_and_unverified_candidates_are_not_credited(monkeypatch):
    monkeypatch.setattr(
        audit,
        "adaptive_graph",
        lambda *a, **kw: {
            "steps": [{"action": "similar"}],
            "additions": [
                {"via": "similar", "url": "https://doi.org/10.1000/other"},
                {"via": "citing", "url": "https://doi.org/10.1000/invalid"},
            ],
        },
    )
    result = audit.probe("citing", [({"title": "test"}, set())], nx.MultiDiGraph())
    for mode in ("spaced", "joined"):
        assert result[mode]["wrong_direction"] == 1
        assert result[mode]["verified_hits"] == 0
        assert result[mode]["invalid_edges"] == 1
