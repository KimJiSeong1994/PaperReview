"""Bounded exploration policy. Only the evaluator has access to a partition's observations."""
from __future__ import annotations

from .research_search import next_threshold, score_threshold

STOP_REASONS = {
    "candidates": "승인한 후보 수에 도달했습니다.",
    "exhausted": "승인한 임계값을 모두 평가했습니다.",
    "budget": "최종 확인에 필요한 평가량을 남기고 탐색을 마쳤습니다.",
    "patience": "연속 미개선 한도에 도달했습니다.",
}


def _search_end(d):
    p, m = d["program"], d["manifest"]
    if len(d["trials"]) >= len(p["thresholds"]):
        return "exhausted"
    if len(d["trials"]) >= p["max_candidates"]:
        return "candidates"
    if d["non_improvements"] >= p["patience"]:
        return "patience"
    if d["evaluated_rows"] + m["explore_count"] + m["confirm_count"] > p["max_evaluations"]:
        return "budget"
    return ""


def validate_progress(d):
    """A recovered run can open the independent partition only after a real selection."""
    trials = d["trials"]
    if (d["confirmation"] is not None or d["evaluated_rows"] != len(trials) * d["manifest"]["explore_count"]
            or len(trials) > d["program"]["max_candidates"]):
        raise ValueError("inconsistent search progress")
    best = None
    for trial in trials:
        if trial["kept"]:
            if (trial["verdict"] != "met" or trial["candidate_correct"] <= trial["baseline_correct"]
                    or (best and trial["candidate_correct"] <= best["candidate_correct"])):
                raise ValueError("invalid best candidate")
            best = trial
    if d["best_threshold"] != (best["threshold"] if best else None):
        raise ValueError("unverified selection")
    if d["phase"] == "confirm" and (not best or not _search_end(d)):
        raise ValueError("premature confirmation")


def step(details, observations):
    """Evaluate one candidate or the one locked finalist, never both in the same step."""
    p = details["program"]
    phase = details["phase"]
    expected = details["manifest"][phase + "_count"]
    if len(observations) != expected or details["evaluated_rows"] + expected > p["max_evaluations"]:
        raise ValueError("invalid observation budget")
    if phase == "confirm":
        if not details["best_threshold"] or details["confirmation"] is not None:
            raise ValueError("unlocked or repeated confirmation")
        result = score_threshold(observations, details["best_threshold"], p)
        details["evaluated_rows"] += expected
        details["confirmation"] = result
        details["reason"] = ("별도 표본에서도 수치 기준을 충족했습니다. 실제 지연 시간은 별도 측정이 필요합니다."
                             if result["verdict"] == "met" else "별도 표본에서 목표를 충족하지 못했습니다. 채택을 보류하세요.")
        return "completed"

    trials = details["trials"]
    choice = next_threshold(p, trials)
    if phase != "explore" or not choice or _search_end(details):
        raise ValueError("invalid candidate")
    threshold, rationale = choice
    if any(row["threshold"] == threshold for row in trials):
        raise ValueError("repeated candidate")
    result = score_threshold(observations, threshold, p)
    # All candidates run on exactly the same rows. Count correct answers to avoid rounded ties.
    previous_best = max((t["candidate_correct"] for t in trials if t["kept"]), default=result["baseline_correct"])
    kept = result["verdict"] == "met" and result["candidate_correct"] > previous_best
    if kept:
        details["best_threshold"] = threshold
    details["non_improvements"] = 0 if kept else details["non_improvements"] + 1
    details["evaluated_rows"] += expected
    trials.append({**result, "rationale": rationale, "kept": kept})
    end = _search_end(details)
    if end:
        details["search_end"] = STOP_REASONS[end]
        if not details["best_threshold"]:
            details["reason"] = "기준을 개선하면서 제한 조건을 지킨 후보가 없어 최종 확인을 생략했습니다."
            return "completed"
        details["phase"] = "confirm"
    return "running"


def result_decision(d, run_id):
    p, m = d["program"], d["manifest"]
    final = d["confirmation"]
    text = [p["title"], f"오프라인 경로 탐색 · 후보 {len(d['trials'])}개 · 평가 {d['evaluated_rows']}건"]
    if final:
        text.append(f"확인 표본 {final['count']}건 · 임계값 {final['threshold']} · 정확도 {final['delta']} · "
                    f"Null {final['null_delta']} · 추정 p95 {final['latency_change']}")
    text.extend([d["reason"], "실행 ID · " + run_id])
    return {
        "status": "experiment_result", "evidence": [], "text": "\n".join(text),
        "plan": {
            "hypothesis": f"{p['candidate']} 경로를 점수에 따라 선택하면 전체 정확도가 개선되는지 확인한다.",
            "baseline": p["baseline"],
            "controls": f"{m['dataset_version']} · 모델 {p['model_version']} · 분류기 {p['router_version']} · {d['evaluator']}",
            "success_criteria": f"정확도 개선 {p['minimum_gain']}%p 이상 · Null 하락 {p['max_null_drop']}%p 이내 · "
                                f"추정 p95 증가 {p['max_latency_increase']}% 이내",
        },
    }
