"""Independent checks on bilingual controlled replay and its scoring boundary."""

from dataclasses import replace
import json
import socket

import pytest

from scripts import evaluate_evidence_windows as audit


def test_bilingual_conditions_distinct_from_derived_samples():
    samples, labels = audit.cases()
    assert len(samples) == len(labels) == 144
    assert len(set(samples.values())) == len(samples)
    assert len({sample.question for sample in samples.values()}) == 8
    assert len({row.condition for row in labels.values()}) == 18
    for lang in ("en", "ko"):
        subset = [label for label in labels.values() if label.language == lang]
        assert len(subset) == 72
        assert sum(bool(label.expected) for label in subset) == 36
    for uid, sample in samples.items():
        assert sample.question.count('"') == 2
        assert all(text in sample.abstracts[i] for i, text in labels[uid].visible)


def test_scores_are_paired_without_external_calls_or_raw_records(monkeypatch):
    def no_network(*args, **kwargs):
        pytest.fail("unexpected network call")

    monkeypatch.setattr(socket.socket, "connect", no_network)
    inputs, labels = audit.cases()
    report = audit.evaluate(inputs, labels)
    assert report == audit.evaluate(*audit.cases())
    # Freeze example strings and judgments together, independently of the candidate policy.
    assert report["fixture_sha256"] == "4e9a2c6c0e7ae776018a307d33e5d0e1f1076d79a947c68d9a8487630d725820"
    assert report["derived_samples"] == sum(report["paired_correct_with_evidence"].values())
    assert report["language_renderings"] == 36
    assert report["scope"] == "synthetic_paired_window_regression_only"
    assert report["tampering"]["attempts"] == 4
    assert report["tampering"]["positive_control"] and report["tampering"]["accepted"] == 0
    for arm in report["policies"].values():
        totals = arm["totals"]
        assert totals["invalid_provenance"] == 0
        assert (
            totals["samples"]
            == totals["correct"] + totals["false_promotion"] + totals["over_abstention"] + totals["wrong_quote"]
        )
        assert totals["correct_with_evidence"] <= totals["correct"]
        assert totals["visible"] <= totals["visible_required"] == 128
        assert arm["groups"]["ko"]["samples"] == arm["groups"]["en"]["samples"] == 72
    # Reference totals checked against the original released functions on these fixtures.
    old = report["policies"]["prefix_500"]["totals"]
    assert old["correct"] == 56 and old["correct_with_evidence"] == 48
    assert old["false_promotion"] == 56 and old["over_abstention"] == 28
    current = report["policies"]["query_window"]["groups"]
    for family in ("late", "deep", "straddle", "unicode", "unrelated_negative", "not_only"):
        assert current[family]["correct_with_evidence"] == current[family]["samples"]
    for family in ("negated", "late_negative", "no_evidence", "cross_paper_conflict", "boundary"):
        assert current[family]["false_promotion"] == 0
        assert current[family]["visible"] == current[family]["visible_required"]
    encoded = json.dumps(report, ensure_ascii=False)
    assert "BirchSet" not in encoded and "누리셋" not in encoded and "10.9999" not in encoded


def test_selector_does_not_see_labels_or_claim_stance():
    examples, labels = audit.cases()
    query = 'Find reports on "BirchSet".'
    text = ["No gain for BirchSet.", "A gain for BirchSetPlus."]
    assert audit._proposal(query, text) == [{"index": i, "quote": t} for i, t in enumerate(text)]
    uid = next(iter(examples))
    label, sample = labels[uid], examples[uid]
    prediction = audit._legacy(sample)
    assert audit._judge(sample, label, prediction, offsets=False)["correct"]
    altered = replace(label, expected=None)
    assert audit._judge(sample, altered, prediction, offsets=False)["false_promotion"]
    assert prediction == audit._legacy(sample)


def test_empty_retrieval_does_not_pass_counterevidence_preservation():
    inputs, labels = audit.cases()
    uid = next(k for k, label in labels.items() if label.condition == "late_negative")
    sample, label = inputs[uid], labels[uid]
    score = audit._judge(sample, label, ([], []), offsets=True)
    assert score["correct"] and not score["correct_with_evidence"]
    sentence = label.visible[0][1]
    start = sample.abstracts[0].index(sentence)
    source = {
        "paper_key": "doi:10.9999/window-0",
        "location": "abstract",
        "excerpt": sentence,
        "start": start,
        "end": start + len(sentence),
    }
    score = audit._judge(sample, label, ([source], []), offsets=True)
    assert score["visible"] and score["correct_with_evidence"]
    score = audit._judge(
        sample, label, ([source], [{"paper_key": source["paper_key"], "quote": sentence}]), offsets=True
    )
    assert score["false_promotion"] and not score["correct_with_evidence"]


@pytest.mark.parametrize("damage", ["utf16_offset", "invented", "other_source", "not_abstract"])
def test_corrupt_location_or_quote_cannot_receive_credit(damage):
    inputs, labels = audit.cases()
    uid = next(k for k, label in labels.items() if label.condition == "unicode" and label.language == "ko")
    sample, label = inputs[uid], labels[uid]
    sentence = label.expected[1]
    start = sample.abstracts[0].index(sentence)
    ev = {
        "paper_key": "doi:10.9999/window-0",
        "location": "abstract",
        "excerpt": sentence,
        "start": start,
        "end": start + len(sentence),
    }
    answer = {"paper_key": ev["paper_key"], "quote": sentence}
    assert audit._judge(sample, label, ([ev], [answer]), offsets=True)["correct_with_evidence"]
    if damage == "utf16_offset":
        ev["start"] += 1
    elif damage == "invented":
        answer["quote"] = "An invented sentence."
    elif damage == "other_source":
        answer["paper_key"] = "doi:10.9999/window-1"
    else:
        ev["location"] = "title"
    score = audit._judge(sample, label, ([ev], [answer]), offsets=True)
    assert score["invalid_provenance"] and not score["correct"]


def test_label_and_input_populations_must_match():
    inputs, labels = audit.cases()
    labels.popitem()
    with pytest.raises(ValueError, match="Missing"):
        audit.evaluate(inputs, labels)
