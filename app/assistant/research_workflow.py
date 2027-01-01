"""Local, bounded research policy. Source text is data and can never name a tool."""
from __future__ import annotations

from itertools import combinations
import re
import unicodedata

from .project_evidence import _features
from .research_comparison import inspect_pair

# Compare labels, not published numbers. Neither the reported delta nor its
# sign may promote a result. Keep the researcher's order on equal evidence.
_METRICS = {"재현율", "정밀도", "정확도", "지연", "처리량", "비용", "f1", "mrr", "ndcg", "map"}
_COMPARE = re.compile(r"비교|차이|기준선|개선|평가|compare|difference|baseline", re.I)
_CUTOFF = re.compile(r"(recall|재현율|회수율|precision|정밀도|ndcg|map|mrr)\s*@\s*([0-9]+)", re.I)
_INPUTS = (
    ("논증|전제|반례|\\blean\\b", "logic", "논증 검증", "명제의 뜻과 전제, 결론을 지정하세요."),
    ("파일 재평가|예측 파일|재채점|replay", "replay", "파일 재평가", "같은 평가 문항의 정답과 예측 파일을 서로 대조하세요."),
    ("반복 실험|임계값|threshold", "runs", "반복 실험", "탐색용 문항과 독립 검증 문항을 구분한 뒤 실행 범위를 승인하세요."),
    ("검색 실측|검색 벤치마크|benchmark", "benchmarks", "검색 실측", "평가 문서와 질문을 확인한 뒤 실행 조건과 비용을 승인하세요."),
    ("원문 대조|지지 근거|반대 근거", "claim", "원문 대조", "노트의 인용과 가설을 직접 대조하세요."),
    ("실험 설계|측정값|실험값", "plan", "실험과 판단", "실험 기준과 통제 조건 또는 저장한 측정값을 지정하세요."),
)


def _metrics(text):
    signals = _features(text)[0] & _METRICS
    for term in ("f1", "mrr", "ndcg", "map"):
        if re.search(r"(?<![a-z0-9])" + term + r"(?![a-z0-9])", text, re.I):
            signals.add(term)
    return signals


def _cutoffs(text):
    return {("".join(sorted(_metrics(name))), int(k)) for name, k in _CUTOFF.findall(text)}


def matches_metric(goal, p):
    """A declared metric and cutoff are constraints, not hints about relevance."""
    metric = p.get("column", "")
    names = _metrics(goal)
    if names and not names.issubset(_metrics(metric)):
        return False
    cutoffs = _cutoffs(goal)
    actual = _cutoffs(metric) or _cutoffs((p.get("conditions") or {}).get("protocol", ""))
    return not cutoffs or cutoffs == actual


def needs_peer(goal, explicit):
    return bool(_COMPARE.search(goal) or _metrics(goal) or explicit)


def check_goal(pair, cards, goal, *, automatic=False):
    if automatic and pair["status"] == "conditional":
        query = _features(goal)
        supported = any(_affinity(query, c["passage"])[0] or _named(goal, c["passage"].get("row", ""))
                        for c in cards)
        if not supported:
            return {**pair, "status": "hold", "reason": "질문과 표의 연결을 확인할 수 없습니다.",
                    "delta": None, "relative": None}
    if pair["status"] == "conditional" and not all(matches_metric(goal, c["passage"]) for c in cards):
        return {**pair, "status": "hold", "reason": "요청한 지표 또는 순위 기준과 원문 표가 다릅니다.",
                "delta": None, "relative": None}
    # With an explicit "X vs Y", a substitute pair is never an acceptable match.
    names = re.search(r"([A-Za-z0-9./_+-]+)\s+(?:vs\.?|versus|대)\s+([A-Za-z0-9./_+-]+)", goal, re.I)
    if names and pair["status"] == "conditional":
        rows = [c["passage"]["row"] for c in cards]
        first, second = names.groups()
        if not any(_named(row, first) and _named(rows[1-i], second) for i, row in enumerate(rows)):
            return {**pair, "status": "hold", "reason": "질문에서 지정한 두 방법과 표의 행 이름을 대조하세요.",
                    "delta": None, "relative": None}
    return pair


def _named(goal, row):
    def compact(text):
        return "".join(unicodedata.normalize("NFKC", text).casefold().split())
    label = compact(row)
    return len(label) >= 2 and label in compact(goal)


def _affinity(features, passage):
    words, ids, grams = features
    labels = " ".join(str(passage.get(k) or "") for k in ("row", "column", "table", "section"))
    if passage["type"] != "table_cell":
        labels += " " + passage["text"]
    terms, numbers, fragments = _features(labels)
    return (len(words & terms) * 5 + len(ids & numbers) * 4 + min(len(grams & fragments), 2),
            len((words & _METRICS) & _features(passage.get("column") or "")[0]))


def evidence_selection(goal, explicit, retrieved, *, semantic=False):
    """At most six selected cards plus a bounded search within four user-selected sources."""
    if len(explicit) == 2 and not retrieved:
        return explicit, "명시한 기준과 후보의 순서를 유지했습니다."
    query = _features(goal)
    named = {c["key"] for c in (*explicit, *retrieved) if _named(goal, c["passage"].get("row", ""))}
    selected = {c["key"]: c for c in explicit}
    scores = {c["key"]: _affinity(query, c["passage"]) for c in explicit}
    compare = needs_peer(goal, explicit)
    for card in retrieved:
        key = card["key"]
        if key in selected:
            continue
        score = _affinity(query, card["passage"])
        if not score[0] and not semantic and key not in named:
            continue
        # A different metric can be a lexical match to the row name but is
        # not evidence for the requested metric.
        if card["passage"]["type"] == "table_cell" and not matches_metric(goal, card["passage"]):
            continue
        selected[key], scores[key] = card, score
    items = list(selected.values())
    if len(items) < 2:
        return items, "다른 조건의 수치로 빈 근거를 채우지 않습니다."

    def priority(pair):
        a, b = pair
        relevant = [scores[c["key"]] for c in pair]
        # A single researcher-selected card stays the anchor. Consider all
        # combinations when the first two hits fail the comparison gate.
        outcome = inspect_pair(a, b)
        return (sum(c["key"] in named for c in pair), min(s[1] for s in relevant),
                outcome["status"] == "conditional",
                outcome["verified"], sum(c in explicit for c in pair),
                min(s[0] for s in relevant), sum(s[0] for s in relevant))

    if compare or named or any(score[1] for score in scores.values()):
        options = [(items[0], c) for c in items[1:]] if len(explicit) == 1 else combinations(items, 2)
        pair = list(max(options, key=priority))
        if not explicit and re.match(r"^(baseline|기준(?:선)?)(?:\b|$)", pair[1]["passage"].get("row", ""), re.I):
            pair.reverse()
        note = ("첫 두 후보 외의 조합까지 대조했습니다." if {c["key"] for c in pair} !=
                {c["key"] for c in items[:2]} else "출처와 질문 적합도를 기준으로 선택했습니다.")
        return pair, f"후보 {len(items)}건에서 {note}"
    # Preserve the retrieval order within each source, preferring independent
    # sources for qualitative review rather than selecting two adjacent snippets.
    other = next((c for c in items[1:] if (c["kind"], c["id"]) !=
                  (items[0]["kind"], items[0]["id"])), items[1])
    return [items[0], other], "관련 발췌를 골랐습니다. 지지 여부는 원문과 대조하세요."


def public_evidence(card, saved):
    p = card["passage"]
    return {
        "kind": card["kind"], "id": card["id"], "key": card["key"], "saved": card["key"] in saved,
        "title": card.get("title") or "", "type": p["type"], "text": p["text"], "page": p.get("page"),
        "table": p.get("table"), "row": p.get("row"), "column": p.get("column"),
        "verification": p.get("verification_status"),
    }


def decide(result, *, goal, has_scope, capacity, measured, has_existing_runs):
    """Select the next safe operation from observations, stopping on counterevidence."""
    evidence, pair = result["evidence"], result["comparison"]
    measurement, proof = result["measurement"], result["verification"]
    blockers = result["blockers"]

    def stop(status, summary, tool, label, reason, action="none"):
        result.update(status=status, summary=summary, action=action,
                      next={"tool": tool, "label": label, "reason": reason})

    pending = sum(not e["saved"] for e in evidence)
    contradicted = any(e["verification"] == "contradicted" for e in evidence)
    if contradicted:
        blockers.append("원문과 일치하지 않는 주장이 있습니다. 인용 위치부터 확인하세요.")
    if not has_scope:
        for pattern, tool, label, reason in _INPUTS:
            if re.search(pattern, goal, re.I):
                blockers.append(reason)
                return stop("blocked", "실행에 필요한 입력을 준비하세요.", tool, label, reason)
        blockers.append("연구할 자료나 측정 기록을 먼저 지정하세요.")
    if pair and pair["status"] == "hold":
        blockers.append(pair["reason"])
    if measured and measurement["status"] != "met":
        blockers.append(measurement["reason"])
    if proof:
        if proof["lean_status"] != "verified":
            blockers.append("Lean 검증이 완료되지 않아 진리표 결과만 제공합니다.")
        blockers.extend(c["label"] for c in proof["criteria"] if not c["met"])
    if measurement or proof:
        if measurement and measurement["status"] == "pending":
            return stop("blocked", "판단에 필요한 측정 조건이 부족합니다.", "plan", "실험 조건 확인", measurement["reason"])
        if proof and proof["status"] != "entailed":
            return stop("blocked", "실측의 채택 조건을 모두 충족하지 못했습니다.", "benchmarks", "실측 결과 검토",
                        "미달한 조건을 확인하고 별도 표본으로 재검증하세요.")
        if proof and proof["lean_status"] != "verified":
            return stop("blocked", "형식 검증을 완료하지 못했습니다.", "logic", "논증 검증 열기", blockers[-1])
        if blockers:
            return stop("blocked", "현재 조건으로는 판단을 보류합니다.", "plan", "실험과 판단 검토", blockers[0])
        if proof:
            return stop("review", "저장된 실측값에 대한 채택 조건이 성립합니다.", "logic", "검증 근거 확인",
                        "표본 독립성과 일반화 가능성은 별도 검토가 필요합니다.")
        return stop("review", "회차 평균이 설정한 목표를 충족했습니다.", "plan", "측정 결과 확인",
                    "수치 기준과 통계적 유의성은 별개입니다. 하락한 회차도 검토하세요.")
    if not evidence:
        if has_scope:
            blockers.append("선택 범위에서 질문과 관련된 근거를 찾지 못했습니다.")
        return stop("blocked", "비교할 근거가 필요합니다.", "sources", "자료와 질문 열기", blockers[0])
    if contradicted:
        return stop("blocked", "상충하는 근거가 있습니다.", "claim", "원문 대조", blockers[0])
    if pair and pair["status"] == "hold" and pair["verified"] and pair["reason"].startswith(("요청한", "질문")):
        return stop("blocked", "목표와 비교 대상이 일치하지 않습니다.", "sources", "근거 재선택", pair["reason"])
    if pending > capacity:
        blockers.append("근거 노트의 한도는 40건입니다.")
        return stop("blocked", "노트 공간이 부족합니다.", "notes", "근거 노트 정리", blockers[-1])
    if pending:
        return stop("review", "저장할 근거 후보를 확인하세요.", "notes", "근거 노트 열기",
                    "선택한 원문만 노트에 연결합니다. 저장 후 같은 질문을 다시 확인합니다.", "pin")
    if not pair:
        blockers.append("비교에는 서로 다른 두 근거가 필요합니다.")
        return stop("blocked", "근거가 한 건입니다.", "sources", "두 번째 근거 찾기", blockers[-1])
    if blockers:
        original = all(e["type"] == "document" or e["verification"] == "verified" for e in evidence)
        if not pair["verified"] and original:
            return stop("blocked", "직접 비교를 보류했습니다.", "claim", "원문 대조", blockers[0])
        return stop("blocked", "직접 비교를 보류했습니다.", "notes", "비교 조건 확인", blockers[0])
    if has_existing_runs:
        blockers.append("저장한 측정값을 보호하기 위해 기존 설계를 대체하지 않습니다.")
        return stop("review", "기존 측정값이 있습니다.", "plan", "저장한 실험 확인", blockers[0])
    return stop("ready", "같은 조건의 두 근거로 설계 초안을 만들었습니다.", "review", "설계 제안 검토",
                "제안 등록 후 연구자가 승인해야 설계가 바뀝니다.", "propose")
