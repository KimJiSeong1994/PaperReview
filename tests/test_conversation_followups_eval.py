from __future__ import annotations

import json
from pathlib import Path

import pytest

from scripts.evaluate_conversation_followups import evaluate_cases


FIXTURE = Path("data/eval/conversation_followups.json")
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_fixture_ids_are_unique() -> None:
    ids = [case["id"] for case in CASES]
    assert len(ids) == len(set(ids))


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_followup_fixture_has_the_evaluator_contract(case: dict[str, object]) -> None:
    assert set(case) == {"id", "description", "papers", "history", "message", "expected"}
    assert isinstance(case["message"], str) and case["message"].strip()
    assert isinstance(case["papers"], list) and case["papers"]
    assert all(isinstance(paper.get("title"), str) and paper["title"] for paper in case["papers"])
    expected = case["expected"]
    assert expected["action"] in {"answer", "clarify", "search", "answer_from_bookmarks", None}
    assert all(isinstance(ref, int) and ref > 0 for ref in expected["refs"])


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_followup_context_case(case: dict[str, object]) -> None:
    [result] = evaluate_cases([case])
    assert result["id"] == case["id"]
    assert result["passed"], (
        f"{case['description']}: expected {case['expected']}, "
        f"got action={result['actual_action']!r}, refs={result['actual_refs']!r}"
    )
