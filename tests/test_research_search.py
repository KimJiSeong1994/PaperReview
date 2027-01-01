"""Synthetic, independently checkable examples for the offline routing policy."""

from __future__ import annotations

import csv
import hashlib
import io
import json
from copy import deepcopy

import pytest

from app.assistant.research_replay import MAX_FILE_BYTES
from app.assistant.research_search import next_threshold, prepare_search, score_threshold

PROGRAM = {
    "strategy": "adaptive", "thresholds": ["0.50", "0.60", "0.70", "0.80", "0.90"],
    "minimum_gain": "1", "max_null_drop": "1", "max_latency_increase": "10",
}


def _files():
    reference, predictions = [], []
    for split in ("explore", "confirm"):
        for i, (score, base_ok, candidate_ok) in enumerate([
            ("0.700000000000", True, False),
            ("0.800000000000", False, True),
            ("0.799999999999", False, True),
        ]):
            common = {"query_id": f"secret-{split}-{i}", "dataset_version": "v1", "split": split}
            answer = f"secret-answer-{i}"
            reference.append({**common, "reference": answer, "question_type": "null" if not i else "Temporal"})
            predictions.append({
                **common, "route_score": score, "baseline": answer if base_ok else "private-fail",
                "candidate": answer if candidate_ok else "private-fail",
                "baseline_ms": 100, "candidate_ms": "105", "router_ms": 5,
            })
    return reference, predictions


def _csv(rows):
    out = io.StringIO(newline="")
    writer = csv.DictWriter(out, rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue()


def _prepare(files, program=PROGRAM):
    return prepare_search(*(json.dumps(table) for table in files), program)


@pytest.mark.parametrize("encode_a,encode_b", [
    (_csv, _csv), (_csv, json.dumps), (json.dumps, _csv), (json.dumps, json.dumps),
])
def test_join_exact_boundary_and_privacy(encode_a, encode_b):
    reference, predictions = _files()
    reference[2]["reference"] = '  secret,"답변"\n끝 '
    predictions[2]["candidate"] = 'secret,"답변"\n끝'
    data = "\ufeff" + encode_a(reference)
    raw_predictions = encode_b(predictions[::-1])
    manifest, payload = prepare_search(data, raw_predictions, PROGRAM)
    assert manifest["reference_sha256"] == hashlib.sha256(data.encode()).hexdigest()
    assert manifest["predictions_sha256"] == hashlib.sha256(raw_predictions.encode()).hexdigest()
    assert manifest["explore_count"] == manifest["confirm_count"] == 3
    assert manifest["dataset_version"] == "v1"
    assert set(payload) == {"explore", "confirm", "explore_ids", "confirm_ids"}
    for split in ("explore", "confirm"):
        expected = sorted(hashlib.sha256(row["query_id"].encode()).hexdigest()
                          for row in reference if row["split"] == split)
        assert payload[split + "_ids"] == expected
        assert not any(key in json.dumps(manifest) for key in expected)
    assert not set(payload["explore_ids"]).intersection(payload["confirm_ids"])
    assert all(word not in json.dumps([manifest, payload], ensure_ascii=False)
               for word in ["secret-", "private-fail", "답변", "Temporal", "query_id"])
    # A JSON round trip models storage before a worker claims the trial.
    restored = json.loads(json.dumps(payload))["explore"]
    assert score_threshold(restored, "0.80", PROGRAM) == {
        "threshold": "0.80", "count": 3, "routed": 1, "baseline_correct": 1, "candidate_correct": 2,
        "delta": "+33.33%p", "null_delta": "0%p", "baseline_ms": "100", "candidate_ms": "110",
        "latency_change": "+10%", "violations": [], "reasons": [], "verdict": "met",
    }
    more = score_threshold(restored, "0.70", PROGRAM)
    assert more["routed"] == 3 and more["delta"] == "+33.33%p"
    assert more["null_delta"] == "-100%p" and more["violations"] == ["null"]
    assert more["verdict"] == "missed"


def test_partition_digest_depends_only_on_membership_and_order_is_immaterial():
    ref, pred = _files()
    manifest, payload = _prepare((ref, pred))
    swapped, reordered = _prepare((ref[::-1], pred[1:] + [pred[0]]))
    assert manifest["reference_sha256"] != swapped["reference_sha256"]
    for split in ("explore", "confirm"):
        assert manifest[split + "_digest"] == swapped[split + "_digest"]
    assert payload == reordered
    # Swapping two IDs in both files leaves the payload invariant, with no score-to-ID link.
    ref[0]["query_id"], ref[1]["query_id"] = ref[1]["query_id"], ref[0]["query_id"]
    pred[0]["query_id"], pred[1]["query_id"] = pred[1]["query_id"], pred[0]["query_id"]
    assert _prepare((ref, pred))[1] == payload
    ref[-1]["query_id"] = pred[-1]["query_id"] = "replacement"
    changed, changed_data = _prepare((ref, pred))
    assert manifest["confirm_digest"] != changed["confirm_digest"]
    assert manifest["explore_digest"] == changed["explore_digest"]
    assert len(set(payload["confirm_ids"]) & set(changed_data["confirm_ids"])) == 2


def test_changes_to_confirmation_predictions_cannot_influence_exploration():
    ref, pred = _files()
    manifest, first = _prepare((ref, pred))
    pred[4]["candidate"] = "miss"
    changed_manifest, second = _prepare((ref, pred))
    assert first["confirm"] != second["confirm"]
    assert first["explore"] == second["explore"]
    assert manifest["confirm_digest"] == changed_manifest["confirm_digest"]
    assert all(score_threshold(first["explore"], t, PROGRAM) == score_threshold(second["explore"], t, PROGRAM)
               for t in PROGRAM["thresholds"])
    assert score_threshold(first["confirm"], "0.80", PROGRAM)["verdict"] == "met"
    assert score_threshold(second["confirm"], "0.80", PROGRAM)["verdict"] == "missed"


def test_router_latency_applies_even_on_original_route_and_nearest_rank_p95():
    ref, pred = _files()
    for i in range(17):
        key = f"extra-{i}"
        ref.append({**ref[1], "query_id": key})
        pred.append({**pred[1], "query_id": key})
    pred[1]["router_ms"] = 999  # only the 20th point is above p95
    rows = _prepare((ref, pred))[1]["explore"]
    low = score_threshold(rows, "0.90", PROGRAM)
    assert low["count"] == 20 and low["routed"] == 0
    assert low["candidate_ms"] == "105" and low["latency_change"] == "+5%"
    assert low["delta"] == "0%p" and low["violations"] == ["accuracy"]
    pred[2]["router_ms"] = "10.000000000001"
    rows = _prepare((ref, pred))[1]["explore"]
    miss = score_threshold(rows, "0.90", PROGRAM)
    assert miss["candidate_ms"] == "110.000000000001" and miss["latency_change"] == "+10%"
    assert miss["violations"] == ["accuracy", "latency"]


def test_unrounded_gain_and_loss_gates():
    ref, pred = _files()
    rows = _prepare((ref, pred))[1]["explore"]
    assert score_threshold(rows, "0.80", {**PROGRAM, "minimum_gain": "33.333333333333"})["verdict"] == "met"
    assert score_threshold(rows, "0.80", {**PROGRAM, "minimum_gain": "33.333333333334"})["verdict"] == "missed"
    for row in ref:
        row["question_type"] = "NULL"
    pred[1]["baseline"] = ref[1]["reference"]
    pred[2]["baseline"] = ref[2]["reference"]
    rows = _prepare((ref, pred))[1]["explore"]
    a = score_threshold(rows, "0.70", {**PROGRAM, "max_null_drop": "33.333333333333"})
    b = score_threshold(rows, "0.70", {**PROGRAM, "max_null_drop": "33.333333333334"})
    assert a["violations"] == ["accuracy", "null"] and b["violations"] == ["accuracy"]


def test_adaptive_and_fixed_order_only_use_untried_approved_candidates():
    program = deepcopy(PROGRAM)
    original = _prepare(_files())[1]["explore"]
    rows = deepcopy(original)
    trials = []
    assert next_threshold(program, trials)[0] == "0.70"
    trials.append(score_threshold(rows, "0.70", program))
    assert next_threshold(program, trials)[0] == "0.80"
    assert next_threshold(program, [{"threshold": "0.7", "violations": ["latency"]}])[0] == "0.80"
    assert next_threshold(program, [{"threshold": "0.7", "violations": ["accuracy"]}])[0] == "0.60"
    while len(trials) < 5:
        snapshot = deepcopy(trials)
        value, reason = next_threshold(program, trials)
        assert reason and value not in {t["threshold"] for t in trials}
        assert trials == snapshot
        trials.append(score_threshold(rows, value, program))
    assert next_threshold(program, trials) is None
    assert program == PROGRAM and rows == original
    fixed = {**program, "strategy": "fixed"}
    trials = []
    for expected in fixed["thresholds"]:
        assert next_threshold(fixed, trials)[0] == expected
        trials.append(score_threshold(rows, expected, fixed))
    assert next_threshold(fixed, trials) is None
    with pytest.raises(ValueError):
        score_threshold(rows, "0.75", PROGRAM)
    with pytest.raises(ValueError):
        next_threshold(program, [{"threshold": "0.75", "violations": []}])


@pytest.mark.parametrize("patch", [
    {"thresholds": ["0.5", "0.50"]}, {"thresholds": ["0.1"]}, {"thresholds": ["0", "1.01"]},
    {"thresholds": ["0", True]}, {"thresholds": [str(i / 16) for i in range(16)]},
    {"strategy": "invent"}, {"minimum_gain": "101"}, {"max_null_drop": "100.000000000001"},
    {"minimum_gain": 1.0}, {"minimum_gain": "-1"}, {"max_latency_increase": "Inf"},
])
def test_invalid_programs_rejected_before_import(patch):
    with pytest.raises(ValueError):
        _prepare(_files(), {**PROGRAM, **patch})


@pytest.mark.parametrize("key", ["route_score", "baseline_ms", "candidate_ms", "router_ms"])
@pytest.mark.parametrize("bad", ["1e-3", "-1", "0.0000000000001", "NaN", ".7", "", "1 ", True, None, [], {}])
def test_malformed_inputs_are_never_evaluated(key, bad):
    ref, pred = _files()
    pred[0][key] = bad
    with pytest.raises(ValueError):
        _prepare((ref, pred))


@pytest.mark.parametrize("problem", [
    "missing", "duplicate", "overlap", "wrong_split", "missing_split", "unexpected_split",
    "mixed_version", "wrong_version", "wrong_header", "score_range", "no_null", "zero_p95", "id_type",
    "empty_answer", "control", "unicode",
])
def test_file_shape_alignment_and_guardrails(problem):
    ref, pred = _files()
    if problem == "missing":
        pred.pop()
    elif problem == "duplicate":
        pred.append(pred[0])
    elif problem == "overlap":
        ref[0]["query_id"] = pred[0]["query_id"] = ref[-1]["query_id"]
    elif problem == "wrong_split":
        pred[0]["split"] = "confirm"
    elif problem == "missing_split":
        ref, pred = ref[:3], pred[:3]
    elif problem == "unexpected_split":
        pred[0]["split"] = "test"
    elif problem == "mixed_version":
        ref[-1]["dataset_version"] = "v2"
    elif problem == "wrong_version":
        for row in pred:
            row["dataset_version"] = "v2"
    elif problem == "wrong_header":
        pred[1]["extra"] = "secret"
    elif problem == "score_range":
        pred[-1]["route_score"] = "1.000000000001"
    elif problem == "no_null":
        ref[3]["question_type"] = "unknown"
    elif problem == "zero_p95":
        for row in pred[:3]:
            row["baseline_ms"] = 0
    elif problem == "id_type":
        pred[1]["query_id"] = 1
    elif problem == "empty_answer":
        ref[0]["reference"] = " "
    elif problem == "control":
        ref[0]["query_id"] = "x\x00"
    elif problem == "unicode":
        ref[0]["reference"] = "\ud800"
    with pytest.raises(ValueError) as exc:
        _prepare((ref, pred))
    assert "secret" not in str(exc.value)


def test_file_and_row_limits_are_checked_before_scoring():
    for raw in ("한" * (MAX_FILE_BYTES // 3 + 1), "\ud800", '["secret",null]', '[{"secret":1,"secret":2}]'):
        with pytest.raises(ValueError) as exc:
            prepare_search(raw, "[]", PROGRAM)
        assert "secret" not in str(exc.value)
    ref, pred = _files()
    for i in range(5001 - len(ref)):
        ref.append({**ref[0], "query_id": str(i)})
    with pytest.raises(ValueError, match="5,000"):
        prepare_search(_csv(ref), _csv(pred), PROGRAM)


def test_canonical_question_cannot_appear_in_both_partitions():
    import unicodedata

    ref, pred = _files()
    ref[0]["query_id"] = pred[0]["query_id"] = "질문-1"
    ref[3]["query_id"] = pred[3]["query_id"] = unicodedata.normalize("NFD", "질문-1")
    with pytest.raises(ValueError, match="중복"):
        _prepare((ref, pred))


def test_routing_success_requires_an_observed_gain_even_when_the_target_is_zero():
    rows = _prepare(_files())[1]["explore"]
    summary = score_threshold(rows, "0.90", {**PROGRAM, "minimum_gain": "0"})
    assert summary["routed"] == 0 and summary["delta"] == "0%p"
    assert summary["verdict"] == "missed" and "accuracy" in summary["violations"]
