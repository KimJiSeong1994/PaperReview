"""Independent replay checks use synthetic answers and no external services."""
import csv
import hashlib
import io
import json

import pytest

from app.assistant.research_replay import MAX_FILE_BYTES, MAX_ROWS, MAX_SLICES, evaluate_replay


def _sample(n=3):
    truth, predictions = [], []
    for i in range(n):
        keys = {"query_id": f"sample-{i}", "dataset_version": "v1", "split": "test"}
        answer = "NO_ANSWER" if i == 0 else f"답변, {i}"
        truth.append({**keys, "reference": answer, "question_type": "null" if i == 0 else "시간 관계"})
        predictions.append({**keys, "baseline": answer, "candidate": answer,
                            "baseline_ms": 100, "candidate_ms": "110.0"})
    return truth, predictions


def _csv(rows):
    f = io.StringIO(newline="")
    w = csv.DictWriter(f, fieldnames=rows[0])
    w.writeheader()
    w.writerows(rows)
    return f.getvalue()


def _evaluate(truth, predictions, **custom):
    limits = {"minimum_gain": "0", "max_null_drop": "1", "max_latency_increase": "10"}
    limits.update(custom)
    return evaluate_replay(
        truth if isinstance(truth, str) else json.dumps(truth, ensure_ascii=False),
        predictions if isinstance(predictions, str) else json.dumps(predictions, ensure_ascii=False),
        **limits,
    )


@pytest.mark.parametrize("fmt_a,fmt_b", [
    (_csv, _csv), (_csv, json.dumps), (json.dumps, _csv), (json.dumps, json.dumps),
])
def test_csv_json_bom_id_join_text_and_aggregate_only(fmt_a, fmt_b):
    truth, predictions = _sample()
    truth[2]["reference"] = '  private\nanswer, "x" '
    predictions[2].update(baseline=' Private\nanswer, "x"', candidate='private\nanswer, "x"')
    reference = "\ufeff" + fmt_a(truth)
    guessed = "\ufeff" + fmt_b(predictions[::-1])
    result = _evaluate(reference, guessed, minimum_gain="33.333333333333")
    assert result["verdict"] == "met" and not result["reasons"]
    assert result["dataset_version"] == "v1" and result["split"] == "test" and result["count"] == 3
    assert result["overall"] == {
        "question_type": "전체", "count": 3, "baseline_correct": 2, "candidate_correct": 3,
        "baseline": "66.67%", "candidate": "100%", "delta": "+33.33%p",
    }
    assert result["slices"][0] == {
        "question_type": "Null", "count": 1, "baseline_correct": 1, "candidate_correct": 1,
        "baseline": "100%", "candidate": "100%", "delta": "0%p",
    }
    assert result["slices"][1]["candidate_correct"] == 2
    assert result["slices"][1]["delta"] == "+50%p"
    assert result["latency"] == {"baseline_ms": "100", "candidate_ms": "110", "relative": "+10%"}
    assert result["limits"] == {
        "minimum_gain": "33.333333333333", "max_null_drop": "1", "max_latency_increase": "10",
    }
    assert result["reference_sha256"] == hashlib.sha256(reference.encode()).hexdigest()
    assert result["predictions_sha256"] == hashlib.sha256(guessed.encode()).hexdigest()
    payload = json.dumps(result, ensure_ascii=False).lower()
    assert all(item not in payload for item in ["sample-", "private", "답변", "no_answer"])


def test_unrounded_boundaries_for_all_three_decisions():
    truth, predictions = _sample(3)
    predictions[1]["baseline"] = "wrong"
    result = _evaluate(truth, predictions, minimum_gain="33.333333333334")
    assert result["verdict"] == "missed"
    assert result["overall"]["delta"] == "+33.33%p"
    assert len(result["reasons"]) == 1 and "전체" in result["reasons"][0]

    for row, kind in zip(truth, ("NULL", "null", "Null"), strict=True):
        row["question_type"] = kind
    predictions[1]["baseline"] = truth[1]["reference"]
    predictions[0]["candidate"] = "wrong"
    missed = _evaluate(truth, predictions, max_null_drop="33.333333333333")
    assert len(missed["slices"]) == 1
    assert len(missed["reasons"]) == 2 and "Null" in missed["reasons"][1]
    other = _evaluate(truth, predictions, max_null_drop="33.333333333334")
    assert len(other["reasons"]) == 1

    predictions[0]["candidate"] = truth[0]["reference"]
    predictions[0]["candidate_ms"] = "110.000000000001"
    slow = _evaluate(truth, predictions)
    assert slow["latency"]["relative"] == "+10%"
    assert slow["verdict"] == "missed" and "p95" in slow["reasons"][0]


def test_guardrail_breach_wins_over_positive_mean_or_missing_latency():
    truth, predictions = _sample(4)
    predictions[0]["candidate"] = "guessed"
    predictions[1]["baseline"] = predictions[2]["baseline"] = "wrong"
    for row in predictions:
        del row["baseline_ms"], row["candidate_ms"]
    outcome = _evaluate(truth, predictions, minimum_gain="25")
    assert outcome["overall"]["delta"] == "+25%p"
    assert outcome["slices"][0]["delta"] == "-100%p"
    assert outcome["latency"] is None and outcome["verdict"] == "missed"
    assert len(outcome["reasons"]) == 2
    assert _evaluate(truth, predictions, max_null_drop="100")["verdict"] == "pending"


def test_missing_guards_and_zero_latency_never_pass():
    truth, predictions = _sample()
    truth[0]["question_type"] = "Other"
    no_null = _evaluate(truth, predictions)
    assert no_null["verdict"] == "pending" and "Null" in no_null["reasons"][0]
    for row in predictions:
        row["baseline_ms"] = "0"
    zero = _evaluate(truth, predictions)
    assert zero["verdict"] == "pending" and len(zero["reasons"]) == 2
    assert zero["latency"] == {"baseline_ms": "0", "candidate_ms": "110", "relative": None}
    for row in predictions:
        del row["baseline_ms"], row["candidate_ms"]
    absent = _evaluate(truth, predictions)
    assert absent["verdict"] == "pending" and absent["latency"] is None
    assert len(absent["reasons"]) == 2


@pytest.mark.parametrize("n,expected", [(1, "1"), (19, "19"), (20, "19"), (21, "20"), (100, "95")])
def test_p95_is_nearest_rank_of_each_arm_not_mean_of_ratios(n, expected):
    truth, predictions = _sample(n)
    for i, row in enumerate(predictions):
        row.update(baseline_ms=2 * (i + 1), candidate_ms=n - i)
    measured = _evaluate(truth, predictions)
    assert measured["verdict"] == "met"
    assert measured["latency"] == {
        "candidate_ms": expected, "baseline_ms": str(2 * int(expected)), "relative": "-50%",
    }


@pytest.mark.parametrize("change", [
    "missing", "extra", "different_id", "duplicate", "duplicate_trimmed",
    "mixed_version", "mixed_split", "different_version", "different_split", "partial_ms",
    "inconsistent_ms", "unexpected_key", "missing_key", "bad_type", "blank", "empty_answer",
])
@pytest.mark.parametrize("side", [0, 1])
def test_no_partial_or_misaligned_observations(change, side):
    truth, predictions = _sample()
    rows = (truth, predictions)[side]
    if change == "missing":
        rows.pop()
    elif change == "extra":
        rows.append({**rows[-1], "query_id": "not-present"})
    elif change == "different_id":
        rows[0]["query_id"] = "different"
    elif change == "duplicate":
        rows[2]["query_id"] = rows[0]["query_id"]
    elif change == "duplicate_trimmed":
        rows[2]["query_id"] = " " + rows[0]["query_id"]
    elif change == "mixed_version":
        rows[1]["dataset_version"] = "v2"
    elif change == "mixed_split":
        rows[1]["split"] = "exploration"
    elif change == "different_version":
        for row in rows:
            row["dataset_version"] = "v2"
    elif change == "different_split":
        for row in rows:
            row["split"] = "other"
    elif change == "partial_ms":
        for row in rows:
            row.pop("candidate_ms", None)
            row["baseline_ms"] = "10"
    elif change == "inconsistent_ms":
        rows[1].pop("candidate_ms", None)
        rows[1].pop("baseline_ms", None)
        if not side:
            rows[1].update(baseline_ms=10, candidate_ms=10)
    elif change == "unexpected_key":
        rows[1]["private-key"] = "private-answer"
    elif change == "missing_key":
        rows[0].pop("query_id")
    elif change == "bad_type":
        rows[1]["query_id"] = 7
    elif change == "blank":
        rows[2]["split"] = "  "
    elif change == "empty_answer":
        rows[2]["candidate" if side else "reference"] = ""
    with pytest.raises(ValueError) as caught:
        _evaluate(truth, predictions)
    assert "private" not in str(caught.value) and "sample-" not in str(caught.value)


@pytest.mark.parametrize("bad", [
    "", "0.0%", "-1", "-0", "1e2", "NaN", "Infinity", "100.", "1.0000000000001",
    "1,000", "1234567890123456", ".2", "1\n", " 3", True, None, {}, [], float("nan"), float("inf"),
])
def test_invalid_durations_and_limits_are_rejected_even_in_a_single_row(bad):
    truth, predictions = _sample()
    for key in ("minimum_gain", "max_null_drop", "max_latency_increase"):
        with pytest.raises(ValueError):
            _evaluate(truth, predictions, **{key: bad})
    for key in ("baseline_ms", "candidate_ms"):
        with pytest.raises(ValueError):
            _evaluate(truth, [{**predictions[0], key: bad}, *predictions[1:]])


@pytest.mark.parametrize("raw", [
    "", "\n", "[]", "[{},1]", "{}", "secret,secret\n1,2", 'x,y\n"secret', 'x,y\nsecret',
    'x,y\nsecret,2,3', '[{"a":"secret", "a":2}]', '[{"bad":secret}]', "[secret]",
    "x" * (MAX_FILE_BYTES + 1), "한" * (MAX_FILE_BYTES // 3 + 1), "\ud800", "[" * 5000,
])
def test_file_errors_hide_contents(raw):
    truth, predictions = _sample()
    for ref, pred in [(raw, predictions), (truth, raw)]:
        with pytest.raises(ValueError) as caught:
            _evaluate(ref, pred)
        assert "secret" not in str(caught.value)


def test_limits_on_rows_types_metadata_and_answers():
    truth, predictions = _sample(MAX_ROWS + 1)
    with pytest.raises(ValueError, match="5,000"):
        _evaluate(_csv(truth), _csv(predictions))
    truth, predictions = _sample(MAX_SLICES + 1)
    for i, row in enumerate(truth):
        row["question_type"] = str(i)
    with pytest.raises(ValueError, match="유형"):
        _evaluate(truth, predictions)

    truth, predictions = _sample(1)
    for key, invalid in [
        ("query_id", "x" * 129), ("split", "x" * 49), ("dataset_version", "x" * 81),
        ("question_type", "x" * 49), ("reference", "x" * 4001), ("split", "a\tb"),
        ("question_type", "a\x00b"), ("reference", "a\x00b"), ("reference", 1.25),
    ]:
        with pytest.raises(ValueError):
            _evaluate([{**truth[0], key: invalid}], predictions)
    for key in ("minimum_gain", "max_null_drop"):
        with pytest.raises(ValueError):
            _evaluate(truth, predictions, **{key: "100.000000000001"})
    assert _evaluate(truth, predictions, max_latency_increase="250")["verdict"] == "met"


def test_canonical_question_identity_is_unique_across_csv_and_json():
    import unicodedata

    ref, pred = _sample()
    ref[0]["query_id"] = "질문-1"
    pred[0]["query_id"] = unicodedata.normalize("NFD", "질문-1")
    assert _evaluate(_csv(ref), pred)["count"] == 3
    ref[1]["query_id"] = pred[1]["query_id"] = "질문-1"
    with pytest.raises(ValueError, match="중복"):
        _evaluate(_csv(ref), pred)


def test_private_membership_receipt_is_filled_only_after_successful_validation():
    import unicodedata

    truth, predictions = _sample()
    truth[0]["query_id"] = predictions[0]["query_id"] = unicodedata.normalize("NFD", "질문-1")
    receipt = ["existing"]
    with pytest.raises(ValueError):
        _evaluate(truth, predictions[:-1], sample_ids=receipt)
    assert receipt == ["existing"]
    result = _evaluate(truth, predictions, sample_ids=receipt)
    assert receipt == ["existing", "질문-1", "sample-1", "sample-2"]
    assert "sample_ids" not in result and "질문-1" not in json.dumps(result, ensure_ascii=False)
    assert result == _evaluate(truth, predictions)
