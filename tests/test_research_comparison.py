"""Synthetic gate and arithmetic examples shared with agentComparison.test.ts."""
import json
from pathlib import Path

import pytest

from app.assistant.research_comparison import inspect_pair

_DATA = json.loads((Path(__file__).parents[1] / "web-ui/src/test/fixtures/agentComparison.json").read_text())
_CASES = [(group, case) for group in ("allowed", "held", "dirty") for case in _DATA[group]]


def _card(arm, overrides, column="Recall"):
    changes = overrides.copy()
    key = changes.pop("cardKey", arm)
    session = changes.pop("session", "review1")
    kind = changes.pop("kind", "review")
    removed = changes.pop("removed", False)
    conditions = {**_DATA["controls"], **changes.pop("conditions", {})}
    passage = {
        "key": key, "type": "table_cell", "verification_status": "verified", "conditions": conditions,
        "row": arm, "column": column, "value": "72.50%" if arm == "A" else "74.25%",
        "table": "Table A", "paper_id": "paper", "page": 10, **changes,
    }
    passage.setdefault("text", " | ".join(passage[k] for k in ("row", "column", "value")))
    return {"id": session, "key": key, "kind": kind, "title": "Ex", "note": "",
            "passage": None if removed else passage}


@pytest.mark.parametrize("group,case", _CASES, ids=[f"{g}-{c['name']}" for g, c in _CASES])
def test_pair_contract(group, case):
    result = inspect_pair(_card("A", case["a"], case.get("column", "Recall")),
                          _card("B", case["b"], case.get("column", "Recall")))
    assert result["status"] == ("conditional" if group == "allowed" else "hold")
    assert result["reason"] == case.get("reason", "")
    assert result["verified"] is (group != "dirty")
    assert result["delta"] == case.get("delta")
    assert result["relative"] == case.get("relative")
    assert "amounts" not in result
    if group == "allowed":
        assert result["metric"] == case["column"]
        assert result["unit"] == case["unit"]
        assert all(r["status"] == "match" for r in result["controlRows"])
    if group == "dirty":
        assert result["baseline" if case["a"] else "candidate"] == "—"
        assert ("72.50" if case["a"] else "74.25") not in json.dumps(result)


def test_unusable_controls_ignore_unexpected_metadata():
    base, other = _card("A", {}), _card("B", {})
    other["passage"]["conditions"] = {"dataset": [], "model": 8, "split": "알 수 없음", "ignored": "secret"}
    result = inspect_pair(base, other)
    assert result["status"] == "hold"
    assert result["reason"] == "데이터셋, 데이터 분할, 모델, 예산, 평가 절차 미확인"
    assert "secret" not in json.dumps(result)
    assert all(r["right"] == "—" for r in result["controlRows"][2:])


def test_label_conflict_reports_both_sides_without_raw_values():
    result = inspect_pair(_card("A", {"row": "A 70B"}), _card("B", {"row": "B 70B"}))
    assert result["controlRows"][-1] == {
        "key": "scale", "label": "모델 크기", "left": "조건 8B", "right": "행 70B", "status": "mismatch",
    }
    assert result["delta"] is result["relative"] is None
