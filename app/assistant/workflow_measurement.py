"""Arithmetic on the saved notebook, without exposing rows or treating them as statistical evidence."""
from __future__ import annotations

from .research_comparison import _signed
from .research_replay import _SCALE, _scaled

_UNITS = ("%", "%p", "score", "ms", "ms/query", "s", "GB", "MB", "tokens")


def _amount(value, unit):
    if not isinstance(value, str):
        raise ValueError
    negative = value.startswith("-")
    if value.startswith("-+"):
        raise ValueError
    amount = _scaled(value.removeprefix("-"), "측정값")
    if negative:
        amount = -amount
    if (amount < 0 and unit not in ("%p", "score")) or (unit == "%" and amount > 100 * _SCALE):
        raise ValueError
    return amount


def _mean(total, count, unit, *, signed=False):
    # Round magnitude half away from zero, matching the browser's exact decimal scale.
    magnitude, remainder = divmod(abs(total), count)
    magnitude += remainder * 2 >= count
    text = _signed(-magnitude if total < 0 else magnitude, 12)
    if not signed:
        text = text.removeprefix("+")
    return ("≈ " if remainder else "") + text + ("점" if unit == "score" else unit)


def _label(value):
    return value.strip() if isinstance(value, str) else ""


def measure_experiment(book: dict) -> dict:
    """Read only complete pairs. A verdict concerns the arithmetic target alone."""
    result = {
        "status": "pending", "completed": 0, "planned": 0,
        "baseline_mean": None, "candidate_mean": None, "delta": None,
        "improved": 0, "declined": 0, "tied": 0,
        "reason": "실험 설계와 계획한 반복 횟수를 확인하세요.",
    }
    exp = book.get("experiment")
    if not isinstance(exp, dict):
        return result
    planned = exp.get("repetitions")
    if type(planned) is not int or not 1 <= planned <= 30:
        return result
    result["planned"] = planned
    baseline = _label(book.get("baseline"))
    candidate = _label(exp.get("candidate"))
    unit, direction = exp.get("unit"), exp.get("direction")
    if not baseline or not candidate or baseline == candidate or not _label(exp.get("metric")) or unit not in _UNITS:
        return {**result, "reason": "서로 다른 기준과 후보 이름, 측정 지표와 단위를 지정하세요."}
    rows = exp.get("runs", [])
    if not isinstance(rows, list) or len(rows) > planned:
        return result

    pairs = []
    try:
        for row in rows:
            if not isinstance(row, dict):
                raise ValueError
            a, b = row.get("baseline", ""), row.get("candidate", "")
            left = _amount(a, unit) if a != "" else None
            right = _amount(b, unit) if b != "" else None
            if left is not None and right is not None:
                pairs.append((left, right))
    except ValueError:
        return {**result, "reason": "측정값의 숫자 형식과 단위별 허용 범위를 확인하세요."}

    completed = len(pairs)
    delta = sum(b - a for a, b in pairs)
    if completed:
        result.update(
            completed=completed,
            baseline_mean=_mean(sum(a for a, _ in pairs), completed, unit),
            candidate_mean=_mean(sum(b for _, b in pairs), completed, unit),
            delta=_mean(delta, completed, "%p" if unit == "%" else unit, signed=True),
            tied=sum(a == b for a, b in pairs),
        )
    if direction not in ("higher", "lower"):
        return {**result, "reason": "지표가 높을수록 좋은지 낮을수록 좋은지 정하세요."}
    sign = 1 if direction == "higher" else -1
    result["improved"] = sum((b - a) * sign > 0 for a, b in pairs)
    result["declined"] = sum((b - a) * sign < 0 for a, b in pairs)
    if not _label(book.get("controls")):
        return {**result, "reason": "실험 설계에 동일하게 유지할 통제 조건을 기록한 뒤 비교하세요."}
    try:
        minimum = _scaled(exp.get("minimum_gain", ""), "최소 개선 폭")
        if unit == "%" and minimum > 100 * _SCALE:
            raise ValueError
    except ValueError:
        return {**result, "reason": "지표와 단위에 맞는 최소 개선 폭을 지정하세요."}
    if completed != planned:
        return {**result, "reason": "계획한 모든 회차에 기준과 후보 측정값을 짝지어 입력하세요."}

    # Never compare rounded means or subtract their displayed strings.
    met = sign * delta >= minimum * completed
    result["status"] = "met" if met else "missed"
    result["reason"] = ("평균 차이가 수치 목표를 충족했습니다." if met else "평균 차이가 수치 목표에 미치지 못했습니다.")
    return result
