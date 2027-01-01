"""A measured workflow reports arithmetic, not an automatic research verdict."""
from copy import deepcopy
from decimal import localcontext
import json

import pytest

from app.assistant.workflow_measurement import measure_experiment


FIELDS = {"status", "completed", "planned", "baseline_mean", "candidate_mean",
          "delta", "improved", "declined", "tied", "reason"}


def notebook(*pairs, **settings):
    runs = [{"baseline": a, "candidate": b} for a, b in pairs]
    return {
        "baseline": "PRIVATE_BASE", "controls": "PRIVATE_CONTROLS",
        "hypothesis": "PRIVATE_HYPOTHESIS", "cards": [{"note": "PRIVATE_NOTE"}],
        "experiment": {
            "candidate": "PRIVATE_CANDIDATE", "metric": "PRIVATE_METRIC",
            "unit": "%", "direction": "higher", "minimum_gain": "2",
            "repetitions": len(runs), "runs": runs, "source_keys": [], **settings,
        },
    }


def test_arithmetic_holds_on_missing_controls_and_never_leaks_the_original_book():
    book = notebook(("74", "77"), ("78", "77"), ("76", "80"))
    before = deepcopy(book)
    result = measure_experiment(book)
    assert set(result) == FIELDS
    assert result == {
        "completed": 3, "planned": 3, "baseline_mean": "76%", "candidate_mean": "78%",
        "delta": "+2%p", "improved": 2, "declined": 1, "tied": 0, "status": "met",
        "reason": result["reason"],
    }
    assert "수치" in result["reason"]
    assert "PRIVATE" not in json.dumps(result)
    assert book == before
    book["controls"] = "   "
    result = measure_experiment(book)
    assert result["status"] == "pending" and "통제" in result["reason"]
    assert result["completed"] == 3


def test_lower_is_better_but_display_delta_is_always_candidate_minus_baseline():
    book = notebook(("90", "75"), ("81", "84"), ("90", "90"),
                    unit="ms/query", direction="lower", minimum_gain="4")
    result = measure_experiment(book)
    assert result["status"] == "met"
    assert result["baseline_mean"] == "87ms/query"
    assert result["candidate_mean"] == "83ms/query"
    assert result["delta"] == "-4ms/query"
    assert (result["improved"], result["declined"], result["tied"]) == (1, 1, 1)
    book["experiment"]["minimum_gain"] = "4.000000000001"
    assert measure_experiment(book)["status"] == "missed"


def test_partial_rows_do_not_become_zero_or_contribute_to_a_mismatched_pair():
    book = notebook(("100", ""), ("", "98"), ("0", "0"), repetitions=4, minimum_gain="0")
    summary = measure_experiment(book)
    assert summary["completed"] == 1 and summary["planned"] == 4
    assert summary["status"] == "pending" and summary["tied"] == 1
    assert summary["delta"] == "0%p" and summary["candidate_mean"] == "0%"


def test_unrounded_threshold_and_large_values_are_independent_of_decimal_context():
    book = notebook(("74", "76.999999999999"), ("78", "77"), ("76", "80"))
    with localcontext() as context:
        context.prec = 3
        summary = measure_experiment(book)
        assert summary["delta"] == "≈ +2%p"
        assert summary["status"] == "missed"
        book = notebook(*[("999999999999999.999999999998", "999999999999999.999999999999")] * 30,
                        unit="score", minimum_gain="0.000000000001")
        summary = measure_experiment(book)
        assert summary["status"] == "met"
        assert summary["baseline_mean"] == "999999999999999.999999999998점"
        assert summary["delta"] == "+0.000000000001점" and summary["improved"] == 30


@pytest.mark.parametrize("unit", ["%p", "score"])
def test_signed_scores_and_exact_ties(unit):
    book = notebook(("-0.5", "+0.25"), ("-2.5", "-2.5"), unit=unit, minimum_gain="0.375")
    summary = measure_experiment(book)
    assert summary["status"] == "met"
    assert summary["delta"] == ("+0.375점" if unit == "score" else "+0.375%p")
    assert summary["improved"] == summary["tied"] == 1


@pytest.mark.parametrize("book", [{}, {"experiment": None}, {"experiment": {}}, {"data": {}}])
def test_no_design_is_pending_and_empty(book):
    result = measure_experiment(book)
    assert set(result) == FIELDS
    assert result["status"] == "pending" and result["completed"] == 0
    assert result["baseline_mean"] is None and result["delta"] is None


@pytest.mark.parametrize("settings", [
    {"unit": ""}, {"direction": ""}, {"direction": "PRIVATE_DIRECTION"},
    {"candidate": "   "}, {"metric": " "}, {"candidate": " PRIVATE_BASE "},
    {"minimum_gain": ""}, {"minimum_gain": "NaN"}, {"minimum_gain": "-1"},
    {"minimum_gain": "100.000001"}, {"repetitions": True}, {"repetitions": 31},
    {"repetitions": 0}, {"unit": "PRIVATE_UNIT"}, {"unit": []}, {"runs": [None]},
    {"runs": True}, {"runs": [{"baseline": "1", "candidate": "2"}] * 2},
])
def test_incomplete_or_malformed_design_cannot_support_an_assertion(settings):
    result = measure_experiment(notebook(("1", "9"), **settings))
    assert result["status"] == "pending"
    assert result["reason"] and "PRIVATE" not in json.dumps(result)


@pytest.mark.parametrize("value", ["PRIVATE_VALUE", "100.1", "-0.01", "0.1111111111111", "1e1", "1\n", 5,
                                    False, None, {}, "-+1"])
def test_invalid_measurements_do_not_create_partial_evidence(value):
    result = measure_experiment(notebook(("1", "9"), ("1", value)))
    assert result["status"] == "pending" and result["completed"] == 0
    assert result["delta"] is None
    assert "PRIVATE" not in json.dumps(result)
