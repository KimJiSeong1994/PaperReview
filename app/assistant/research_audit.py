"""Label-side error decomposition. No question, document or predicted IDs leave the scorer."""

from collections import Counter

from .research_replay import _scaled

_OUTCOMES = {(True, True): "both", (False, True): "win", (True, False): "loss", (False, False): "neither"}


def review_case(index, expected, score, program, engine, choices):
    baseline, candidate = choices
    return {
        "position": index + 1,
        "outcome": _OUTCOMES[baseline == expected, candidate == expected],
        "eligible": _scaled(score, "점수") >= _scaled(program["threshold"], "임계값"),
        "reranked": engine.reranked,
        "lexical_hit": expected in engine.lexical_ids,
        "shortlist_hit": expected in engine.shortlist_ids,
        "baseline_abstained": baseline is None,
        "candidate_abstained": candidate is None,
    }


def summarize_cases(cases, questions, result, *, max_latency_increase=None):
    counts = Counter(c["outcome"] for c in cases)
    count = len(cases)
    hits = sum(c["shortlist_hit"] for c in cases)
    misses = count - hits
    within = hits - result["candidate_correct"]
    distinct = len({row[2] for row in questions})
    reranked = sum(c["reranked"] for c in cases)
    warnings = []
    if distinct < count:
        warnings.append(f"정답 문서 {distinct}건에 질문 {count}개가 연결됩니다. 같은 문서의 질문은 서로 독립적이지 않을 수 있습니다.")
    if not reranked:
        warnings.append("실제로 재정렬한 질문이 없습니다. 입력과 후보 검색 결과를 먼저 확인하세요.")
    if misses > 0:
        warnings.append(f"{misses}문항은 최종 선택 대상에 정답 문서가 없었습니다. 후보 범위와 분류 임계값을 확인하세요.")
    if within > 0:
        warnings.append(f"{within}문항은 후보에 정답이 있었지만 1위로 선택하지 못했습니다.")
    if result["verdict"] == "supported" and (distinct < 2 or not reranked):
        result["verdict"] = "inconclusive"
        result["reasons"] = ["다양한 정답 문서와 실제 재정렬이 모두 확인되어야 개선을 지지할 수 있습니다."]
    if result["candidate_correct"] < count and misses > within and result["verdict"] != "supported":
        # Change only the candidate-generation stage when reranking cannot recover the target.
        blocked = sum(not c["eligible"] and not c["shortlist_hit"] for c in cases)
        if blocked > misses / 2:
            question = "분류 임계값을 낮추면 기준 경로만 사용한 문항에서 정답 문서를 더 찾을 수 있을까요?"
            change = "분류 임계값만 낮추고 새 표본에서 후보 경로 사용률과 정답 수를 함께 확인합니다."
        elif "ranking" in cases[0]:
            # Hybrid sorts the entire corpus before truncation. K cannot change its first hit.
            question = "정답 문서를 놓친 유형에서 어휘 점수의 가중치를 바꾸면 1위 정확도가 개선될까요?"
            change = "같은 모델과 후보 수를 유지하고 어휘 점수의 가중치만 달리해 새 표본에서 비교합니다."
        else:
            question = "정답 문서가 빠진 질문 유형에서 검색 후보 범위를 넓히면 1위 정확도가 개선될까요?"
            change = "모델을 유지하고 후보 수만 늘려 정답 문서의 후보 포함률과 검색 시간을 함께 비교합니다."
        result["hypothesis"].update(question=question, change=change)
    elif (max_latency_increase is not None and result.get("latency_change_pct") is not None
          and result["latency_change_pct"] > float(max_latency_increase)
          and len({_scaled(row[3], "점수") for row in questions}) == 1):
        result["hypothesis"].update(
            question="질문별로 검색 방식을 선택하면 정확도를 유지하면서 검색 p95를 낮출 수 있을까요?",
            change="현재 분류 점수가 모두 같습니다. 정답과 독립적으로 산출한 서로 다른 분류 점수가 있는 새 표본에서 임계값을 비교합니다.",
        )
    return {
        "eligible": sum(c["eligible"] for c in cases), "reranked": reranked,
        "baseline_abstentions": sum(c["baseline_abstained"] for c in cases),
        "candidate_abstentions": sum(c["candidate_abstained"] for c in cases),
        "lexical_misses": sum(not c["lexical_hit"] for c in cases),
        "retrieved": hits, "missed_shortlist": misses, "within_shortlist_misses": within,
        "distinct_targets": distinct, "by_outcome": {key: counts[key] for key in _OUTCOMES.values()},
        "warnings": warnings,
    }
