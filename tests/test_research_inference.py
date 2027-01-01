"""Independent checks of the paired, single-confirmation statistics and gates."""
from __future__ import annotations

import json
import math
from fractions import Fraction
from itertools import product

import pytest

from app.assistant.research_inference import analyze_pairs


def _pairs(wins, losses=0, both_correct=0, both_wrong=0):
    return ([(False, True)] * wins + [(True, False)] * losses
            + [(True, True)] * both_correct + [(False, False)] * both_wrong)


def _score(pairs, goal="1", baseline=100, candidate=105, limit="10"):
    return analyze_pairs(pairs, minimum_gain=goal, baseline_ms=[baseline] * len(pairs),
                         candidate_ms=[candidate] * len(pairs), max_latency_increase=limit)


def test_discordant_counts_and_opposite_arms_are_paired_not_independent():
    pairs = _pairs(7, 2, 9, 3)
    first = _score(pairs)
    second = _score([(b, a) for a, b in pairs])
    assert [first[k] for k in ("count", "baseline_correct", "candidate_correct")] == [21, 11, 16]
    assert [first[k] for k in ("wins", "losses", "both_correct", "both_wrong")] == [7, 2, 9, 3]
    assert first["delta_pp"] == pytest.approx(5 * 100 / 21)
    assert first["delta_pp"] == -second["delta_pp"]
    assert first["ci_low_pp"] == -second["ci_high_pp"]
    assert first["ci_high_pp"] == -second["ci_low_pp"]
    assert first["p_value"] == second["p_value"] == 92 / 512
    assert first == _score(pairs[::-1])
    assert set(first["hypothesis"]) == {"question", "change", "control", "falsifier"}
    assert "7건" in first["hypothesis"]["question"]
    assert "Bonferroni" in first["confidence_method"]
    assert "Clopper" in first["confidence_method"]


@pytest.mark.parametrize(("wins", "losses"), [
    (0, 0), (1, 0), (0, 20), (5, 6), (18, 8), (16, 16), (104, 117), (100, 1),
])
def test_exact_two_sided_mcnemar_agrees_with_combinatorial_definition(wins, losses):
    discordant = wins + losses
    tail = sum(math.comb(discordant, k) for k in range(min(wins, losses) + 1))
    expected = min(Fraction(2 * tail, 2**discordant), 1)
    result = _score(_pairs(wins, losses, 3))
    assert result["p_value"] == pytest.approx(float(expected), rel=1e-10, abs=1e-200)
    assert result["ci_low_pp"] <= result["delta_pp"] <= result["ci_high_pp"]


@pytest.mark.parametrize("n", [1, 3, 6, 20, 100])
def test_conservative_interval_matches_closed_form_all_wins_and_all_agreement(n):
    # At a binomial boundary the two-sided 97.5% lower bound on p for n/n
    # equals .0125**(1/n). The upper bound for 0/n is its complement.
    lower = 0.0125 ** (1 / n)
    improvement = _score(_pairs(n))
    expected = (2 * lower - 1) * 100
    assert expected - 1.1e-8 <= improvement["ci_low_pp"] <= expected + 1e-10
    assert improvement["ci_high_pp"] == 100
    match = _score(_pairs(0, both_correct=n), goal="0")
    assert match["p_value"] == 1
    assert match["ci_high_pp"] == -match["ci_low_pp"]
    assert match["ci_high_pp"] == pytest.approx(100 * (1 - lower), abs=1.1e-8)
    assert match["verdict"] == "inconclusive"


def test_equal_accuracy_can_mean_all_agree_or_many_disagreements():
    agreement = _score(_pairs(0, 0, 50, 50), goal="0")
    balanced = _score(_pairs(50, 50), goal="0")
    assert agreement["delta_pp"] == balanced["delta_pp"] == 0
    assert agreement["ci_high_pp"] < balanced["ci_high_pp"]
    assert agreement["verdict"] == balanced["verdict"] == "inconclusive"
    assert "모두 놓친" in agreement["hypothesis"]["question"]
    assert "기준만 맞힌" in balanced["hypothesis"]["question"]


def test_small_exact_p_alone_does_not_establish_a_useful_gain():
    small = _score(_pairs(6))
    assert small["p_value"] == 0.03125
    assert small["ci_low_pp"] < 0
    assert small["verdict"] == "inconclusive"
    pairs = _pairs(50, 20, 25, 5)
    moderate = _score(pairs, "5")
    ambitious = _score(pairs, "10")
    assert moderate["delta_pp"] == ambitious["delta_pp"] == 30
    assert 5 < moderate["ci_low_pp"] < 10
    assert moderate["verdict"] == "supported"
    assert "수집 기간" in moderate["hypothesis"]["change"]
    assert ambitious["verdict"] == "inconclusive"
    assert "표본" in ambitious["hypothesis"]["change"]
    assert _score(pairs, "30.000000000001")["verdict"] == "missed"


def test_nearest_rank_latency_and_exact_decimal_gate():
    pairs = _pairs(20)
    before = [1.0] * 18 + [2.0, 999.0]
    after = [999.0, 2.2] + [1.0] * 18
    result = analyze_pairs(pairs, minimum_gain="1", baseline_ms=before, candidate_ms=after)
    assert result["baseline_p95_ms"] == 2
    assert result["candidate_p95_ms"] == 2.2
    assert result["latency_change_pct"] == 10
    assert result["verdict"] == "supported"
    assert after[0] == 999.0  # sorting does not mutate timing evidence
    narrow = _score(pairs, candidate=0.11, baseline=0.1, limit="9.999999999999")
    assert narrow["verdict"] == "missed"
    assert "p95" in narrow["hypothesis"]["question"]
    assert _score(pairs, candidate=0.11, baseline=0.1)["verdict"] == "supported"
    assert _score(pairs, candidate=50)["latency_change_pct"] == -50
    assert _score(pairs, candidate=0)["latency_change_pct"] == -100


@pytest.mark.parametrize(("base", "candidate"), [(None, None), (None, 1), (2, None), (0, 0), (0, 2)])
def test_unevaluable_latency_blocks_support(base, candidate):
    result = analyze_pairs(_pairs(100), minimum_gain="1",
                           baseline_ms=None if base is None else [base] * 100,
                           candidate_ms=None if candidate is None else [candidate] * 100)
    assert result["p_value"] < 0.05
    assert result["latency_change_pct"] is None and result["verdict"] == "inconclusive"
    assert "실행 순서" in result["hypothesis"]["control"]
    assert "측정" in result["hypothesis"]["change"]


@pytest.mark.parametrize("bad", [[], None, [True], [(True,)], [(False, False, True)],
                                 [(True, 1)], [(False, "False")], [(None, True)]])
def test_requires_real_paired_boolean_observations(bad):
    with pytest.raises(ValueError):
        analyze_pairs(bad, minimum_gain="1")


@pytest.mark.parametrize("bad", [[], [1, 2], [None], [True], ["2"], [-1], [float("nan")],
                                 [float("inf")], [float("-inf")], [10**400]])
def test_invalid_latency_is_never_silently_filtered(bad):
    with pytest.raises(ValueError):
        analyze_pairs(_pairs(1), minimum_gain="1", baseline_ms=bad, candidate_ms=[1])


@pytest.mark.parametrize("bad", ["", " ", "1e2", "nan", "99%", "0.0000000000001", "-1", "-0", "1.", 2.0, None])
def test_invalid_thresholds_fail_closed(bad):
    with pytest.raises(ValueError):
        _score(_pairs(20), goal=bad)
    with pytest.raises(ValueError):
        _score(_pairs(20), limit=bad)


def test_large_exact_test_has_finite_nonzero_report_and_rejects_excess_gain():
    with pytest.raises(ValueError):
        _score(_pairs(20), goal="100.000000000001")
    result = _score(_pairs(5000))
    assert 0 < result["p_value"] < 1e-200
    assert result["verdict"] == "supported"
    json.dumps(result, allow_nan=False)


def test_small_sample_exact_enumeration_has_at_least_nominal_paired_coverage():
    n = 10
    intervals = {}
    for w in range(n + 1):
        for loss in range(n - w + 1):
            result = _score(_pairs(w, loss, n - w - loss))
            intervals[w, loss] = result["ci_low_pp"], result["ci_high_pp"]
    for wins, losses in product(range(11), repeat=2):
        if wins + losses > 10:
            continue
        pw, pl = wins / 10, losses / 10
        pt = (10 - wins - losses) / 10
        truth = 10 * (wins - losses)
        coverage = 0
        for (w, loss), (low, high) in intervals.items():
            if low <= truth <= high:
                coverage += (math.comb(n, w) * math.comb(n - w, loss)
                             * pw ** w * pl ** loss * pt ** (n - w - loss))
        assert coverage >= 0.95
