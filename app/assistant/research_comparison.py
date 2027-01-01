"""Project table comparison on fresh, server-resolved evidence cards.

Keep the gate and display values aligned with projectEvidence.ts and experimentMath.ts.
Both implementations run the shared agentComparison.json cases.
"""
from __future__ import annotations

import re
from typing import NamedTuple

_CONTROLS = (
    ("dataset", "데이터셋"), ("split", "데이터 분할"), ("model", "모델"),
    ("budget", "예산"), ("protocol", "평가 절차"),
)
_UNKNOWN = {
    "", "unknown", "na", "none", "null", "unspecified", "notreported", "notavailable", "notapplicable",
    "notspecified", "notprovided", "tbd", "missing", "nr", "미상", "미확인", "불명", "미제공", "미기재",
    "미보고", "알수없음", "모름", "없음", "해당없음",
}
_UNIT = r"%p|%|ms/query|ms|s|GB|MB|tokens?"
_ALIASES = {"초": "s", "밀리초": "ms", "token": "tokens"}
_VALUE = re.compile(r"([+-]?[0-9]{1,15}(?:\.[0-9]{1,12})?)\s*(" + _UNIT + r")?")
_HEADER = re.compile(r"[\[(]\s*(" + _UNIT + r"|초|밀리초)\s*[\])]")
_MODEL_SCALE = re.compile(r"(?<![\d.])\d+(?:\.\d+)?[BM](?!\w)", re.ASCII)
_EMPTY = "—"


def _known(value) -> bool:
    return isinstance(value, str) and "".join(ch for ch in value.lower() if ch.isalnum()) not in _UNKNOWN


def _current(card: dict) -> dict | None:
    passage = card.get("passage")
    if isinstance(passage, dict) and card.get("key") and passage.get("key") == card["key"]:
        return passage
    return None


def _verified(card: dict, passage: dict | None) -> dict:
    if (passage and card.get("kind") == "review" and card.get("id")
            and passage.get("type") == "table_cell" and passage.get("verification_status") == "verified"
            and all(_known(passage.get(k)) for k in ("paper_id", "table", "value"))
            and all(passage.get(k) == "Null" or _known(passage.get(k)) for k in ("row", "column"))
            and passage.get("text") == " | ".join(passage[k] for k in ("row", "column", "value"))):
        return passage
    return {}


class _Scalar(NamedTuple):
    amount: int
    unit: str
    display: str


def _scalar(cell: dict) -> _Scalar | None:
    value = _VALUE.fullmatch(cell.get("value", ""))
    if not value:
        return None
    headers = [_ALIASES.get(u, u) for u in _HEADER.findall(cell["column"])]
    raw = value[2] or (headers[0] if headers else "")
    unit = _ALIASES.get(raw, raw)
    if not unit or len(headers) > 1 or (headers and headers[0] != unit):
        return None
    # The sign stays on the whole part, including for inputs such as -0.2%p.
    whole, _, fraction = value[1].partition(".")
    amount = int(whole + fraction.ljust(12, "0"))
    if (amount < 0 and unit != "%p") or (unit == "%" and amount > 100 * 10**12):
        return None
    return _Scalar(amount, unit, value[1] + unit)


def _signed(value: int, places: int) -> str:
    digits = str(abs(value)).zfill(places + 1)
    number = (digits[:-places] + "." + digits[-places:]).rstrip("0").rstrip(".")
    return ("+" if value > 0 else "-" if value < 0 else "") + number


def _relative(delta: int, baseline: _Scalar) -> str | None:
    if baseline.amount <= 0 or baseline.unit == "%p":
        return None
    hundredths = (abs(delta) * 10_000 + baseline.amount // 2) // baseline.amount
    if delta and not hundredths:
        return ("-" if delta < 0 else "+") + "0.01% 미만"
    return _signed(-hundredths if delta < 0 else hundredths, 2) + "%"


def _control(key: str, label: str, left, right) -> dict:
    def display(value):
        if key == "unit" or (key == "metric" and value == "Null"):
            return value or _EMPTY
        return value if _known(value) else _EMPTY

    a, b = display(left), display(right)
    status = "missing" if _EMPTY in (a, b) else "match" if a == b else "mismatch"
    return {"key": key, "label": label, "left": a, "right": b, "status": status}


def _conditions(a: dict, b: dict) -> list[dict]:
    def field(cell, key):
        controls = cell.get("conditions")
        return controls.get(key) if isinstance(controls, dict) else None

    rows = [_control(key, label, field(a, key), field(b, key)) for key, label in _CONTROLS]
    if not a or not b or any(row["key"] == "model" and row["status"] == "mismatch" for row in rows):
        return rows

    # Shared metadata must not hide a different model size in a table row.
    left, right = (_MODEL_SCALE.findall(cell["row"].upper()) for cell in (a, b))
    model = field(a, "model")
    declared = _MODEL_SCALE.findall(model.upper()) if isinstance(model, str) else []
    if left != right:
        first, second = ", ".join(left) or _EMPTY, ", ".join(right) or _EMPTY
    elif declared and any(scale not in declared for scale in left):
        first, second = "조건 " + ", ".join(declared), "행 " + ", ".join(left)
    else:
        return rows
    rows.append({"key": "scale", "label": "모델 크기", "left": first, "right": second, "status": "mismatch"})
    return rows


def inspect_pair(base: dict, candidate: dict) -> dict:
    """Return the same public fields as analyzePair, without unverified values or raw amounts."""
    first, second = _current(base), _current(candidate)
    a, b = _verified(base, first), _verified(candidate, second)
    left, right = _scalar(a), _scalar(b)
    metric = _control("metric", "평가 지표", a.get("column"), b.get("column"))
    unit = _control("unit", "단위", left and left.unit, right and right.unit)
    controls = _conditions(a, b)
    result = {
        "verified": bool(a and b),
        "baseline": left.display if left else _EMPTY,
        "candidate": right.display if right else _EMPTY,
        "metric": metric["left"] if metric["status"] == "match" else "",
        "unit": unit["left"] if unit["status"] == "match" else "",
        "controlRows": [metric, unit, *controls],
    }

    def hold(reason):
        return {**result, "status": "hold", "reason": reason, "delta": None, "relative": None}

    if first is None or second is None:
        return hold("자료 변경·삭제 또는 보관 만료")
    if not a or not b:
        return hold("원문 표의 행·열 대조 필요")
    if base["id"] != candidate["id"] or any(a.get(k) != b.get(k) for k in ("paper_id", "table", "page")):
        return hold("서로 다른 리뷰·논문 또는 표")
    if a["column"] != b["column"]:
        return hold("평가 지표 불일치")
    if a["row"].strip() == b["row"].strip() or base["key"] == candidate["key"]:
        return hold("같은 행 또는 같은 근거")
    issues = []
    for status, suffix in (("missing", "미확인"), ("mismatch", "불일치")):
        labels = [r["label"] for r in controls if r["status"] == status]
        if labels:
            issues.append(", ".join(labels) + " " + suffix)
    if issues:
        return hold(" · ".join(issues))
    if not left or not right:
        return hold("단일 수치와 명시된 단위 확인 필요")
    if left.unit != right.unit:
        return hold("단위 불일치")
    delta = right.amount - left.amount
    return {
        **result, "status": "conditional", "reason": "",
        "delta": _signed(delta, 12) + ("%p" if left.unit == "%" else left.unit),
        "relative": _relative(delta, left),
    }
