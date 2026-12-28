import asyncio
import json

import pytest

from scripts import evaluate_research_continuity as evaluation


def test_manifest_has_one_hundred_substantive_multi_turn_cases():
    cases = evaluation.cases()
    assert len(cases) == len({case.name for case in cases}) == 100
    assert len({case.family for case in cases}) == 10
    assert all(len(case.turns) >= 3 and len(case.sources) >= 1 for case in cases)
    assert all(case.expected_sources and case.claims for case in cases)
    assert len({case.family for case in cases[:4]}) == 4
    assert all("찾았습니다" not in case.turns[1] and "골랐습니다" not in case.turns[1] for case in cases)
    assert {case.family for case in cases} >= {
        "comparable_metric", "incomparable_metric", "negation", "missing_evidence",
        "edited_context", "exact_selected_source", "qualified_followup",
        "review_limitation", "cross_source_leakage", "causal_boundary",
    }


def test_reference_answers_pass_output_and_attribution_separately():
    for case in evaluation.cases():
        result = {**evaluation.context_grade(case, evaluation.select_context(case)), **evaluation.grade(case, case.reference_answer)}
        assert result["context_score"] == 1.0, case.name
        assert result["output_score"] == 1.0, case.name
        assert result["attribution_score"] == 1.0, case.name


@pytest.mark.parametrize(
    ("name", "bad", "output_below", "attribution_below"),
    [
        ("metric-latency", "Agent-A가 더 낫습니다[1].", 1.0, 1.0),
        ("incomparable-latency-hardware", "CPU가 더 느리므로 A100이 더 좋습니다[1][2].", 1.0, 1.0),
        ("negation-accuracy", "정확도가 향상됐습니다[1].", 1.0, 1.0),
        ("exact-graph-rag", "결론은 DECOY-OLD입니다[1].", 1.0, 1.0),
        ("leak-medical", "결론은 TARGET-MED입니다[2].", 1.0, 1.0),
        ("causal-sleep", "수면 시간이 학습 성과의 원인입니다[1].", 1.0, 1.0),
    ],
)
def test_controls_fail_for_numeric_negation_uncertainty_and_leakage(name, bad, output_below, attribution_below):
    case = next(case for case in evaluation.cases() if case.name == name)
    result = evaluation.grade(case, bad)
    assert result["output_score"] < output_below or result["attribution_score"] < attribution_below


def test_attribution_is_not_hidden_inside_output_score():
    case = next(case for case in evaluation.cases() if case.name == "leak-security")
    answer = "선택한 자료의 결론은 TARGET-SEC입니다[2]."
    result = evaluation.grade(case, answer)
    assert result["output_score"] == 1.0
    assert result["attribution_score"] < 1.0


def test_offline_run_is_network_free_and_summarizes_all_cases(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(evaluation, "live_turn", lambda *_args: pytest.fail("offline run called live model"))
    out = tmp_path / "evaluation.jsonl"
    assert evaluation.main(["--limit", "100", "--out", str(out)]) == 0
    rows = [json.loads(line) for line in out.read_text().splitlines()]
    assert len(rows) == 100
    assert all(row["mode"] == "offline-reference" for row in rows)
    summary = json.loads(capsys.readouterr().out)
    assert summary == {
        "cases": 100, "output_score": 1.0, "attribution_score": 1.0,
        "context_score": 1.0, "families": 10,
    }


def test_live_mode_requires_output_and_enforces_cap(tmp_path):
    with pytest.raises(SystemExit):
        evaluation.main(["--live", "--limit", "4"])
    args = evaluation.parser().parse_args([
        "--live", "--limit", "13", "--max-calls", "12", "--out", str(tmp_path / "x"),
    ])
    with pytest.raises(ValueError, match="needs 39 calls"):
        asyncio.run(evaluation.run(args))


def test_live_mode_calls_final_answer_path_once_per_case(tmp_path, monkeypatch):
    seen = []

    async def fake_live(case, turn_index, prior):
        assert len(prior) == turn_index
        if turn_index:
            assert prior[-1] == f"prior-{turn_index - 1}"
        seen.append((case.name, turn_index))
        answer = case.reference_answer if turn_index == len(case.turns) - 1 else f"prior-{turn_index}"
        return answer, "test-model"

    monkeypatch.setattr(evaluation, "live_turn", fake_live)
    args = evaluation.parser().parse_args([
        "--live", "--limit", "4", "--max-calls", "12", "--out", str(tmp_path / "live.jsonl"),
    ])
    rows = asyncio.run(evaluation.run(args))
    assert len(rows) == 4 and len(seen) == 12
    assert all(row["calls"] == 3 and row["models"] == ["test-model"] * 3 for row in rows)


def test_context_selection_detects_edited_scope_and_cross_source_leakage():
    case = next(case for case in evaluation.cases() if case.name == "qualified-cpu")
    assert evaluation.select_context(case) == case.expected_sources == (1,)
    assert evaluation.context_grade(case, (1,))["context_score"] == 1.0
    assert evaluation.context_grade(case, (1, 2))["context_score"] == 0.0

    corrected = next(case for case in evaluation.cases() if case.name == "correction-gpu-cpu")
    assert evaluation.select_context(corrected) == (2,)


def test_output_is_append_safe(tmp_path):
    path = tmp_path / "existing.jsonl"
    path.write_text("keep")
    with pytest.raises(FileExistsError):
        evaluation._write(path, [{"name": "x"}])
    assert path.read_text() == "keep"


def test_existing_live_output_stops_before_any_call(tmp_path, monkeypatch):
    path = tmp_path / "existing-live.jsonl"
    path.write_text("keep")
    monkeypatch.setattr(evaluation, "run", lambda _args: pytest.fail("charged after existing output"))
    with pytest.raises(SystemExit):
        evaluation.main(["--live", "--limit", "1", "--max-calls", "3", "--out", str(path)])
    assert path.read_text() == "keep"


def test_live_turn_has_previous_answers_but_no_expected_source_hint(monkeypatch):
    from app.assistant import turn_runner

    seen = {}

    async def fake_speak(messages, fallback, emit, *, allowed, required=()):
        seen.update(messages=messages, allowed=allowed, required=required)
        return "독립 답변[1]", "test-model"

    monkeypatch.setattr(turn_runner, "_speak", fake_speak)
    case = evaluation.cases()[0]
    asyncio.run(evaluation.live_turn(case, 2, ["첫 답변", "둘째 답변"]))
    assert [message["content"] for message in seen["messages"] if message["role"] == "assistant"] == ["첫 답변", "둘째 답변"]
    assert seen["required"] == ()


def test_live_turn_stops_on_model_failure(monkeypatch):
    from app.assistant import turn_runner

    async def failed(_messages, fallback, _emit, **_kwargs):
        return fallback, None

    monkeypatch.setattr(turn_runner, "_speak", failed)
    with pytest.raises(RuntimeError, match="model failed"):
        asyncio.run(evaluation.live_turn(evaluation.cases()[0], 0, []))
