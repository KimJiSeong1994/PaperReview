"""The four policy arms replay the same public sample. No live model or provider."""

from copy import deepcopy
import json
import socket

import pytest

from scripts import evaluate_graph_policy as replay


def test_offline_paired_counts_replay_deterministically(monkeypatch):
    def no_network(*args, **kwargs):
        pytest.fail("unexpected network call")

    monkeypatch.setattr(socket.socket, "connect", no_network)
    fixture, labels = replay.example()
    before = deepcopy(fixture)
    report = replay.evaluate(fixture, labels)
    assert report == replay.evaluate(fixture, labels)
    assert fixture == before
    assert report["scope"] == "offline_scripted_behavior_only"
    n = len(labels)
    assert set(report["arms"]) == set("ABCD")
    for arm, totals in report["arms"].items():
        assert totals["samples"] == n
        assert totals["answered"] + totals["abstained"] + totals["failed"] == n
        assert totals["failed"] == 1 and totals["false_answers"] == 0
        assert totals["recoveries"] == int(arm == "D")
        assert totals["with_evidence"] >= totals["answered"]
        assert totals["candidates"] <= n * (replay.gr.MAX_SEEDS + replay.gr.MAX_ADDITIONS)
        assert totals["retrieval_calls"] <= n * replay.gr.MAX_TURNS
        assert (totals["planner_calls"] > 0) == (arm in "CD")
        assert (totals["graph_calls"] > 0) == (arm in "BD")
    for pair in report["paired"].values():
        assert pair["wins"] + pair["losses"] + pair["ties"] == n
    assert report["arms"]["D"]["stops"]["repeat"] == 1
    assert report["arms"]["D"]["abstained"] >= 2
    assert report["paired"]["D-B"]["wins"] > 0
    assert report["paired"]["D-C"]["wins"] > 0
    assert "10.5555" not in json.dumps(report)


def test_labels_change_scores_only():
    fixture, labels = replay.example()
    first = replay.evaluate(fixture, labels)
    labels[0]["expected"] = []
    second = replay.evaluate(fixture, labels)
    for arm in "ABCD":
        x, y = first["arms"][arm], second["arms"][arm]
        assert x["correct"] == y["correct"] + 1
        for key in ("retrieval_calls", "planner_calls", "candidates", "answered", "stops"):
            assert x[key] == y[key]


@pytest.mark.parametrize(
    "problem", ["missing", "extra", "duplicate", "repeated_question", "answer_leak", "capture"]
)
def test_bad_sample_never_silently_changes_denominators(problem):
    fixture, labels = replay.example()
    cases = fixture["cases"]
    if problem == "missing":
        labels.pop()
    elif problem == "extra":
        labels.append({"id": "unexpected", "expected": []})
    elif problem == "duplicate":
        labels.append(labels[0])
    elif problem == "repeated_question":
        cases[1]["query"] = "   " + cases[0]["query"].upper() + "  "
    elif problem == "answer_leak":
        cases[1]["expected"] = labels[1]["expected"]
    else:
        del cases[0]["text"][cases[0]["query"]]
    with pytest.raises(ValueError):
        replay.evaluate(fixture, labels)


def test_tampered_passage_is_scored_as_unbacked(monkeypatch):
    fixture, labels = replay.example()
    fixture["cases"] = fixture["cases"][:1]
    monkeypatch.setattr(
        replay.gr,
        "select_passages",
        lambda *args: [{"paper_key": "doi:10.5555/seed", "quote": "fabricated evidence"}],
    )
    report = replay.evaluate(fixture, labels[:1])
    for result in report["arms"].values():
        assert result["correct"] == 0 and result["unbacked"] == 1


def test_shared_candidate_and_evidence_caps():
    fixture, labels = replay.example()
    fixture["cases"] = fixture["cases"][:1]
    case = fixture["cases"][0]
    rogue = []
    for i in range(25):
        name = f"irrelevant-{i}"
        fixture["documents"][name] = {
            "doi": f"10.5555/extra-{i}",
            "title": name,
            "abstract": "A duplicate result.",
        }
        rogue.append(name)
    case["text"][case["query"]] = rogue + ["seed"]
    report = replay.evaluate(fixture, labels[:1])
    for result in report["arms"].values():
        assert result["candidates"] == replay.gr.MAX_SEEDS
        assert result["correct"] == 0
        # The exact phrase occurs only in the discarded seed.
        assert result["evidence_items"] == 0
    for name in rogue:
        fixture["documents"][name]["abstract"] = "This pilot dataset is a distractor."
    for result in replay.evaluate(fixture, labels[:1])["arms"].values():
        assert result["evidence_items"] == replay.gr.MAX_EVIDENCE
        assert result["correct"] == 0


def test_cli_accepts_separated_inputs(tmp_path, monkeypatch, capsys):
    import sys

    fixture, labels = replay.example()
    paths = [tmp_path / name for name in ("fixture.json", "labels.json")]
    for path, data in zip(paths, (fixture, labels), strict=True):
        path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["replay", "--fixture", str(paths[0]), "--labels", str(paths[1])])
    replay.main()
    result = json.loads(capsys.readouterr().out)
    assert result["samples"] == len(labels)
    assert result["arms"]["D"]["correct_abstentions"] == 3
    assert result["arms"]["D"]["correct"] == 8
