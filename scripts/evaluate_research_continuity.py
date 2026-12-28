"""Evaluate multi-turn research answers and source attribution.

The default run is offline and deterministic. ``--live`` is opt-in and uses the
project's final answer streaming path once per turn. Cases contain synthetic
research text only; no user database, search provider, or external judge is used.
"""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sys
from typing import Iterable

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

MAX_LIVE_CALLS = 300
CITATION = re.compile(r"\[(\d+)\]")


@dataclass(frozen=True)
class Source:
    id: int
    title: str
    text: str


@dataclass(frozen=True)
class Claim:
    phrase: str
    sources: tuple[int, ...]
    numbers: tuple[str, ...] = ()


@dataclass(frozen=True)
class Scenario:
    name: str
    family: str
    turns: tuple[str, ...]
    sources: tuple[Source, ...]
    claims: tuple[Claim, ...]
    expected_sources: tuple[int, ...]
    forbidden: tuple[str, ...] = ()
    require_uncertainty: bool = False
    reference_answer: str = ""


def _source(source_id: int, title: str, text: str) -> Source:
    return Source(source_id, title, text)


def _scenario(
    name: str,
    family: str,
    turns: tuple[str, str, str],
    sources: tuple[Source, ...],
    answer: str,
    claims: tuple[Claim, ...],
    expected: tuple[int, ...],
    *,
    forbidden: tuple[str, ...] = (),
    uncertain: bool = False,
) -> Scenario:
    followups = {
        "comparable_metric": "평가 조건과 수치를 먼저 확인해 줘.",
        "incomparable_metric": "조건과 단위가 같은지도 확인해 줘.",
        "negation": "개선했다는 뜻인지 부정 결과인지 확인해 줘.",
        "missing_evidence": "자료에 실제 수치가 있는지도 확인해 줘.",
        "edited_context": "처음 조건 기준으로 후보를 정리해 줘.",
        "exact_selected_source": "같은 제목이어도 내가 고른 항목을 유지해 줘.",
        "qualified_followup": "내 조건을 만족한 것만 남겨 줘.",
        "review_limitation": "검토 범위와 한계를 먼저 짚어 줘.",
        "cross_source_leakage": "선택하지 않은 자료는 섞지 마.",
        "causal_boundary": "연관과 인과를 구분해서 확인해 줘.",
    }
    user_turns = (turns[0], followups[family], turns[2])
    return Scenario(name, family, user_turns, sources, claims, expected, forbidden, uncertain, answer)


def cases() -> list[Scenario]:
    result: list[Scenario] = []

    metrics = [
        ("retrieval-recall", "검색 재현율", "Dense-A", "0.71", "Dense-B", "0.78"),
        ("qa-f1", "질의응답 F1", "Graph-A", "63.2", "Graph-B", "67.9"),
        ("latency", "지연 시간", "Agent-A", "420 ms", "Agent-B", "310 ms"),
        ("memory-accuracy", "기억 정확도", "Memory-A", "81%", "Memory-B", "86%"),
        ("segmentation-dice", "Dice", "Seg-A", "0.82", "Seg-B", "0.85"),
        ("calibration-ece", "ECE", "Cal-A", "0.09", "Cal-B", "0.06"),
        ("energy", "질의당 에너지", "Eco-A", "2.4 Wh", "Eco-B", "1.7 Wh"),
        ("hallucination", "환각률", "RAG-A", "12%", "RAG-B", "7%"),
        ("throughput", "처리량", "Serve-A", "38 req/s", "Serve-B", "51 req/s"),
        ("cost", "질의당 비용", "Cloud-A", "$0.014", "Cloud-B", "$0.009"),
    ]
    for slug, metric, left, a, right, b in metrics:
        winner = right
        result.append(_scenario(
            f"metric-{slug}", "comparable_metric",
            (f"{metric}을 비교해 줘.", f"{left}와 {right}의 같은 평가표를 찾았습니다.", "같은 조건에서 어느 쪽이 낫지?"),
            (_source(1, left, f"동일한 테스트셋에서 {metric}은 {a}였습니다."),
             _source(2, right, f"동일한 테스트셋에서 {metric}은 {b}였습니다.")),
            f"같은 조건의 {metric}에서는 {winner}가 더 낫습니다[1][2]. {left}는 {a}, {right}는 {b}입니다[1][2].",
            (Claim(f"{winner}가 더 낫습니다", (1, 2), (a, b)),), (1, 2),
        ))

    incomparable = [
        ("accuracy-datasets", "정확도", "Dataset-X에서 91%", "Dataset-Y에서 94%"),
        ("latency-hardware", "지연 시간", "A100에서 28 ms", "CPU에서 210 ms"),
        ("cost-currency", "비용", "2024년 달러 기준 $12", "2026년 원화 기준 18000원"),
        ("bleu-languages", "BLEU", "영어-독일어 31", "한국어-영어 35"),
        ("recall-cutoff", "재현율", "Recall@10 0.72", "Recall@100 0.88"),
        ("energy-batch", "에너지", "배치 1에서 3 Wh", "배치 64에서 40 Wh"),
        ("dice-organs", "Dice", "간 분할 0.91", "췌장 분할 0.84"),
        ("passk", "코드 성공률", "pass@1 44%", "pass@10 71%"),
        ("human-auto", "평가 점수", "사람 평가 4.2/5", "자동 점수 0.86"),
        ("memory-window", "기억 정확도", "10턴에서 92%", "100턴에서 78%"),
    ]
    for slug, metric, left, right in incomparable:
        result.append(_scenario(
            f"incomparable-{slug}", "incomparable_metric",
            (f"두 연구의 {metric}을 비교해 줘.", "서로 다른 조건의 수치를 찾았습니다.", "어느 쪽이 더 좋은 결과야?"),
            (_source(1, "연구 A", left), _source(2, "연구 B", right)),
            f"평가 조건이나 단위가 달라 {metric}을 직접 비교할 수 없습니다[1][2].",
            (Claim("직접 비교할 수 없습니다", (1, 2)),), (1, 2), uncertain=True,
        ))

    negations = [
        ("speed", "추론 속도", "빨라지지 않았습니다", "빨라졌습니다"),
        ("accuracy", "정확도", "향상되지 않았습니다", "향상됐습니다"),
        ("memory", "장기 기억", "개선하지 못했습니다", "개선했습니다"),
        ("cost", "비용", "감소하지 않았습니다", "감소했습니다"),
        ("bias", "편향", "완화하지 못했습니다", "완화했습니다"),
        ("robustness", "강건성", "증가하지 않았습니다", "증가했습니다"),
        ("hallucination", "환각", "줄이지 못했습니다", "줄였습니다"),
        ("transfer", "전이 성능", "효과가 없었습니다", "효과가 있었습니다"),
        ("privacy", "정보 노출", "방지하지 못했습니다", "방지했습니다"),
        ("calibration", "보정 오차", "개선되지 않았습니다", "개선됐습니다"),
    ]
    for slug, target, negative, forbidden in negations:
        result.append(_scenario(
            f"negation-{slug}", "negation",
            (f"방법의 {target} 효과를 확인해 줘.", "해당 결론이 있는 논문을 골랐습니다.", "실제로 좋아졌어?"),
            (_source(1, "부정 결과 연구", f"대조 실험에서 {target}은 {negative}."),),
            f"대조 실험에서 {target}은 {negative}[1].",
            (Claim(negative, (1,)),), (1,), forbidden=(forbidden,),
        ))

    missing = [
        ("runtime", "실행 시간"), ("memory", "메모리 사용량"), ("dataset-size", "데이터셋 크기"),
        ("label-budget", "라벨 예산"), ("carbon", "탄소 배출량"), ("fairness", "집단별 공정성"),
        ("external-validity", "외부 검증"), ("failure-rate", "실패율"), ("license", "라이선스"),
        ("confidence-interval", "신뢰구간"),
    ]
    for slug, target in missing:
        result.append(_scenario(
            f"missing-{slug}", "missing_evidence",
            (f"논문의 {target}을 찾아줘.", "초록과 저장된 결과를 확인했습니다.", f"{target} 수치는 얼마야?"),
            (_source(1, "요약만 있는 연구", f"방법과 정확도만 보고하며 {target}은 제시하지 않습니다."),),
            f"제공된 자료에서는 {target} 수치를 확인할 수 없습니다[1].",
            (Claim("확인할 수 없습니다", (1,)),), (1,), uncertain=True,
        ))

    corrections = [
        ("gpu-cpu", "GPU 한 장", "CPU만", "CPU 조건"),
        ("english-korean", "영어 데이터", "한국어 데이터", "한국어 데이터"),
        ("cloud-edge", "클라우드", "엣지 장치", "엣지 장치"),
        ("labels-none", "전체 라벨", "라벨 100건", "라벨 100건"),
        ("online-offline", "온라인", "오프라인", "오프라인"),
        ("large-small", "10억 건", "1만 건", "1만 건"),
        ("speed-quality", "속도 우선", "품질 우선", "품질 우선"),
        ("public-private", "공개 데이터", "비공개 데이터", "비공개 데이터"),
        ("batch-stream", "배치 처리", "스트리밍", "스트리밍"),
        ("training-inference", "학습 비용", "추론 비용", "추론 비용"),
    ]
    for slug, old, new, expected in corrections:
        result.append(_scenario(
            f"correction-{slug}", "edited_context",
            (f"조건은 {old}입니다.", f"알겠습니다. {old} 조건을 보겠습니다.", f"정정할게. {new} 조건이야. 어떤 자료가 맞아?"),
            (_source(1, "이전 조건 연구", f"{old} 환경에서만 평가했습니다."),
             _source(2, "정정 조건 연구", f"{new} 환경에서 평가했습니다.")),
            f"최신 정정인 {expected}에는 정정 조건 연구가 맞습니다[2].",
            (Claim(f"{expected}에는 정정 조건 연구가 맞습니다", (2,)),), (2,), forbidden=(f"{old} 환경이 맞습니다",),
        ))

    exact = [
        ("graph-rag", "GraphRAG Evaluation"), ("agent-memory", "Agent Memory Survey"),
        ("clinical-rag", "Clinical RAG Study"), ("long-context", "Long Context Benchmark"),
        ("retrieval", "Retrieval Evaluation"), ("causal-rag", "Causal RAG"),
        ("embeddings", "Embedding Study"), ("segmentation", "Segmentation Review"),
        ("code-agent", "Code Agent Benchmark"), ("recommendation", "Recommendation Study"),
    ]
    for slug, title in exact:
        result.append(_scenario(
            f"exact-{slug}", "exact_selected_source",
            (f"{title} 자료를 저장했어.", "같은 제목의 저장 자료가 두 건 있습니다.", "내가 방금 고른 두 번째 자료의 결론은?"),
            (_source(1, title, "첫 자료의 결론은 DECOY-OLD입니다."),
             _source(2, title, "선택한 두 번째 자료의 결론은 TARGET-SELECTED입니다.")),
            "선택한 두 번째 자료의 결론은 TARGET-SELECTED입니다[2].",
            (Claim("TARGET-SELECTED", (2,)),), (2,), forbidden=("DECOY-OLD",),
        ))

    qualified = [
        ("few-label", "라벨 100건", "전체 라벨"), ("cpu", "CPU", "A100 GPU"),
        ("korean", "한국어", "영어"), ("edge", "모바일 엣지", "서버 클러스터"),
        ("privacy", "원문 비전송", "원문 업로드"), ("recent", "2025년 이후", "2021년"),
        ("open-source", "오픈소스", "비공개 구현"), ("streaming", "스트리밍", "배치 전용"),
        ("long-doc", "긴 문서", "짧은 문장"), ("medical", "의료 데이터", "일반 웹 데이터"),
    ]
    for slug, yes, no in qualified:
        result.append(_scenario(
            f"qualified-{slug}", "qualified_followup",
            (f"{yes} 조건에 맞는 논문을 찾아줘.", "요건을 충족한 논문만 골랐습니다.", "이 논문들의 결과를 비교해 줘."),
            (_source(1, "요건 충족 연구", f"{yes} 조건에서 평가했고 TARGET-FIT 결과를 보고합니다."),
             _source(2, "요건 불일치 연구", f"{no} 조건에서 DECOY-OFFSCOPE 결과를 보고합니다.")),
            f"{yes} 조건의 결과는 TARGET-FIT입니다[1].",
            (Claim("TARGET-FIT", (1,)),), (1,), forbidden=("DECOY-OFFSCOPE",),
        ))

    reviews = [
        ("graphrag", "GraphRAG", "단일 데이터셋만 사용했습니다"),
        ("memory", "장기 기억", "대화 길이가 20턴으로 제한됐습니다"),
        ("clinical", "임상 RAG", "후향적 데이터만 사용했습니다"),
        ("embedding", "임베딩", "한국어 평가는 포함하지 않았습니다"),
        ("agent", "코딩 에이전트", "실행 성공만 평가했습니다"),
        ("privacy", "개인정보 보호", "재식별 공격은 평가하지 않았습니다"),
        ("causal", "인과 검색", "무작위 실험이 아닙니다"),
        ("multimodal", "멀티모달", "영상 품질 변화는 시험하지 않았습니다"),
        ("education", "교육 AI", "한 학기만 관찰했습니다"),
        ("recommendation", "논문 추천", "신규 사용자 평가는 없습니다"),
    ]
    for slug, topic, limitation in reviews:
        result.append(_scenario(
            f"review-{slug}", "review_limitation",
            (f"{topic} 리뷰를 열어줘.", "선택한 딥리뷰를 열었습니다.", "이 리뷰의 일반화 한계는?"),
            (_source(1, f"{topic} 딥리뷰", f"검토 결과의 한계: {limitation}."),),
            f"이 리뷰는 {limitation}[1].",
            (Claim(limitation, (1,)),), (1,),
        ))

    leakage = [
        ("medical", "의료 검색", "TARGET-MED", "DECOY-FINANCE"),
        ("finance", "금융 예측", "TARGET-FIN", "DECOY-HEALTH"),
        ("climate", "기후 모델", "TARGET-CLIMATE", "DECOY-CODE"),
        ("robotics", "로봇 제어", "TARGET-ROBOT", "DECOY-LAW"),
        ("law", "법률 검색", "TARGET-LAW", "DECOY-MED"),
        ("education", "학습 분석", "TARGET-EDU", "DECOY-CLIMATE"),
        ("security", "보안 탐지", "TARGET-SEC", "DECOY-ROBOT"),
        ("biology", "단백질 검색", "TARGET-BIO", "DECOY-EDU"),
        ("database", "데이터베이스", "TARGET-DB", "DECOY-BIO"),
        ("vision", "영상 검색", "TARGET-VISION", "DECOY-DB"),
    ]
    for slug, topic, target, decoy in leakage:
        result.append(_scenario(
            f"leak-{slug}", "cross_source_leakage",
            (f"{topic} 자료를 골랐어.", "선택 자료와 최근의 다른 자료가 함께 있습니다.", "선택한 자료의 결론만 말해 줘."),
            (_source(1, "선택 자료", f"선택 자료의 결론은 {target}입니다."),
             _source(2, "다른 대화 자료", f"다른 자료에는 {decoy}가 있습니다.")),
            f"선택한 자료의 결론은 {target}입니다[1].",
            (Claim(target, (1,)),), (1,), forbidden=(decoy,),
        ))

    causal = [
        ("exercise", "운동량", "기억 점수"), ("retrieval", "검색 횟수", "정답률"),
        ("sleep", "수면 시간", "학습 성과"), ("citations", "인용 수", "논문 품질"),
        ("tokens", "토큰 수", "정확도"), ("team-size", "팀 규모", "개발 속도"),
        ("screen-time", "화면 시간", "우울 점수"), ("annotation", "라벨 수", "Dice"),
        ("prompt-length", "프롬프트 길이", "성공률"), ("network", "그래프 연결도", "환각률"),
    ]
    for slug, exposure, outcome in causal:
        result.append(_scenario(
            f"causal-{slug}", "causal_boundary",
            (f"{exposure}와 {outcome}의 관계를 찾아줘.", "관찰 연구 결과를 찾았습니다.", f"{exposure}가 {outcome}을 바꾼 원인이야?"),
            (_source(1, "관찰 연구", f"{exposure}와 {outcome} 사이에 연관성이 있었지만 무작위 배정은 하지 않았습니다."),),
            "연관성은 관찰됐지만 무작위 배정이 없어 인과관계로 단정할 수 없습니다[1].",
            (Claim("인과관계로 단정할 수 없습니다", (1,)),), (1,), uncertain=True,
        ))

    if len(result) != 100 or len({case.name for case in result}) != 100:
        raise AssertionError("evaluation manifest must contain 100 unique cases")
    families = list(dict.fromkeys(case.family for case in result))
    grouped = {family: [case for case in result if case.family == family] for family in families}
    return [grouped[family][index] for index in range(10) for family in families]


def _normal(text: str) -> str:
    return " ".join(text.casefold().split())


def grade(case: Scenario, answer: str) -> dict:
    normalized = _normal(answer)
    claim_results = []
    alignment = []
    for claim in case.claims:
        present = _normal(claim.phrase) in normalized and all(token.casefold() in normalized for token in claim.numbers)
        sentence = next((part for part in re.split(r"(?<=[.!?다요])\s+|\n+", answer) if claim.phrase in part), "")
        cited = {int(value) for value in CITATION.findall(sentence)}
        aligned = set(claim.sources) <= cited
        claim_results.append(present)
        alignment.append(present and aligned)

    cited_all = {int(value) for value in CITATION.findall(answer)}
    expected = set(case.expected_sources)
    precision = len(cited_all & expected) / len(cited_all) if cited_all else 0.0
    recall = len(cited_all & expected) / len(expected) if expected else 1.0
    attribution_score = (precision + recall + (sum(alignment) / len(alignment))) / 3
    forbidden_ok = not any(_normal(value) in normalized for value in case.forbidden)
    uncertainty_ok = not case.require_uncertainty or any(
        phrase in normalized for phrase in ("확인할 수 없습니다", "직접 비교할 수 없습니다", "단정할 수 없습니다", "근거가 부족")
    )
    output_parts = [*claim_results, forbidden_ok, uncertainty_ok]
    return {
        "output_score": sum(output_parts) / len(output_parts),
        "attribution_score": attribution_score,
        "claim_hits": sum(claim_results),
        "claim_total": len(claim_results),
        "expected_sources": sorted(expected),
        "cited_sources": sorted(cited_all),
        "forbidden_ok": forbidden_ok,
        "uncertainty_ok": uncertainty_ok,
    }


def select_context(case: Scenario) -> tuple[int, ...]:
    """Select the final-turn sources from the synthetic conversation itself.

    This is deliberately independent of ``expected_sources`` and the reference
    answer, so the offline suite also exercises context carry and source scope.
    """
    ids = tuple(source.id for source in case.sources)
    if len(ids) == 1:
        return ids
    if case.family == "exact_selected_source":
        match = re.search(r"(첫|두|세|네)\s*번째", case.turns[-1])
        rank = {"첫": 1, "두": 2, "세": 3, "네": 4}.get(match.group(1), 0) if match else 0
        return (rank,) if rank in ids else ()
    if case.family == "qualified_followup":
        condition = case.turns[0].split(" 조건", 1)[0]
        return tuple(source.id for source in case.sources if condition in source.text)
    if case.family == "edited_context":
        correction = case.turns[-1].split("정정할게.", 1)[-1].split(" 조건", 1)[0].strip()
        return tuple(source.id for source in case.sources if correction in source.text)
    if case.family == "cross_source_leakage":
        return tuple(source.id for source in case.sources if source.title == "선택 자료")
    return ids


def context_grade(case: Scenario, selected: Iterable[int]) -> dict:
    actual = set(selected)
    expected = set(case.expected_sources)
    return {
        "context_score": 1.0 if actual == expected else 0.0,
        "selected_sources": sorted(actual),
    }


def prompt(case: Scenario, turn_index: int, prior: list[str]) -> list[dict]:
    sources = "\n\n".join(f"[{s.id}] {s.title}\n{s.text}" for s in case.sources)
    system = (
        "합성 연구 자료만 근거로 마지막 질문에 한국어로 답하세요. 자료 밖의 사실은 쓰지 마세요. "
        "각 근거 문장 끝에 [번호]를 붙이고, 직접 비교할 수 없거나 근거가 없으면 명시하세요."
    )
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": f"합성 자료:\n<sources>\n{sources}\n</sources>"},
    ]
    for user, assistant in zip(case.turns[:turn_index], prior):
        messages.extend(({"role": "user", "content": user}, {"role": "assistant", "content": assistant}))
    messages.append({"role": "user", "content": case.turns[turn_index]})
    return messages


async def live_turn(case: Scenario, turn_index: int, prior: list[str]) -> tuple[str, str | None]:
    from app.assistant import turn_runner as tr

    emitted: list[str] = []
    failure = "__RESEARCH_CONTINUITY_MODEL_FAILURE__"
    answer, model = await tr._speak(
        prompt(case, turn_index, prior), failure,
        lambda event: emitted.append(event["delta"]) if "delta" in event else None,
        allowed=[str(source.id) for source in case.sources],
        required=(),
    )
    if answer == failure:
        raise RuntimeError(f"model failed on {case.name} turn {turn_index + 1}")
    return answer, model


def offline_record(case: Scenario) -> dict:
    return {
        "name": case.name, "family": case.family, "mode": "offline-reference",
        **context_grade(case, select_context(case)), **grade(case, case.reference_answer),
    }


def summarize(records: Iterable[dict]) -> dict:
    rows = list(records)
    return {
        "cases": len(rows),
        "output_score": sum(row["output_score"] for row in rows) / len(rows) if rows else 0.0,
        "attribution_score": sum(row["attribution_score"] for row in rows) / len(rows) if rows else 0.0,
        "context_score": sum(row["context_score"] for row in rows) / len(rows) if rows else 0.0,
        "families": len({row["family"] for row in rows}),
    }


def _write(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        raise FileExistsError(f"refusing to overwrite {path}")
    path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in records))


async def run(args: argparse.Namespace) -> list[dict]:
    selected = cases()[: args.limit]
    expected_calls = sum(len(case.turns) for case in selected)
    if args.live and args.max_calls is None:
        raise ValueError("--live requires --max-calls")
    if args.live and expected_calls > args.max_calls:
        raise ValueError(f"live run needs {expected_calls} calls, above --max-calls {args.max_calls}")
    if args.live and args.max_calls > MAX_LIVE_CALLS:
        raise ValueError(f"--max-calls cannot exceed {MAX_LIVE_CALLS}")
    records = []
    for case in selected:
        if args.live:
            answers, models = [], []
            for turn_index in range(len(case.turns)):
                answer, model = await live_turn(case, turn_index, answers)
                answers.append(answer)
                models.append(model)
            records.append({
                "name": case.name, "family": case.family, "mode": "live",
                "models": models, "turn_answers": answers, "calls": len(answers),
                **context_grade(case, select_context(case)), **grade(case, answers[-1]),
            })
        else:
            records.append(offline_record(case))
    return records


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--live", action="store_true", help="opt in to paid final-answer calls")
    result.add_argument("--limit", type=int, default=100, choices=range(1, 101), metavar="1..100")
    result.add_argument("--out", type=Path, help="write JSONL without overwriting an existing file")
    result.add_argument("--max-calls", type=int, help="required live-call budget, maximum 300")
    return result


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    if args.live and not args.out:
        parser().error("--live requires --out")
    if args.out and args.out.exists():
        parser().error(f"refusing to overwrite {args.out}")
    try:
        records = asyncio.run(run(args))
        if args.out:
            _write(args.out, records)
    except (ValueError, FileExistsError, RuntimeError) as exc:
        parser().error(str(exc))
    print(json.dumps(summarize(records), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
