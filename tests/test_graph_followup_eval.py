"""Regression checks for the independent, offline graph-policy evaluator."""

from copy import deepcopy
import json
from pathlib import Path

import pytest

from src.search_eval.graph_followup_eval import (
    audit_overlap,
    capture,
    fingerprint,
    report,
    score_case,
    validate_cases,
)


ROOT = Path(__file__).resolve().parents[1] / "data/search_eval"


@pytest.fixture
def dataset():
    return json.loads((ROOT / "graph_followup_v1.json").read_text())


@pytest.fixture
def baseline():
    return json.loads((ROOT / "graph_followup_baseline_v1.json").read_text())


def test_baseline_pair_is_frozen_and_never_authorizes_release(dataset, baseline):
    assert baseline["fixture_sha256"] == fingerprint(dataset)
    results = report(dataset, baseline, baseline)
    assert results["decision"] == "hold"
    assert results["test"]["cases"] == 28
    assert results["test"]["families"] < 28
    assert results["test"]["paired"]["interval95"] == [0.0, 0.0]
    assert results["test"]["paired"]["wins"] == 0
    assert results["test"]["paired"]["losses"] == 0
    assert results["test"]["baseline"]["wrong_direction"] > 0
    assert results["test"]["baseline"]["null_violations"] > 0
    assert (
        results["test"]["baseline"]["raw_hits"]
        > results["test"]["baseline"]["clean_hits"]
    )


@pytest.mark.parametrize("kind", ["family", "text", "case_id", "target"])
def test_reject_duplicated_and_cross_split_cases(kind, dataset):
    first, last = dataset["cases"][0], dataset["cases"][-1]
    if kind == "family":
        last["group"] = first["group"].upper()
    elif kind == "text":
        last["query"] = first["query"].upper().replace(" ", "") + "!"
    elif kind == "case_id":
        last["id"] = first["id"]
    else:
        last["want"] = ["seed"]
    with pytest.raises(ValueError):
        validate_cases(dataset)


def test_missing_candidate_or_changed_query_is_not_a_valid_pair(dataset, baseline):
    candidate = deepcopy(baseline)
    del candidate["outputs"]["e19"]
    with pytest.raises(ValueError):
        report(dataset, baseline, candidate)
    dataset["cases"][0]["query"] += " changed"
    with pytest.raises(ValueError):
        report(dataset, baseline, baseline)


@pytest.mark.parametrize(
    "fault",
    ["opposite", "bad_quote", "non_graph", "duplicate", "over_budget", "invented_rank"],
)
def test_malformed_additions_do_not_earn_credit(fault, dataset, baseline):
    case, output = dataset["cases"][0], baseline["outputs"]["k01"]
    assert score_case(case, output)["clean_hits"]
    item = output["additions"][0]
    if fault == "opposite":
        item["via"] = "references"
    elif fault == "bad_quote":
        item["excerpt"] = "fabricated"
    elif fault == "non_graph":
        item["url"] = "https://example.com/fake"
    elif fault == "duplicate":
        output["additions"].append(item)
    elif fault == "over_budget":
        output["steps"] *= 4
    elif fault == "invented_rank":
        item["seed_rank"] = 2
    assert not score_case(case, output)["clean_hits"]


def test_preexisting_document_never_counts_as_discovery(dataset, baseline):
    case = next(case for case in dataset["cases"] if case["id"] == "k19")
    out = baseline["outputs"]["k19"]
    out["additions"].append(
        {
            "title": "Snow peer",
            "url": "https://doi.org/10.5555/snow-peer",
            "seed_rank": 1,
            "via": "similar",
        }
    )
    metrics = score_case(case, out)
    assert (
        metrics["duplicates"]
        and metrics["null_violations"]
        and not metrics["clean_hits"]
    )


def test_unavailable_index_is_a_miss_and_keeps_the_same_denominator(dataset, baseline):
    changed = deepcopy(baseline)
    changed["outputs"]["e07"] = dict(baseline["outputs"]["k20"])
    results = report(dataset, baseline, changed)
    assert results["test"]["paired"]["losses"] == 1
    assert (
        results["test"]["candidate"]["failures"]
        > results["test"]["baseline"]["failures"]
    )
    assert results["decision"] == "hold"


def test_real_policy_replay_is_deterministic_and_requires_manual_review(
    dataset, baseline
):
    current = capture(dataset, "local")
    assert current == capture(dataset, "local")
    results = report(dataset, baseline, current)
    assert results["decision"] == "hold" and "synthetic_only" in results["blockers"]
    # Run the fixed replay as an independent regression check in normal CI.
    # It may veto regressions, but never authorize a production rollout.
    scores = results["test"]["candidate"]
    for violation in (
        "invalid_source",
        "budget_violations",
        "null_violations",
        "wrong_direction",
        "lost_caution",
        "duplicates",
        "stale_first",
    ):
        assert scores[violation] == 0
    assert scores["clean_hits"] == results["test"]["labelled_positive"]
    assert not results["test"]["paired"]["losses"]
    assert (
        sum(results["test"]["slices"][lang]["cases"] for lang in ("ko", "en"))
        == results["test"]["cases"]
    )
    assert "query" not in json.dumps(results)


def test_opt_in_candidate_cannot_override_directions_or_change_original_policy(dataset):
    default = capture(dataset, "default")
    proposed = capture(dataset, "candidate", "citing")
    for case in dataset["cases"]:
        if case["intent"] in {"references", "citing", "recent", "both", "exact"}:
            key = case["id"]
            assert default["outputs"][key] == proposed["outputs"][key]
    result = report(dataset, default, proposed)
    assert result["dev"]["changed_outputs"] > 0
    assert result["candidate_preference"] == "citing"
    assert capture(dataset, "default") == default


def test_missing_direction_is_not_fulfilled_by_only_one_side(dataset, baseline):
    case = next(c for c in dataset["cases"] if c["id"] == "k11")
    output = baseline["outputs"]["k11"]
    output["additions"] = [a for a in output["additions"] if a["via"] == "citing"]
    score = score_case(case, output)
    assert (
        score["raw_hits"] == 1
        and not score["clean_hits"]
        and not score["hits_with_source_text"]
    )


def test_uncertainty_and_deadlines_are_not_policy_success(dataset, baseline):
    changed = deepcopy(baseline)
    changed["outputs"]["e20"]["evidence"][0]["signal"] = "unmarked"
    changed["outputs"]["e07"]["stop_reason"] = "deadline"
    metrics = report(dataset, baseline, changed)
    assert "lost_caution" in metrics["blockers"]
    assert "more_failures" in metrics["blockers"]
    assert "slice_regressed" in metrics["blockers"]
    assert metrics["test"]["paired"]["losses"] == 1


def test_cross_version_audit_checks_text_and_family_without_reporting_queries():
    prior = {
        "queries": [
            {"split": "train", "group_id": "old", "query_text": "검색 표현"},
            {
                "split": "selection",
                "group_id": "paper-1",
                "query_text": "private phrase",
            },
            {"split": "test", "group_id": "prior", "query_text": "test only"},
        ]
    }
    current = {
        "cases": [
            {"split": "test", "group": "different", "query": "검색표현!"},
            {"split": "test", "group": "paper_1", "query": "new wording"},
            {"split": "test", "group": "prior", "query": "test only"},
            {"split": "dev", "group": "prior-dev", "query": "private phrase"},
        ]
    }
    assert audit_overlap(prior, current) == {
        "test_cases": 3,
        "reused_text": 2,
        "prior_development_matches": 2,
        "needs_review": True,
    }
