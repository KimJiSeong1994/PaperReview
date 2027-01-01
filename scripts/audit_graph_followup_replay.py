"""Audit Korean citation-direction routing with local snapshots and public seed fields.

Both arguments are optional individually. --kci also requires its .cites.db sidecar.
Only aggregate counts leave the audit. This checks index consistency, not relevance.
"""

import argparse
from collections import defaultdict
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import threading
import time
from unittest.mock import patch

from app.SearchAgent.adaptive_graph import _link, adaptive_graph
from app.SearchAgent.graph_research import _anchor
from scripts.audit_graph_identity import _GraphReader, _paper_nodes
from src.collector.paper.kci_citation_graph import graph_path
from src.collector.paper.kci_exploration import _ARTICLE, _metadata

# Match the API body's publicSeeds in web-ui/src/api/graphFollowup.ts.
LIMITS = {
    "title": 500,
    "abstract": 4000,
    "year": 16,
    "doi": 256,
    "arxiv_id": 100,
    "kci_id": 32,
    "url": 2048,
    "source": 80,
}
TERMS = {"references": "선행", "citing": "후속"}


def _payload(record):
    return {key: str(record.get(key) or "")[:size] for key, size in LIMITS.items()}


def probe(direction, seeds, graph):
    """Keep the same seed in both arms. Verify each claimed link against a direct edge."""
    counts = {
        mode: dict(
            verified_hits=0,
            direction_hits=0,
            wrong_direction=0,
            other_only=0,
            invalid_edges=0,
            empty=0,
            steps=0,
            failures=0,
        )
        for mode in ("spaced", "joined")
    }
    expected = direction if graph is not None else "kci_" + direction
    eligible = mismatched = 0
    for paper, targets in seeds:
        eligible += 1
        sets = []
        for mode, sep in (("spaced", " "), ("joined", "")):
            data = adaptive_graph(
                f"이 논문의 {TERMS[direction]}{sep}연구",
                [_payload(paper)],
                load_graph=lambda: graph,
                stop=threading.Event(),
                deadline=time.monotonic() + 15,
            )
            rows = data["additions"]
            urls = {row["url"] for row in rows if row["via"] == expected}
            other = any(row["via"] != expected for row in rows)
            stat = counts[mode]
            stat["verified_hits"] += bool(urls & targets)
            stat["direction_hits"] += bool(urls)
            stat["invalid_edges"] += len(urls - targets)
            stat["wrong_direction"] += other
            stat["other_only"] += other and not urls
            stat["empty"] += not rows
            stat["steps"] += len(data["steps"])
            stat["failures"] += data.get("stop_reason") in {
                "deadline",
                "cancelled",
                "index_unavailable",
            }
            sets.append({(row["via"], row["url"]) for row in rows})
        mismatched += sets[0] != sets[1]
    return {"eligible": eligible, "mismatched_sets": mismatched, **counts}


def audit_graph(path):
    raw = path.read_bytes()
    # First validate every opcode and construct only inert records. Re-read the
    # exact same bytes with the same restricted reader to recover adjacency.
    graph = _paper_nodes(raw)
    snapshot = _GraphReader(io.BytesIO(raw)).load()
    targets: dict[str, defaultdict[str, set[str | None]]] = {
        d: defaultdict(set) for d in TERMS
    }
    edges = 0
    for left, neighbors in snapshot._succ.items():
        for right, labels in neighbors.items():
            if left not in graph or right not in graph:
                raise ValueError("Dangling node")
            for data in labels.values():
                graph.add_edge(
                    left,
                    right,
                    edge_type=data.get("edge_type"),
                    weight=data.get("weight"),
                )
                if data.get("edge_type") == "CITES":
                    edges += 1
                    targets["references"][left].add(_link(graph.nodes[right]))
                    targets["citing"][right].add(_link(graph.nodes[left]))
    identity = {"self": 0, "different": 0, "unresolved": 0}
    for key, paper in graph.nodes(data=True):
        actual = _anchor(graph, _payload(paper))
        identity[
            "unresolved" if actual is None else "self" if actual == key else "different"
        ] += 1
    result = {
        "sha256": hashlib.sha256(raw).hexdigest(),
        "nodes": len(graph),
        "identity": identity,
        "citation_edges": edges,
    }
    # A graph snapshot must not silently resolve a seed against an ambient KCI database.
    with patch(
        "app.SearchAgent.adaptive_graph.explore_kci", side_effect=ValueError
    ) as unexpected:
        for direction, items in targets.items():
            result[direction] = probe(
                direction,
                ((graph.nodes[k], urls - {None}) for k, urls in items.items()),
                graph,
            )
        unexpected.assert_not_called()
    return result


def _kci_seeds(conn, keys, direction):
    src, dst = ("citing", "cited") if direction == "references" else ("cited", "citing")
    for seed in keys:
        paper = conn.execute(
            "SELECT rowid,title,title_en,year,doi FROM kci WHERE rowid=?", (seed,)
        ).fetchone()
        urls = {
            _ARTICLE + f"ART{row[0]:09d}"
            for row in conn.execute(
                f"SELECT {dst} FROM refs.kci_cites WHERE {src}=? AND how='doi' AND {dst}!=?",
                (seed, seed),
            )
        }
        yield _metadata(paper), urls


def audit_kci(path):
    path = path.resolve()
    with closing(
        sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)
    ) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute(
            "ATTACH DATABASE ? AS refs", (graph_path(path).as_uri() + "?mode=ro",)
        )
        conn.execute("PRAGMA query_only=ON")
        pairs = conn.execute(
            """SELECT citing,cited FROM refs.kci_cites
               WHERE how='doi' AND citing!=cited AND citing BETWEEN 1 AND 999999999
               AND cited BETWEEN 1 AND 999999999
               AND EXISTS (SELECT 1 FROM kci WHERE rowid=citing)
               AND EXISTS (SELECT 1 FROM kci WHERE rowid=cited)
               ORDER BY citing,cited LIMIT 100"""
        ).fetchall()
        result = {"doi_pairs": len(pairs)}
        with patch.dict(os.environ, {"KCI_DB_PATH": str(path)}):
            for column, direction in enumerate(TERMS):
                keys = dict.fromkeys(pair[column] for pair in pairs)
                result[direction] = probe(
                    direction, _kci_seeds(conn, keys, direction), None
                )
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path)
    parser.add_argument("--kci", type=Path)
    args = parser.parse_args()
    if not (args.graph or args.kci):
        parser.error("Supply --graph and/or --kci")
    result = {}
    try:
        if args.graph:
            result["graph"] = audit_graph(args.graph)
        if args.kci:
            result["kci"] = audit_kci(args.kci)
    except Exception:
        print(json.dumps({"error": "invalid_snapshot"}))
        raise SystemExit(1) from None
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
