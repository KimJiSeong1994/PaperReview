"""Offline policy replay. Run python -B -m scripts.evaluate_graph_policy.

Use --example to inspect the JSON format, then --fixture FILE --labels FILE.
A follows fixed text searches, B follows incoming citations twice, C and D
use observed titles to choose scripted actions (C is text-only). All use the
same GraphResearchAgent loop, insertion order, budgets and verbatim selector.
The phrase in double quotes in each question drives the mock selector. This
does not measure model quality, real traffic, semantic relevance, latency or cost.
"""

import argparse
import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json
from pathlib import Path
import re
import threading
import time
from types import SimpleNamespace
from unittest.mock import patch

import networkx as nx

from app.SearchAgent import graph_research as gr
from src.utils.paper_utils import generate_result_key, normalize_title


def example():
    documents = {
        name: {"doi": f"10.5555/{name}", "title": name, "abstract": abstract}
        for name, abstract in {
            "seed": "The initial paper describes a pilot dataset.",
            "bridge": "An extension evaluates an expanded sample.",
            "update": "The follow-up reports improved transfer.",
            "prior": "The original protocol used a blinded comparison.",
            "extra": "A text search identifies a new validation cohort.",
            "negative": "The authors did not establish statistical significance.",
        }.items()
    }
    edges = [["bridge", "seed", "CITES"], ["update", "bridge", "CITES"], ["seed", "prior", "CITES"]]
    cases, labels = [], []

    def case(name, phrase, initial, expected, rules=None, more=None):
        query = f'Find research on "{phrase}"'
        cases.append(
            {
                "id": name,
                "query": query,
                "text": {query: initial, "research review": [], **(more or {})},
                "fixed": ["research review"],
                "rules": rules or {},
            }
        )
        labels.append({"id": name, "expected": expected})

    case("immediate", "pilot dataset", ["seed"], ["seed"])
    case(
        "two_hops",
        "improved transfer",
        ["seed"],
        ["update"],
        {"seed": {"graph": "citing"}, "bridge": {"graph": "citing"}},
    )
    case("reverse", "blinded comparison", ["seed"], ["prior"], {"seed": {"graph": "references"}})
    case(
        "rewrite",
        "validation cohort",
        ["seed"],
        ["extra"],
        {"seed": {"search": "research validation"}},
        {"research validation": ["extra"]},
    )
    case("misleading", "statistical significance", ["negative"], [])
    case("absent", "unknown conclusion", [], [])
    case("failure", "unavailable study", None, [])
    case(
        "repeat",
        "missing detail",
        ["seed"],
        [],
        {"seed": {"search": "Find research on missing detail"}},
        {"Find research on missing detail": ["seed"]},
    )
    # A weak scripted planner can miss evidence recovered by a fixed policy.
    case("early_stop", "expanded sample", ["seed"], ["bridge"])
    return {"documents": documents, "edges": edges, "cases": cases}, labels


def _prepare(fixture):
    docs, cases = fixture["documents"], fixture["cases"]
    if (
        set(fixture) != {"documents", "edges", "cases"}
        or not cases
        or not docs
        or not isinstance(cases, list)
        or not isinstance(docs, dict)
    ):
        raise ValueError("Incomplete public fixture")
    graph = nx.MultiDiGraph()
    keys = {}
    for name, doc in docs.items():
        if (
            set(doc) != {"doi", "title", "abstract"}
            or not all(isinstance(v, str) for v in doc.values())
            or not doc["doi"].strip()
            or not doc["title"].strip()
        ):
            raise ValueError("Only frozen public title, DOI and abstract allowed")
        keys[name] = generate_result_key(doc)
        if keys[name] in graph:
            raise ValueError("Duplicate document")
        graph.add_node(keys[name], **doc)
    for source, target, relation in fixture["edges"]:
        if relation not in {"CITES", "SIMILAR_TO"} or source not in keys or target not in keys:
            raise ValueError("Unknown edge")
        graph.add_edge(keys[source], keys[target], edge_type=relation)
    seen, questions = set(), set()
    for case in cases:
        if set(case) != {"id", "query", "text", "fixed", "rules"}:
            raise ValueError("Unexpected policy fields")
        q = case["query"]
        normalized = normalize_title(q)
        if (
            not isinstance(case["id"], str)
            or not case["id"].strip()
            or case["id"] in seen
            or not isinstance(case["fixed"], list)
            or not normalized
            or normalized in questions
            or len(re.findall(r'"([^"]+)"', q)) != 1
        ):
            raise ValueError("Duplicate ID, repeated question or missing quoted search term")
        seen.add(case["id"])
        questions.add(normalized)
        searches = [q, *case["fixed"]]
        for rule in case["rules"].values():
            if set(rule) - {"graph", "search"} or rule.get("graph", "citing") not in {
                "citing",
                "references",
                "similar",
            }:
                raise ValueError("Unexpected action")
            if "search" in rule:
                searches.append(rule["search"])
        if any(text not in case["text"] for text in searches):
            raise ValueError("Missing text capture")
        for ids in case["text"].values():
            if ids is not None and (not isinstance(ids, list) or not set(ids) <= docs.keys()):
                raise ValueError("Missing captured document")
    return nx.freeze(graph), keys


class _Owner:
    """A finite local execution slot for ReAct's normal operation lifecycle."""

    def _begin_operation_generation(self, _operation):
        pool = ThreadPoolExecutor(max_workers=1)
        return SimpleNamespace(submit=pool.submit, close=pool.shutdown)


async def _run(case, docs, graph, arm):
    """The policy never receives judgments. Null captures simulate an outage."""
    failed = False
    term = re.findall(r'"([^"]+)"', case["query"])[0].casefold()
    client = SimpleNamespace(with_options=lambda **kw: None)

    async def text_search(query, *args):
        nonlocal failed
        ids = case["text"][query]
        failed |= ids is None
        return [docs[name] for name in ids or []], [{"tool": "frozen_text"}]

    async def fixed_policy(question, options, history, deadline):
        if arm == "B" and options:
            return {"action": "citing", "index": 0}
        if arm == "A" and len(history) <= len(case["fixed"]):
            return {"action": "search", "query": case["fixed"][len(history) - 1]}
        return {"action": "stop"}

    def model(_client, *, messages, **kwargs):
        payload = json.loads(messages[-1]["content"])
        plan: dict = {"action": "stop"}
        if "abstracts" in payload:
            plan = {
                "selections": [
                    {"index": i, "quote": passage}
                    for i, passage in enumerate(payload["abstracts"])
                    if term in passage.casefold()
                ][:3]
            }
        elif not any(term in obs["abstract"].casefold() for obs in payload["observations"]):
            for obs in payload["observations"]:
                rule = case["rules"].get(obs["title"], {})
                if arm == "D" and "graph" in rule:
                    plan = {"action": rule["graph"], "index": obs["index"]}
                    break
                if "search" in rule:
                    plan = {"action": "search", "query": rule["search"]}
                    break
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(plan)))])

    agent = gr.GraphResearchAgent(
        _Owner(), client if arm in "CD" else None, lambda: graph if arm in "BD" else None,
        recover_on_stop=arm == "D",
    )
    stop = threading.Event()
    deadline = time.monotonic() + 30
    with ExitStack() as patches:
        patches.enter_context(patch.object(gr, "create_chat_completion", model))
        patches.enter_context(patch.object(agent, "_turn1_search", text_search))
        patches.enter_context(patch.object(agent, "_turn_n_search", text_search))
        if arm in "AB":
            patches.enter_context(patch.object(agent, "_choose", fixed_policy))
        result = await agent.search(
            case["query"], max_results=gr.MAX_SEEDS, deadline=deadline, stop_event=stop
        )
        evidence = gr.evidence_for(result["papers"], query=case["query"])
        answer = (
            gr.select_passages(client, "scripted", case["query"], evidence, deadline, stop)
            if evidence
            else []
        )
    meta = result["metadata"]
    trace = meta["trace"]
    failed |= meta["stop_reason"] in {"invalid_action", "planner_unavailable", "cancelled", "deadline"}
    failed |= any(step["status"] in {"index_unavailable", "deadline"} for step in trace)
    return {
        "answer": answer,
        "evidence": evidence,
        "failed": failed,
        "stop": meta["stop_reason"],
        "candidates": len(result["papers"]),
        "retrieval_calls": sum(step["calls"] for step in trace),
        "graph_calls": sum(step["action"] != "search" for step in trace),
        "planner_calls": meta["planner_calls"],
        "selector_calls": int(bool(evidence) and not gr.review_reasons(case["query"], evidence)),
        "recoveries": sum("recovery" in step for step in trace),
    }


def _score(predictions, labels, keys, docs):
    if not isinstance(labels, list) or not labels:
        raise ValueError("A nonempty list of independent judgments is required")
    expected = {}
    for row in labels:
        if (
            set(row) != {"id", "expected"}
            or row["id"] in expected
            or not isinstance(row["expected"], list)
            or not set(row["expected"]) <= keys.keys()
        ):
            raise ValueError("Invalid label")
        expected[row["id"]] = {keys[name] for name in row["expected"]}
    abstracts = {keys[name]: paper["abstract"] for name, paper in docs.items()}
    totals = {}
    correct: dict[str, dict[str, bool]] = {}
    for arm, results in predictions.items():
        if results.keys() != expected.keys():
            raise ValueError("Mismatched sample IDs")
        counts: Counter[str] = Counter()
        stops: Counter[str] = Counter()
        correct[arm] = {}
        for uid, run in results.items():
            answers = run["answer"]
            found = {item["paper_key"] for item in answers}
            backed = all(
                item["paper_key"] in abstracts
                and item["quote"] in abstracts[item["paper_key"]]
                and any(
                    e["paper_key"] == item["paper_key"] and item["quote"] in e["excerpt"]
                    for e in run["evidence"]
                )
                for item in answers
            )
            ok = (
                not run["failed"] and backed and bool(found) == bool(expected[uid]) and found <= expected[uid]
            )
            correct[arm][uid] = ok
            counts.update(
                {
                    field: run[field]
                    for field in (
                        "candidates",
                        "retrieval_calls",
                        "graph_calls",
                        "planner_calls",
                        "selector_calls",
                        "recoveries",
                    )
                }
            )
            counts.update(
                samples=1,
                correct=int(ok),
                failed=int(run["failed"]),
                with_evidence=int(bool(run["evidence"])),
                evidence_items=len(run["evidence"]),
                correct_abstentions=int(ok and not found),
                answered=int(bool(found) and not run["failed"]),
                abstained=int(not found and not run["failed"]),
                false_answers=int(bool(found) and not ok),
                unbacked=int(not backed),
            )
            stops[run["stop"]] += 1
        totals[arm] = {**counts, "stops": dict(stops)}
    paired = {}
    for baseline in "ABC":
        pairs = [(correct["D"][uid], correct[baseline][uid]) for uid in expected]
        paired["D-" + baseline] = {
            "wins": pairs.count((True, False)),
            "losses": pairs.count((False, True)),
            "ties": sum(x == y for x, y in pairs),
        }
    return {
        "scope": "offline_scripted_behavior_only",
        "samples": len(expected),
        "budget": {
            "turns": gr.MAX_TURNS,
            "seeds": gr.MAX_SEEDS,
            "additions": gr.MAX_ADDITIONS,
            "evidence": gr.MAX_EVIDENCE,
        },
        "arms": totals,
        "paired": paired,
        "answerable": sum(bool(v) for v in expected.values()),
        "policies": {"A": "fixed_text", "B": "fixed_citing", "C": "scripted_text", "D": "scripted_graph"},
    }


def evaluate(fixture, labels):
    graph, keys = _prepare(fixture)

    async def run():
        return {
            arm: {case["id"]: await _run(case, fixture["documents"], graph, arm) for case in fixture["cases"]}
            for arm in "ABCD"
        }

    return _score(asyncio.run(run()), labels, keys, fixture["documents"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture", type=Path)
    parser.add_argument("--labels", type=Path)
    parser.add_argument("--example", action="store_true")
    args = parser.parse_args()
    if bool(args.fixture) != bool(args.labels):
        parser.error("Supply both fixture and labels")
    fixture, labels = example()
    if args.example:
        print(json.dumps({"fixture": fixture, "labels": labels}, indent=2))
        return
    try:
        if args.fixture:
            fixture = json.loads(args.fixture.read_text(encoding="utf-8"))
            labels = json.loads(args.labels.read_text(encoding="utf-8"))
        report = evaluate(fixture, labels)
    except (ValueError, TypeError, AttributeError, KeyError, OSError):
        parser.error("Invalid public fixture, captures or matching labels")
    print(json.dumps(report, sort_keys=True, indent=2))


if __name__ == "__main__":
    main()
