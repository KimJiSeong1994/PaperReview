"""Audit KCI paths against local SQL rows. No relevance labels or network calls.

Run from the server checkout with:
    python scripts/evaluate_kci_exploration.py --db data/kci.db --samples 1000 --dense-samples 256 --timing
"""

import argparse
from collections import Counter
from contextlib import closing
import json
import math
from pathlib import Path
import sqlite3
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.collector.paper.kci_exploration import explore_kci  # noqa: E402
from src.collector.paper.kci_searcher import _default_db_path, _topic_terms  # noqa: E402


def _cases(db, samples):
    """Evenly spaced start IDs from the complete graph, shared by all arms."""
    for direction, column in (("citing", "cited"), ("references", "citing")):
        ids = [row[0] for row in db.execute(f"SELECT DISTINCT {column} FROM graph.kci_cites ORDER BY {column}")]
        count = samples // 2
        if len(ids) < count:
            raise ValueError("Not enough distinct KCI anchors for the requested sample")
        for i in range(count):
            key = ids[((2 * i + 1) * len(ids)) // (2 * count)]
            title = db.execute("SELECT coalesce(nullif(title,''),title_en) FROM kci WHERE rowid=?", (key,)).fetchone()
            if title is None:
                raise ValueError("Citation anchor missing from article snapshot")
            # Only the starting paper supplies a topic. No target is fed to the controller.
            terms = _topic_terms((title[0] or "").casefold())
            yield {
                "kci_id": f"ART{key:09d}", "direction": direction, "limit": (1, 3, 5)[i % 3],
                "query": max(terms, key=len, default="")[:100] if i % 2 else "",
            }


def _edge(db, citing, cited):
    row = db.execute(
        "SELECT how FROM graph.kci_cites WHERE citing=? AND cited=?", (int(citing[3:]), int(cited[3:])),
    ).fetchone()
    return row[0] if row else None


def _check(db, case, result, doi_only):
    """Verify claims from article rows and (citing, cited) keys independently."""
    failures: Counter[str] = Counter()
    if result["status"] not in ("ok", "not_found") or not result["seed"]:
        return Counter({"unavailable": 1})
    anchor = case["kci_id"]
    papers = result["direct"] + result["indirect"]
    trace = result["trace"]
    if result["seed"]["kci_id"] != anchor or (result["status"] == "ok") != bool(papers):
        failures["status_or_anchor"] += 1
    if (len(papers) > case["limit"] or not 1 <= len(trace) <= 2
            or not 0 <= result["screened_direct"] <= 64
            or (result["direct_pool_truncated"] and result["screened_direct"] != 64)
            or not len(papers) <= result["candidates_examined"] <= 15
            or sum(turn["candidates"] for turn in trace) != result["candidates_examined"]):
        failures["limits"] += 1
    seen = {anchor}
    for bucket, depth in (("direct", 1), ("indirect", 2)):
        for paper in result[bucket]:
            key = paper["kci_id"]
            if key in seen:
                failures["duplicates"] += 1
            seen.add(key)
            if len(paper["path"]) != depth or paper["hop"] != depth:
                failures["hop"] += 1
            forward = case["direction"] == "citing"
            current = anchor
            visited = {anchor}
            if depth == 2:
                direct = _edge(db, key, anchor) if forward else _edge(db, anchor, key)
                if direct == "doi" or (direct == "title" and not doi_only):
                    failures["missed_direct"] += 1
            for edge in paper["path"]:
                citing, cited = edge["citing"], edge["cited"]
                start, end = (cited, citing) if forward else (citing, cited)
                if start != current or end in visited:
                    failures["direction_or_cycle"] += 1
                current = end
                visited.add(end)
                if (_edge(db, citing, cited) != edge["how"]
                        or edge["how"] not in (("doi",) if doi_only else ("doi", "title"))):
                    failures["edge"] += 1
            if current != key:
                failures["endpoint"] += 1
            row = db.execute(
                "SELECT title,title_en,abstract,abstract_en,doi,year FROM kci WHERE rowid=?", (int(key[3:]),),
            ).fetchone()
            field, excerpt = paper["evidence"]["field"], paper["evidence"]["excerpt"]
            if (not row or field not in ("title", "title_en", "abstract", "abstract_en")
                    or not 0 < len(excerpt) <= 320 or excerpt not in (row[field] or "")
                    or not paper["url"].endswith("=" + key) or str(row["doi"] or "") != paper["doi"]
                    or str(row["year"] or "") != paper["year"]
                    or paper["matched_terms"] != _topic_terms(case["query"].casefold())
                    or not all(term in excerpt.casefold() for term in paper["matched_terms"])):
                failures["evidence"] += 1
    return failures


def _latency(durations):
    return {
        name: {f"p{q}": round(sorted(values)[math.ceil(len(values) * q / 100) - 1] / 1e6, 4)
               for q in (50, 95)} for name, values in durations.items()
    }


def _dense_cases(db, samples):
    """Sample the citation index offline. Neither targets nor their titles supply the query."""
    count = samples // 2
    for direction, column in (("citing", "cited"), ("references", "citing")):
        ids = [r[0] for r in db.execute(
            f"SELECT {column} FROM graph.kci_cites WHERE how='doi' GROUP BY {column}"
            f" HAVING count(*) > 15 ORDER BY {column}"
        )]
        if len(ids) < count:
            raise ValueError("Not enough high-degree anchors")
        for i in range(count):
            key = ids[((2 * i + 1) * len(ids)) // (2 * count)]
            row = db.execute("SELECT title, title_en FROM kci WHERE rowid=?", (key,)).fetchone()
            if row is None:
                raise ValueError("Missing anchor")
            words = _topic_terms((row[0] or row[1] or "").casefold())
            if not words:
                raise ValueError("No seed term")
            yield {"kci_id": f"ART{key:09d}", "direction": direction, "limit": 6,
                   "query": max(words, key=len)[:100], "max_hops": 1}


def _direct_labels(db, case):
    """One lexical term, all direct DOI edges. No production ranking, shortlist or truncation."""
    seed = int(case["kci_id"][3:])
    forward = case["direction"] == "citing"
    src, dst = ("cited", "citing") if forward else ("citing", "cited")
    year = str(db.execute("SELECT year FROM kci WHERE rowid=?", (seed,)).fetchone()[0])
    term, = _topic_terms(case["query"])
    labels = set()
    for key, in db.execute(f"SELECT {dst} FROM graph.kci_cites WHERE {src}=? AND how='doi'", (seed,)):
        row = db.execute(
            "SELECT year,title,title_en,abstract,abstract_en FROM kci WHERE rowid=?", (key,)
        ).fetchone()
        if row is None:
            raise ValueError("Missing article")
        other = str(row[0])
        if len(year) == len(other) == 4 and year.isdecimal() and other.isdecimal():
            if (other < year if forward else other > year):
                continue
        if key != seed and any(term in (value or "").casefold() for value in row[1:]):
            labels.add(f"ART{key:09d}")
    return labels


def _dense_audit(db, db_path, samples, timing, issues):
    arms: dict[str, Counter] = {"legacy": Counter(), "prioritized": Counter()}
    times: dict[str, list[int]] = {name: [] for name in arms}
    totals = Counter(samples=samples, answerable=0, wins=0, losses=0, ties=0)
    for i, case in enumerate(_dense_cases(db, samples)):
        outputs = {}
        for name in (reversed(arms) if i % 2 else iter(arms)):
            tick = time.perf_counter_ns()
            result = explore_kci(**case, db_path=db_path, prioritize_direct=name == "prioritized")
            times[name].append(time.perf_counter_ns() - tick)
            issues.update(_check(db, case, result, True))
            if result["indirect"]:
                issues["unexpected_indirect"] += 1
            outputs[name] = {paper["kci_id"] for paper in result["direct"]}
            arms[name].update(verified_candidates=result["candidates_examined"],
                              screened_keys=result["screened_direct"],
                              pool_truncated=int(result["direct_pool_truncated"]))
        expected = _direct_labels(db, case)
        totals.update(answerable=int(bool(expected)), matching_links=len(expected))
        for name, found in outputs.items():
            if found - expected:
                issues["unexpected_direct"] += 1
            arms[name].update(missed_questions=int(bool(expected) and not found),
                              matched_links=len(found & expected),
                              missing_within_limit=min(len(expected), case["limit"]) - len(found & expected))
        difference = len(outputs["prioritized"]) - len(outputs["legacy"])
        totals["wins" if difference > 0 else "losses" if difference < 0 else "ties"] += 1
    return {**totals, **arms, "scope": "doi_direct_lexical_matches_only",
            **({"local_retrieval_ms": _latency(times)} if timing else {})}


def evaluate(db_path: Path, samples: int = 96, *, timing: bool = False, dense_samples: int = 0) -> dict:
    if not 4 <= samples <= 1000 or samples % 4:
        raise ValueError("Samples must be a multiple of four between 4 and 1000")
    if not 0 <= dense_samples <= 1000 or dense_samples % 2:
        raise ValueError("Dense sample count must be even and between 0 and 1000")
    arms: dict[str, Counter] = {}
    durations: dict[str, list[int]] = {}
    issues: Counter = Counter()
    with closing(sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        graph = Path(str(db_path) + ".cites.db")
        db.execute("PRAGMA query_only=ON")
        db.execute("ATTACH DATABASE ? AS graph", (graph.resolve().as_uri() + "?mode=ro",))
        db.execute("BEGIN")
        for number, case in enumerate(_cases(db, samples)):
            # Rotate whole blocks of six because the keyword and limit cycle repeats every six.
            block = number // 6
            for doi_only in ((True, False) if block % 4 < 2 else (False, True)):
                outputs = []
                order = ("adaptive", "fixed") if block % 2 else ("fixed", "adaptive")
                for policy in order:
                    tick = time.perf_counter_ns()
                    result = explore_kci(**case, policy=policy, doi_only=doi_only, db_path=db_path)
                    elapsed = time.perf_counter_ns() - tick
                    issues.update(_check(db, case, result, doi_only))
                    outputs.append((result["direct"], result["indirect"]))
                    arm = policy + ("_doi" if doi_only else "_doi_title")
                    if timing:
                        durations.setdefault(arm, []).append(elapsed)
                    counts = arms.setdefault(arm, Counter())
                    counts.update({
                        "cases": 1, "keyword": int(bool(case["query"])), "citing": int(case["direction"] == "citing"),
                        "found": int(result["status"] == "ok"), "second_hops": int(len(result["trace"]) == 2),
                        "examined": result["candidates_examined"], "year_conflicts": result["year_conflicts"],
                        "screened_keys": result["screened_direct"],
                        "pool_truncated": int(result["direct_pool_truncated"]),
                        "direct": len(result["direct"]), "indirect": len(result["indirect"]),
                    })
                if outputs[0] != outputs[1]:
                    issues["policy_output_mismatch"] += 1
        dense = _dense_audit(db, db_path, dense_samples, timing, issues) if dense_samples else None
    report = {
        "scope": "local_index_structure_only", "samples": samples, "arms": arms,
        "violations": dict(issues), "passed": not issues,
    }
    if dense:
        report["dense_direct"] = dense
    if timing:
        report["local_retrieval_ms"] = _latency(durations)
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=_default_db_path())
    parser.add_argument("--samples", type=int, default=96)
    parser.add_argument("--dense-samples", type=int, default=0, help="Additional paired dense article probes")
    parser.add_argument("--timing", action="store_true", help="Time local retrieval only, excluding SQL verification")
    args = parser.parse_args()
    try:
        report = evaluate(args.db, args.samples, timing=args.timing, dense_samples=args.dense_samples)
    except (sqlite3.Error, OSError, ValueError):
        report = {"passed": False, "error": "invalid_sample_or_index"}
    print(json.dumps(report, indent=2, sort_keys=True))
    return int(not report["passed"])


if __name__ == "__main__":
    sys.exit(main())
