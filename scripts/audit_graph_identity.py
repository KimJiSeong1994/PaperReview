"""Print aggregate source joins for two local snapshots.

From the server root run python -B -m scripts.audit_graph_identity --graph
data/graph/paper_graph.pkl --chunks data/light_rag/chunk_kv.json.
No content, record IDs, filenames or exception payloads are emitted.
"""

import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import pickle
import pickletools

import networkx as nx

from src.light_rag.paper_identity import PaperSourceIndex


class _Record:
    """Inert substitute. Never import classes referenced in the input."""


class _GraphRecord(_Record):
    _node: dict[str, dict]


class _GraphReader(pickle.Unpickler):
    def find_class(self, module, name):
        if (module, name) == ("networkx.classes.multidigraph", "MultiDiGraph"):
            return _GraphRecord
        if (module, name) in {
            ("networkx.classes.reportviews", "DiMultiDegreeView"),
            ("networkx.classes.reportviews", "OutMultiEdgeView"),
            ("networkx.classes.reportviews", "NodeView"),
            ("networkx.classes.coreviews", "MultiAdjacencyView"),
        }:
            return _Record
        raise pickle.UnpicklingError("Unsupported graph class")


def _paper_nodes(raw: bytes) -> nx.MultiDiGraph:
    # Restrict data and object construction to the format used by the local
    # graph writer. In particular reject REDUCE, persistent IDs and EXT codes.
    allowed = {
        "PROTO",
        "FRAME",
        "MEMOIZE",
        "BINGET",
        "LONG_BINGET",
        "EMPTY_TUPLE",
        "STACK_GLOBAL",
        "NEWOBJ",
        "BUILD",
        "EMPTY_DICT",
        "EMPTY_LIST",
        "MARK",
        "SETITEM",
        "SETITEMS",
        "APPEND",
        "APPENDS",
        "SHORT_BINUNICODE",
        "BINUNICODE",
        "BINFLOAT",
        "BININT",
        "BININT1",
        "BININT2",
        "LONG1",
        "NEWTRUE",
        "NEWFALSE",
        "NONE",
        "STOP",
    }
    for op, _, _ in pickletools.genops(raw):
        if op.name not in allowed:
            raise pickle.UnpicklingError("Unsupported graph encoding")
    snapshot = _GraphReader(io.BytesIO(raw)).load()
    if type(snapshot) is not _GraphRecord or not isinstance(snapshot._node, dict):
        raise ValueError("Expected a paper graph")
    graph = nx.MultiDiGraph()
    for key, attrs in snapshot._node.items():
        if not isinstance(key, str) or not isinstance(attrs, dict):
            raise ValueError("Invalid paper node")
        graph.add_node(key)
        graph.nodes[key].update(attrs)
    return graph


def audit(graph_path: Path, chunks_path: Path) -> dict:
    graph_bytes = graph_path.read_bytes()
    chunk_bytes = chunks_path.read_bytes()
    graph = _paper_nodes(graph_bytes)
    chunks = json.loads(chunk_bytes)
    ids = {row["paper_id"] for row in chunks.values()}
    if any(not isinstance(key, str) or not key for key in ids):
        raise ValueError("Invalid paper key")
    index = PaperSourceIndex(graph, chunks)
    summary: Counter[str] = Counter()
    for key in ids:
        match = index.resolve(key)
        summary[match.basis or match.status] += 1
    return {
        "graph_sha256": hashlib.sha256(graph_bytes).hexdigest(),
        "chunks_sha256": hashlib.sha256(chunk_bytes).hexdigest(),
        "nodes": len(graph),
        "chunks": len(chunks),
        "distinct_paper_ids": len(ids),
        "direct_key_hits": len(ids.intersection(graph)),
        "resolution": {
            key: summary[key]
            for key in ("identifier", "chunk_text", "candidate", "ambiguous", "conflict", "unresolved")
        },
        "withheld": len(ids) - summary["identifier"] - summary["chunk_text"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit local graph and LightRAG snapshot joins.")
    parser.add_argument("--graph", required=True, type=Path)
    parser.add_argument("--chunks", required=True, type=Path)
    args = parser.parse_args()
    try:
        summary = audit(args.graph, args.chunks)
    except Exception:
        parser.error("Cannot audit the supplied snapshots. Check the files and graph format.")
    print(json.dumps(summary, sort_keys=True))


if __name__ == "__main__":
    main()
