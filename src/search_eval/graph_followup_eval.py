"""Offline paired regression for *additional* graph leads, not the primary ranking."""

from __future__ import annotations

from collections import Counter, defaultdict
import hashlib
import json
import random
import re
import threading
import time
import unicodedata

import networkx as nx

from app.SearchAgent.adaptive_graph import adaptive_graph

# Each family is an isolated miniature paper graph. The oracle describes the
# edge orientation independently of the planner and any strings it generates.
RELATION = {"prior": "references", "new": "citing", "old": "citing", "peer": "similar"}
DIRECTIONS = {
    "references": {"references"},
    "citing": {"citing"},
    "both": {"references", "citing"},
    "recent": {"citing"},
}
FIXTURES = {
    "standard",
    "legacy",
    "empty",
    "missing",
    "no_prior",
    "no_followup",
    "uncertain",
    "duplicate",
    "year",
}


def _normalized(text):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", text).casefold())


def audit_overlap(previous, current):
    """Count reuse without exposing prompts or treating unseen labels as negatives."""

    def rows(dataset):
        items = dataset.get("queries", dataset.get("cases"))
        if not items:
            raise ValueError("Missing labelled queries")
        for item in items:
            text = _normalized(item.get("query_text") or item["query"])
            family = _normalized(item.get("group_id") or item["group"])
            if (
                not text
                or not family
                or item["split"] not in {"train", "dev", "selection", "test"}
            ):
                raise ValueError("Incomplete split metadata")
            yield item["split"], text, family

    prior = list(rows(previous))
    test = [(q, group) for split, q, group in rows(current) if split == "test"]
    if not test:
        raise ValueError("Missing test split")
    reused = sum(any(q == old for _, old, _ in prior) for q, _ in test)
    exposed = sum(
        any(
            split != "test" and (q == old or group == family)
            for split, old, family in prior
        )
        for q, group in test
    )
    return {
        "test_cases": len(test),
        "reused_text": reused,
        "prior_development_matches": exposed,
        "needs_review": bool(exposed or reused),
    }


def validate_cases(dataset):
    """Reject leakage by case, normalized text, or graph family across splits."""
    if dataset.get("schema") != "synthetic-graph-v1" or not dataset.get("cases"):
        raise ValueError("Expected labelled synthetic graph cases")
    ids: set[str] = set()
    families: dict[str, str] = {}
    texts: dict[str, tuple[str, str]] = {}
    for case in dataset["cases"]:
        split, group = case["split"], case["group"]
        text = _normalized(case["query"])
        if (
            not text
            or texts.setdefault(text, (split, group)) != (split, group)
            or case["id"] in ids
        ):
            raise ValueError("Repeated id or normalized query")
        ids.add(case["id"])
        if (
            not re.fullmatch(r"[A-Za-z]+", group)
            or families.setdefault(group.casefold(), split) != split
        ):
            raise ValueError("Invalid or cross-split graph family")
        if (
            split not in {"dev", "test"}
            or case["lang"] not in {"ko", "en"}
            or case.get("fixture", "standard") not in FIXTURES
            or case["intent"]
            not in {*DIRECTIONS, "related", "comparison", "exact", "weak"}
            or not isinstance(case["want"], list)
            or not set(case["want"]) <= RELATION.keys()
        ):
            raise ValueError("Invalid graph label")
    return dataset["cases"]


def fixture(case):
    name = case["group"]
    variant = case.get("fixture", "standard")
    docs = {}
    graph = nx.MultiDiGraph()
    for role, year in {
        "seed": 2020,
        "prior": 2017,
        "old": 2021,
        "new": 2025,
        "peer": 2023,
    }.items():
        docs[role] = {
            "title": f"{name} {role}",
            "doi": f"10.5555/{name.lower()}-{role}",
            "year": "2024" if role == "seed" and variant == "year" else str(year),
            "abstract": f"{name} retrieval accuracy may vary."
            if variant == "uncertain"
            else f"{name} {role} evaluated retrieval accuracy in a controlled experiment.",
        }
        graph.add_node("doi:" + docs[role]["doi"], **docs[role])
    if variant not in {"empty", "missing", "uncertain"}:
        for role, relation in RELATION.items():
            if (
                (variant == "no_prior" and role == "prior")
                or (variant == "no_followup" and relation == "citing")
                or (variant == "duplicate" and role != "peer")
                or (role == "old" and not (case.get("newest") or variant == "year"))
            ):
                continue
            a, b = ("doi:" + docs[key]["doi"] for key in ("seed", role))
            if relation == "citing":
                a, b = b, a
            graph.add_edge(
                a,
                b,
                edge_type="SIMILAR_TO" if role == "peer" else "CITES",
                weight=2 if role == "old" else 1,
            )
    if variant == "legacy":
        nx.relabel_nodes(
            graph, {"doi:" + docs["seed"]["doi"]: "legacy-key"}, copy=False
        )
    seeds = [] if variant == "empty" else ["seed"]
    if variant == "duplicate":
        seeds.append("peer")
    return docs, seeds, graph


def fingerprint(dataset):
    """Bind actual inputs, not just the query ids, to a stored replay."""
    rows = []
    for case in validate_cases(dataset):
        docs, seeds, graph = fixture(case)
        rows.append([case, docs, seeds, sorted(graph), list(graph.edges(data=True))])
    return hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()


def run_case(case, preference=None):
    docs, seeds, graph = fixture(case)
    # No stored KCI ids, model, external source, user logs or deployment hooks.
    return adaptive_graph(
        case["query"],
        [docs[k] for k in seeds],
        load_graph=lambda: None if case.get("fixture") == "missing" else graph,
        stop=threading.Event(),
        deadline=time.monotonic() + 15,
        year_start=2024 if case.get("fixture") == "year" else None,
        **({"preferred_relation": preference} if preference else {}),
    )


def capture(dataset, revision, preference=None):
    return {
        "revision": revision,
        "preference": preference,
        "fixture_sha256": fingerprint(dataset),
        "outputs": {
            case["id"]: run_case(case, preference) for case in dataset["cases"]
        },
    }


def score_case(case, output):
    """Count per-question outcomes. Neither an edge nor a click certifies a claim."""
    docs, seeds, graph = fixture(case)
    ids = {"https://doi.org/" + p["doi"]: role for role, p in docs.items()}
    allowed = DIRECTIONS.get(case["intent"])
    wanted = set(case["want"])
    steps = output["steps"]
    additions = output["additions"]
    roles, cited = [], set()
    faults = set()
    if len(steps) > 3 or len(additions) > 6 or len(output["evidence"]) > 3:
        faults.add("budget_violations")
    if not wanted and (additions or output["stop_reason"] == "sufficient"):
        faults.add("null_violations")
    if output["stop_reason"] in {"index_unavailable", "cancelled", "deadline"}:
        faults.add("failures")
    if case.get("newest") and additions and ids.get(additions[0]["url"]) != "new":
        faults.add("stale_first")
    for item in additions:
        role = ids.get(item["url"])
        if role in seeds or role in roles:
            faults.add("duplicates")
        if allowed and item["via"] not in allowed:
            faults.add("wrong_direction")
        if role not in RELATION:
            faults.add("invalid_source")
            continue
        record = docs[role]
        relation = RELATION[role]
        src = (
            "legacy-key"
            if case.get("fixture") == "legacy"
            else "doi:" + docs["seed"]["doi"]
        )
        dst = "doi:" + record["doi"]
        if relation == "citing":
            src, dst = dst, src
        if (
            item["via"] != relation
            or item.get("seed_rank") != 1
            or record["title"] != item.get("title")
            or record["year"] != item.get("year")
            or not graph.has_edge(src, dst)
            or not any(s["action"] == relation and s["status"] == "ok" for s in steps)
            or (case.get("fixture") == "year" and record["year"] < "2024")
        ):
            faults.add("invalid_source")
        roles.append(role)
        if "excerpt" in item:
            excerpt = item["excerpt"]
            if (
                not isinstance(excerpt, str)
                or not excerpt.strip()
                or excerpt not in record["abstract"]
            ):
                faults.add("invalid_source")
            else:
                cited.add(role)
    for item in output["evidence"]:
        rank, text = item["rank"], item["excerpt"]
        if (
            not 1 <= rank <= len(seeds)
            or not text.strip()
            or text not in docs[seeds[rank - 1]]["abstract"]
        ):
            faults.add("invalid_source")
    if case.get("fixture") == "uncertain" and not any(
        e.get("signal") == "uncertain" for e in output["evidence"]
    ):
        faults.add("lost_caution")
    hit = bool(wanted.intersection(roles))
    return {
        "intent_eligible": int(bool(seeds)),
        "intent_matches": int(bool(seeds) and output["reason"] == case["intent"]),
        "raw_hits": int(hit),
        "clean_hits": int(hit and wanted.issubset(roles) and not faults),
        "hits_with_source_text": int(hit and wanted.issubset(cited) and not faults),
        "steps": len(steps),
        "failures": int("failures" in faults),
        "wrong_direction": int("wrong_direction" in faults),
        "stale_first": int("stale_first" in faults),
        "duplicates": int("duplicates" in faults),
        "null_violations": int("null_violations" in faults),
        "lost_caution": int("lost_caution" in faults),
        "invalid_source": int("invalid_source" in faults),
        "budget_violations": int("budget_violations" in faults),
    }


def _paired(families):
    """Resample entire paper families, preserving both policies and paraphrases."""
    groups = list(families.values())
    changes = [value for group in groups for value in group]
    rng = random.Random(1729)
    estimates = []
    for _ in range(2000):
        sample = [v for group in rng.choices(groups, k=len(groups)) for v in group]
        estimates.append(sum(sample) / len(sample))
    estimates.sort()
    return {
        "wins": changes.count(1),
        "losses": changes.count(-1),
        "ties": changes.count(0),
        "clean_hit_rate_delta": round(sum(changes) / len(changes), 4),
        "interval95": [round(estimates[i], 4) for i in (50, 1949)],
    }


def _summarize(cases, baseline, candidate):
    totals: dict[str, Counter[str]] = {"baseline": Counter(), "candidate": Counter()}
    changes = defaultdict(list)
    slices: defaultdict[str, Counter[str]] = defaultdict(Counter)
    changed: dict[str, list[str]] = {"improved": [], "regressed": []}
    for case in cases:
        key = case["id"]
        a, b = score_case(case, baseline[key]), score_case(case, candidate[key])
        totals["baseline"].update(a)
        totals["candidate"].update(b)
        for name in (case["lang"], case["intent"]):
            slices[name].update(
                cases=1, baseline=a["clean_hits"], candidate=b["clean_hits"]
            )
        delta = b["clean_hits"] - a["clean_hits"]
        changes[case["group"].casefold()].append(delta)
        if delta:
            changed["improved" if delta > 0 else "regressed"].append(key)
    return {
        "cases": len(cases),
        "families": len(changes),
        "labelled_positive": sum(bool(case["want"]) for case in cases),
        "slices": dict(slices),
        "changed_outputs": sum(baseline[c["id"]] != candidate[c["id"]] for c in cases),
        **totals,
        "paired": _paired(changes),
        "case_changes": changed,
    }


def report(dataset, baseline, candidate):
    digest = fingerprint(dataset)
    cases = dataset["cases"]
    for record in (baseline, candidate):
        if record["fixture_sha256"] != digest or set(record["outputs"]) != {
            c["id"] for c in cases
        }:
            raise ValueError("Cannot pair changed fixtures or missing cases")
    summaries = {}
    for split in ("dev", "test"):
        selected = [c for c in cases if c["split"] == split]
        if not selected:
            raise ValueError("Missing evaluation split")
        summaries[split] = _summarize(
            selected, baseline["outputs"], candidate["outputs"]
        )
    test = summaries["test"]
    # This public regression fixture can never authorize a production policy.
    blockers = ["synthetic_only", "independent_review_required"]
    if any(group["candidate"] < group["baseline"] for group in test["slices"].values()):
        blockers.append("slice_regressed")
    if not test["changed_outputs"]:
        blockers.append("no_policy_difference")
    if test["families"] < 30:
        blockers.append("small_sample")
    if test["paired"]["interval95"][0] <= 0:
        blockers.append("gain_uncertain")
    for field in (
        "wrong_direction",
        "null_violations",
        "duplicates",
        "invalid_source",
        "budget_violations",
        "lost_caution",
        "stale_first",
    ):
        if test["candidate"][field]:
            blockers.append(field)
    if test["candidate"]["failures"] > test["baseline"]["failures"]:
        blockers.append("more_failures")
    if test["candidate"]["steps"] > test["baseline"]["steps"]:
        blockers.append("more_actions")
    return {
        "baseline_revision": baseline["revision"],
        "candidate_revision": candidate["revision"],
        "baseline_preference": baseline.get("preference"),
        "candidate_preference": candidate.get("preference"),
        "fixture_sha256": digest,
        "decision": "hold",
        "blockers": blockers,
        **summaries,
    }
