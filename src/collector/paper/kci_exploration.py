"""Bounded, read-only exploration of KCI citation paths and lexical evidence.

A path records the local Crossref match, not what a paper says about its
reference. Only the returned title or abstract excerpt supports a text match.
"""

import re
import sqlite3
import time
from contextlib import closing
from heapq import merge
from pathlib import Path
from threading import Event

from .kci_citation_graph import graph_path
from .kci_searcher import _clean_title, _default_db_path, _topic_terms

_MAX_CANDIDATES = 15
_DIRECT_POOL = 64
_EXCERPT = 320
_ARTICLE = "https://www.kci.go.kr/kciportal/ci/sereArticleSearch/ciSereArtiView.kci?sereArticleSearchBean.artiId="


def _id(number: int) -> str:
    if not isinstance(number, int) or not 1 <= number <= 999_999_999:
        raise sqlite3.DataError("Invalid identifier in KCI index")
    return f"ART{number:09d}"


def _paper(db: sqlite3.Connection, key: int) -> sqlite3.Row | None:
    return db.execute(
        "SELECT rowid, substr(title,1,1000) AS title, substr(title_en,1,1000) AS title_en,"
        " substr(abstract,1,16384) AS abstract, substr(abstract_en,1,16384) AS abstract_en,"
        " substr(year,1,16) AS year, substr(doi,1,512) AS doi FROM kci WHERE rowid=?",
        (key,),
    ).fetchone()


def _metadata(row: sqlite3.Row) -> dict:
    key = _id(row["rowid"])
    return {
        "kci_id": key, "title": _clean_title(row["title"]) or _clean_title(row["title_en"]),
        "year": str(row["year"] or ""), "doi": str(row["doi"] or ""),
        "source": "KCI", "url": _ARTICLE + key,
    }


def _evidence(row: sqlite3.Row, terms: list[str]) -> dict | None:
    """Return an original, bounded span containing all normalized topic terms."""
    required = set(terms)
    for field in ("title", "title_en", "abstract", "abstract_en"):
        text = row[field] or ""
        if field.startswith("title"):
            text = _clean_title(text)
        if not text:
            continue
        if not terms:
            return {"field": field, "excerpt": text[:_EXCERPT]}
        # Independent lookaheads preserve nested/overlapping terms (GraphRAG,
        # RAG). Merge occurrences in source order to locate a single passage.
        folded = text.casefold()
        if not all(term in folded for term in terms):
            continue
        streams = [
            re.finditer(f"(?=({re.escape(term)}))", text, re.IGNORECASE)
            for term in terms
        ]
        positions = {}
        for hit in merge(*streams, key=lambda m: m.start()):
            positions[hit[1].casefold()] = hit.span(1)
            if not required.issubset(positions):
                continue
            left = min(positions[t][0] for t in terms)
            right = max(positions[t][1] for t in terms)
            if right - left <= _EXCERPT:
                start = max(0, left - 60, right - _EXCERPT)
                return {"field": field, "excerpt": text[start:start + _EXCERPT]}
    return None


def _neighbors(db, parent, direction, doi_only, seen, *, terms, result):
    # Both directions have an index. Never materialize a complete high-degree
    # neighborhood, including when several parents lead to the same paper.
    src, dst = ("cited", "citing") if direction == "citing" else ("citing", "cited")
    remaining = _MAX_CANDIDATES - (len(seen) - 1)
    how = "how='doi'" if doi_only else "how IN ('doi','title')"
    # With keywords only the first hop may inspect a larger *index* shortlist.
    # One extra edge detects truncation. We never fetch evidence for that edge.
    screen = bool(terms) and len(seen) == 1
    edges = db.execute(
        f"SELECT {dst}, how FROM citations.kci_cites WHERE {src}=? AND {how}"
        f" AND {dst} NOT IN ({','.join('?' for _ in seen)}) ORDER BY {dst} LIMIT ?",
        (parent, *sorted(seen), _DIRECT_POOL + 1 if screen else remaining),
    ).fetchall()
    if not screen or len(edges) <= remaining:
        return edges
    result["direct_pool_truncated"] = len(edges) > _DIRECT_POOL
    pool = edges[:_DIRECT_POOL]
    result["screened_direct"] = len(pool)
    # Constrain the KCI FTS table by rowid. A global prefix MATCH can expand
    # to millions of postings even with LIMIT. No text leaves SQLite here.
    # This is a ranking hint only. _evidence still checks an exact local span.
    clauses, params = [], []
    fold = any(term.upper() != term for term in terms)
    for field, bound in (("title", 1000), ("title_en", 1000), ("abstract", 16384), ("abstract_en", 16384)):
        text = f"substr({field},1,{bound})"
        if fold:
            text = f"lower({text})"
        all_terms = " AND ".join(f"instr({text},?)" for _ in terms)
        clauses.append(f"({all_terms})")
        params.extend(terms)
    ids = [row[0] for row in pool]
    matching = {row[0] for row in db.execute(
        f"SELECT rowid FROM kci WHERE rowid IN ({','.join('?' for _ in ids)})"
        f" AND ({' OR '.join(clauses)})", (*ids, *params),
    )}
    return sorted(pool, key=lambda row: row[0] not in matching)[:remaining]


def _wrong_order(parent_year: str, year: str, direction: str) -> bool:
    if not all(re.fullmatch(r"[1-9][0-9]{3}", value) for value in (parent_year, year)):
        return False
    return year < parent_year if direction == "citing" else year > parent_year


def explore_kci(
    *, kci_id: str, query: str = "", direction: str = "citing",
    max_hops: int = 2, limit: int = 5, doi_only: bool = True, policy: str = "adaptive",
    db_path: Path | None = None, deadline: float | None = None, stop_event: Event | None = None,
    prioritize_direct: bool = True,
) -> dict:
    """Look up direct citations first, then indirect leads if evidence is sparse.

    Paths are in traversal order. Each edge always records citing -> cited.
    The optional deadline uses time.monotonic(). No network fallback or writes.
    """
    if (
        not isinstance(kci_id, str) or not re.fullmatch(r"ART[0-9]{9}", kci_id) or not int(kci_id[3:])
        or not isinstance(query, str) or len(query) > 200
        or direction not in ("citing", "references") or policy not in ("adaptive", "fixed")
        or type(max_hops) is not int or max_hops not in (1, 2)
        or type(limit) is not int or not 1 <= limit <= 6 or type(doi_only) is not bool
        or type(prioritize_direct) is not bool
    ):
        raise ValueError("Invalid KCI exploration parameters")
    terms = _topic_terms(query.casefold())
    if query.strip() and not terms:
        raise ValueError("Use a topic keyword with at least two characters")

    cutoff = time.monotonic() + 5.0
    if deadline is not None:
        cutoff = min(cutoff, deadline)
    result: dict = {
        "seed": None, "direction": direction, "doi_only": doi_only, "policy": policy,
        "direct": [], "indirect": [], "candidates_examined": 0, "year_conflicts": 0, "trace": [],
        "screened_direct": 0, "direct_pool_truncated": False,
    }

    def interrupted():
        return (stop_event is not None and stop_event.is_set()) or time.monotonic() >= cutoff

    def check():
        if interrupted():
            raise sqlite3.OperationalError("KCI search interrupted")

    seed = int(kci_id[3:])
    seen = {seed}
    db_path = db_path or _default_db_path()
    try:
        check()
        with closing(sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0)) as db:
            db.row_factory = sqlite3.Row
            db.set_progress_handler(interrupted, 200)
            db.execute("PRAGMA query_only=ON")
            db.execute("ATTACH DATABASE ? AS citations", (graph_path(db_path).resolve().as_uri() + "?mode=ro",))
            db.execute("BEGIN")
            row = _paper(db, seed)
            check()
            if row is None:
                return dict(result, status="not_found", stop_reason="seed_not_found")
            result["seed"] = _metadata(row)
            frontier: list[tuple[int, str, list[dict]]] = [(seed, result["seed"]["year"], [])]
            for hop in range(1, max_hops + 1):
                bucket = result["direct"] if hop == 1 else result["indirect"]
                prior = len(seen)
                next_frontier = []
                for parent, parent_year, path in frontier:
                    check()
                    for neighbor, how in _neighbors(
                        db, parent, direction, doi_only, seen, terms=terms if prioritize_direct else [], result=result,
                    ):
                        check()
                        seen.add(neighbor)
                        result["candidates_examined"] += 1
                        paper = _paper(db, neighbor)
                        if paper is None:
                            raise sqlite3.DataError("Missing citation target in KCI index")
                        metadata = _metadata(paper)
                        if _wrong_order(parent_year, metadata["year"], direction):
                            result["year_conflicts"] += 1
                            continue
                        citing, cited = (neighbor, parent) if direction == "citing" else (parent, neighbor)
                        route = [*path, {"citing": _id(citing), "cited": _id(cited), "how": how}]
                        # A non-matching intermediate can still lead to a match.
                        next_frontier.append((neighbor, metadata["year"], route))
                        evidence = _evidence(paper, terms)
                        if evidence:
                            bucket.append(dict(metadata, hop=hop, path=route, evidence=evidence, matched_terms=terms))
                    if result["candidates_examined"] == _MAX_CANDIDATES:
                        break
                check()
                result["trace"].append({
                    "hop": hop, "action": f"expand_{direction}", "candidates": len(seen) - prior,
                    "matches": len(bucket),
                })
                if policy == "adaptive" and len(result["direct"]) + len(result["indirect"]) >= limit:
                    reason = "sufficient"
                    break
                if result["candidates_examined"] == _MAX_CANDIDATES:
                    reason = "candidate_limit"
                    break
                if not next_frontier:
                    reason = "exhausted"
                    break
                frontier = next_frontier
            else:
                reason = "hop_limit"
        check()
    except (sqlite3.Error, OSError):
        result.update(direct=[], indirect=[])
        if stop_event is not None and stop_event.is_set():
            return dict(result, status="cancelled", stop_reason="cancelled")
        if time.monotonic() >= cutoff:
            return dict(result, status="timeout", stop_reason="deadline")
        return dict(result, status="unavailable", stop_reason="index_unavailable")

    result["direct"] = result["direct"][:limit]
    result["indirect"] = result["indirect"][:limit - len(result["direct"])]
    status = "ok" if result["direct"] or result["indirect"] else "not_found"
    return dict(result, status=status, stop_reason=reason)
