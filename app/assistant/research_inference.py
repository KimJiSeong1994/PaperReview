"""Paired top-1 inference for one pre-specified comparison on independent queries.

Treat the pair as the sampling unit. A candidate-only success contributes +1,
a baseline-only success -1 and agreement 0. McNemar tests equal marginal
accuracy, not the requested minimum gain. The interval addresses that gain.
No interval here establishes an end-to-end latency guarantee.
"""
from __future__ import annotations

import math
from fractions import Fraction

from .research_replay import _SCALE, _scaled

_METHOD = "짝지은 정확도 차이 95% 보수 구간 · Clopper–Pearson 97.5% 두 구간의 Bonferroni 결합"


def _inference(wins: int, losses: int, count: int) -> tuple[float, float, float]:
    """Simultaneous marginal intervals do not require wins and losses to be independent.

    Each marginal count is binomial under independent, identically distributed
    query pairs. Bonferroni bounds the probability that either 97.5% interval
    misses its parameter by 5%. Subtract opposite endpoints and round outward.
    """
    from scipy.stats import binomtest

    win = binomtest(wins, count).proportion_ci(confidence_level=0.975, method="exact")
    loss = binomtest(losses, count).proportion_ci(confidence_level=0.975, method="exact")
    low = max(-100.0, math.floor((win.low - loss.high) * 1e10) / 1e8)
    high = min(100.0, math.ceil((win.high - loss.low) * 1e10) / 1e8)
    discordant = wins + losses
    p = binomtest(wins, discordant, 0.5, alternative="two-sided").pvalue if discordant else 1.0
    # An exact test with a finite sample never has probability zero, even on underflow.
    return low, high, max(float(p), math.nextafter(0.0, 1.0))


def _p95(values: list[float] | None, count: int) -> float | None:
    if values is None:
        return None
    if (not isinstance(values, list) or len(values) != count
            or any(type(v) not in (int, float) or not 0 <= v < math.inf for v in values)):
        raise ValueError("기준과 후보의 지연 시간은 문항별로 유효한 음이 아닌 숫자여야 합니다.")
    try:
        return float(sorted(values)[(95 * count - 1) // 100])
    except OverflowError:
        raise ValueError("지연 시간의 수치 범위를 확인하세요.") from None


def _hypothesis(wins, losses, both_wrong, latency, verdict, gain, limit):
    """Describe a new test, never modify a benchmark or schedule a follow-up."""
    control = "새 검증 문항에서 문서 판본과 정답 기준을 고정하고 두 방식의 실행 순서를 교차합니다."
    if latency == "over":
        question = ("재정렬 대상을 줄이면 관측한 정확도 개선을 유지하면서 검색 p95를 낮출 수 있을까요?"
                    if wins > losses else "재정렬 대상을 줄이면 기준보다 정답 수를 늘리면서 검색 p95 한도를 지킬 수 있을까요?")
        change = "분류 임계값만 높여 재정렬하는 문항의 비율을 줄입니다."
    elif latency == "unknown":
        question = "같은 입력에 두 방식을 번갈아 실행했을 때 후보의 정확도와 지연 조건을 함께 충족할까요?"
        change = "두 경로의 시작과 종료 지점을 통일하고 요청 시간을 빠짐없이 측정합니다."
    elif wins + losses == 0:
        if both_wrong:
            question = "두 방식이 모두 놓친 유형에서 검색 문서에 제목을 강조하면 첫 결과의 정확도가 높아질까요?"
            change = "공통 오답과 유사한 새 문항을 모아 문서 제목의 가중치만 바꿉니다."
        else:
            question = "두 방식이 모두 맞힌 쉬운 문항보다 유사한 문서가 많은 문항에서 정확도 차이가 드러날까요?"
            change = "새 표본에 같은 용어를 쓰는 유사 문서가 많은 질문을 포함합니다."
    elif losses >= wins:
        question = f"기준만 맞힌 {losses}건과 유사한 질문에서 기준 결과를 유지하면 후보의 손실이 줄어들까요?"
        change = "기준 방식의 상위 문서 간 점수 차이가 큰 질문은 기준 결과를 유지하는 규칙을 검증합니다."
    elif verdict == "supported":
        question = f"후보만 맞힌 {wins}건의 이점이 다른 시기에 수집한 질문에서도 재현될까요?"
        change = "검색 설정을 유지하고 검증 질문의 수집 기간만 바꿉니다."
    else:
        question = f"후보 단독 정답 {wins}건과 기준 단독 정답 {losses}건의 차이가 새 표본에서도 유지될까요?"
        change = "질문 유형별 비율을 고정하고 독립된 검증 표본을 늘려 재측정합니다."
    return {
        "question": question, "change": change, "control": control,
        "falsifier": f"정확도 차이의 95% 구간 하한이 {gain}%p에 미치지 못하거나 p95 증가가 {limit}%를 넘으면 채택을 보류합니다.",
    }


def analyze_pairs(outcomes: list[tuple[bool, bool]], *, minimum_gain: str,
                  baseline_ms: list[float] | None = None, candidate_ms: list[float] | None = None,
                  max_latency_increase: str = "10") -> dict:
    """Return aggregate statistics only. Each outcome is (baseline correct, candidate correct)."""
    if (not isinstance(outcomes, list) or not outcomes
            or any(not isinstance(row, (tuple, list)) or len(row) != 2
                   or any(type(x) is not bool for x in row) for row in outcomes)):
        raise ValueError("문항마다 기준과 후보의 정오를 한 쌍으로 입력하세요.")
    gain = _scaled(minimum_gain, "최소 개선 폭")
    limit = _scaled(max_latency_increase, "지연 시간 증가 한도")
    if gain > 100 * _SCALE:
        raise ValueError("최소 개선 폭은 0~100%p 이내여야 합니다.")

    count = len(outcomes)
    baseline = sum(a for a, _ in outcomes)
    candidate = sum(b for _, b in outcomes)
    both = sum(a and b for a, b in outcomes)
    wins, losses = candidate - both, baseline - both
    wrong = count - wins - losses - both
    low, high, p = _inference(wins, losses, count)
    before = _p95(baseline_ms, count)
    after = _p95(candidate_ms, count)
    latency = "unknown"
    pct = None
    reasons = []
    if before and after is not None:
        # Decimal representations preserve exact threshold ties such as 0.1 -> 0.11 ms.
        change = (Fraction(str(after)) / Fraction(str(before)) - 1) * 100
        try:
            pct = float(change)
        except OverflowError:
            raise ValueError("지연 시간의 수치 범위를 확인하세요.") from None
        latency = "over" if change * _SCALE > limit else "within"
        if latency == "over":
            reasons.append("관측한 p95 응답 시간 증가율이 한도를 초과했습니다.")
        if count < 20:
            reasons.append("20문항 미만의 p95는 최댓값이므로 지연 시간 해석에 주의하세요.")
    else:
        reasons.append("두 경로의 지연 시간이 모두 필요하며 기준 p95는 0보다 커야 합니다.")

    delta = (wins - losses) * 100
    point_missed = delta * _SCALE < gain * count
    supported = low > 0 and Fraction(str(low)) * _SCALE >= gain and p < 0.05
    if wins + losses == 0:
        reasons.append("정오가 달라진 문항이 없어 정확도 개선을 확인할 수 없습니다.")
    elif point_missed:
        reasons.append("관측한 정확도 개선 폭이 목표에 미치지 못했습니다.")
    elif not supported:
        reasons.append("짝지은 문항의 차이와 신뢰구간으로 목표 개선을 뒷받침하기 어렵습니다.")

    if latency == "over" or (point_missed and wins + losses > 0):
        verdict = "missed"
    elif supported and latency == "within":
        verdict = "supported"
        reasons.append("정확도 차이의 95% 구간이 목표 개선을 지지하고 관측 p95가 한도 이내입니다.")
    else:
        verdict = "inconclusive"
    return {
        "count": count, "baseline_correct": baseline, "candidate_correct": candidate,
        "wins": wins, "losses": losses, "both_correct": both, "both_wrong": wrong,
        "delta_pp": delta / count, "ci_low_pp": low, "ci_high_pp": high, "p_value": p,
        "confidence_method": _METHOD, "baseline_p95_ms": before, "candidate_p95_ms": after,
        "latency_change_pct": pct, "verdict": verdict, "reasons": reasons,
        "hypothesis": _hypothesis(wins, losses, wrong, latency, verdict, minimum_gain, max_latency_increase),
    }
