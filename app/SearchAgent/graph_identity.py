"""Unique identity keys for immutable snapshots loaded by the graph router."""

import re
import threading
import time
from weakref import WeakKeyDictionary

from src.light_rag.paper_identity import source_facts
from src.utils.paper_utils import normalize_doi

_DOI = re.compile(r"10\.[0-9]{4,9}/[^\s\\]+")
# A file reload creates a different graph object. Do not mutate the shared
# graph or keep a superseded graph alive through the index.
_Index = dict[tuple[str, ...], str | None]
_indexes: WeakKeyDictionary[object, tuple[int, _Index]] = WeakKeyDictionary()
_lock = threading.Lock()


def identifiers(facts):
    if _DOI.fullmatch(facts["doi"]):
        yield ("doi", facts["doi"])
    if facts["arxiv_id"]:
        yield ("arxiv", facts["arxiv_id"])


def conflicted(facts, node_id=None):
    if facts["arxiv_conflict"] or not facts["title"]:
        return True
    # source_facts preserves an arXiv edition from its URL. Compare a
    # separately supplied numeric revision with it, not just with another field.
    edition = re.search(r"v([0-9]+)$", facts["arxiv_id"])
    declared = re.fullmatch(r"v?([0-9]+)", facts["version"], re.I)
    if edition and declared and edition[1] != declared[1]:
        return True
    if isinstance(node_id, str) and node_id.startswith("doi:"):
        return normalize_doi(node_id) != facts["doi"]
    return False


def content_key(paper, facts):
    # This key only vetoes ambiguous content matches. It cannot establish an edition.
    abstract = paper.get("abstract")
    if facts["title"] and isinstance(abstract, str) and len(abstract.strip()) >= 128:
        return ("text", facts["title"], abstract)
    return None


def identity_index(graph, stop=None, deadline=float("inf")):
    """Build once per graph. None means interrupted, never a partial index."""

    def cancelled():
        return (stop is not None and stop.is_set()) or time.monotonic() >= deadline

    while not cancelled():
        if _lock.acquire(timeout=max(0, min(0.02, deadline - time.monotonic()))):
            break
    else:
        return None
    try:
        if cancelled():
            return None
        size = len(graph)
        cached = _indexes.get(graph)
        if cached is not None and cached[0] == size:
            return cached[1]
        index: _Index = {}
        for node_id, paper in graph.nodes(data=True):
            if cancelled():
                return None
            if not isinstance(paper.get("title", ""), str):
                continue
            facts = source_facts(paper)
            for token in (*identifiers(facts), content_key(paper, facts)):
                if token is not None:
                    # Never choose the first of multiple nodes or store an
                    # arbitrary list of duplicate records.
                    index[token] = None if token in index else node_id
        if cancelled():
            return None
        _indexes[graph] = size, index
        return index
    finally:
        _lock.release()
