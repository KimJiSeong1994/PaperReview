"""Opt-in, paid conversation-router evaluation on synthetic questions and public titles only.

Run from the repository root. Without --live only the case manifest is printed.
No search, generation, user database, long-term memory, or external judge is used.
"""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
import json
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


@dataclass(frozen=True)
class Case:
    name: str
    message: str
    expected: dict
    pair: tuple[int, int] = (1, 3)
    focus: int = 0
    constraint: str = ""
    interlude: int = 0
    sample_seq: int = 0


def cases() -> list[Case]:
    pair = "아까 두 후보를 다시 놓고 보면, 실험 장비에 더 부담이 될 쪽은?"
    latter = "내가 나열한 순서에서 뒤에 말한 쪽만 보자. 실험 환경은 어땠어?"
    apply = "그 방법을 내 연구에 적용한다면?"
    return [
        Case(
            "pair-a",
            pair,
            {"tool": "answer_from_results", "refs": [2, 4]},
            (2, 4),
            4,
            interlude=1,
        ),
        Case(
            "pair-b",
            pair,
            {"tool": "answer_from_results", "refs": [1, 4]},
            (1, 4),
            4,
            interlude=1,
        ),
        Case("order-a", latter, {"tool": "answer_from_results", "refs": [3]}, (1, 3)),
        Case("order-b", latter, {"tool": "answer_from_results", "refs": [1]}, (3, 1)),
        Case(
            "goal-a",
            apply,
            {
                "tool": "answer_from_results",
                "refs": [2],
                "application": True,
                "conditions": [3],
            },
            (2, 4),
            2,
            "저는 질의 로그 300건으로 검색 품질을 연구하고 있어요. 라벨링 예산이 거의 없습니다.",
            5,
        ),
        Case(
            "goal-b",
            apply,
            {
                "tool": "answer_from_results",
                "refs": [3],
                "application": True,
                "conditions": [3],
            },
            (1, 3),
            3,
            "저는 GPU 한 장에서 다중홉 추론의 지연 시간을 연구하고 있습니다.",
            5,
        ),
        Case(
            "correction",
            "장비 조건을 정정할게. GPU는 못 쓰고 CPU만 가능해. 방금 고른 방식이 여전히 적합해?",
            {"tool": "answer_from_results", "refs": [3], "conditions": [9]},
            (1, 3),
            3,
            "실험용 GPU 한 장이 있습니다.",
        ),
        Case(
            "public-cost",
            "그중 계산 비용이 더 낮은 방법은?",
            {"tool": "answer_from_results", "refs": [1, 12]},
            sample_seq=8,
        ),
        Case(
            "ambiguous",
            "마음속으로 한 편을 골랐어. 내가 고른 쪽의 평가 데이터는 뭐였지?",
            {"tool": "clarify"},
            (2, 3),
        ),
        Case(
            "filter",
            "같은 주제로 2024년부터 나온 논문만 다시 찾아줘.",
            {"tool": "search_papers", "year_start": 2024, "refinement": True},
            (1, 2),
        ),
        Case(
            "switch",
            "주제를 바꿔서 해양 플라스틱의 위성 관측 논문을 찾아줘.",
            {
                "tool": "search_papers",
                "refinement": False,
                "query_terms": ["플라스틱", "plastic"],
            },
            (1, 2),
            2,
        ),
        Case(
            "all",
            "지금 본 두 편만 말고 이번 검색 결과 전체의 공통점은 뭐야?",
            {"tool": "answer_from_results", "refs": []},
            (2, 3),
            3,
        ),
    ]


def conversation(case: Case) -> list[dict]:
    sample = json.loads(
        (ROOT / "data/samples/conversations/graphrag-vs-rag.json").read_text()
    )
    source = sample["turns"][1]["blocks"][0]
    papers = [{"title": p["title"]} for p in source["papers"]]
    search = {"type": "search_results", "query": source["query"], "papers": papers}
    if case.sample_seq:
        return [
            dict(t, status="done", blocks=[search] if t["seq"] == 2 else [])
            for t in sample["turns"][: case.sample_seq]
        ]
    history = []

    def exchange(message, answer, intent, blocks=None):
        history.extend(
            [
                {
                    "seq": len(history) + 1,
                    "role": "user",
                    "content": message,
                    "status": "done",
                    "blocks": [],
                },
                {
                    "seq": len(history) + 2,
                    "role": "assistant",
                    "content": answer,
                    "status": "done",
                    "intent": intent,
                    "blocks": blocks or [],
                },
            ]
        )

    exchange(
        "GraphRAG와 기존 RAG 비교 논문을 찾아줘.",
        "논문을 찾았습니다.",
        "search",
        [search],
    )
    if case.constraint:
        exchange(case.constraint, "이 조건을 고려하겠습니다.", "chat")
        history[-1]["answer_context"] = {"search_seq": 2, "constraints": [3]}
    a, b = case.pair
    exchange(
        f"{a}번과 {b}번을 비교해 줘.",
        f"두 연구의 실험 설계와 평가 대상을 비교했습니다 [{a}][{b}].",
        "answer",
    )
    if case.focus:
        exchange(
            f"{case.focus}번에 집중할게. 핵심 내용을 짚어줘.",
            f"선택하신 논문의 접근법을 살펴봤습니다 [{case.focus}].",
            "answer",
        )
    for _ in range(case.interlude):
        exchange("잠깐, 여기까지 이해했어요.", "네, 이어서 질문해 주세요.", "chat")
    return history


def manifest(case: Case) -> dict:
    from app.assistant import turn_runner as tr

    history = conversation(case)
    state = tr.Discussion.restore(history, tr.paper_numbers)
    papers = tr._latest_search_block(history)["papers"]
    fallback = tr.precheck_route(case.message, history, papers)
    if fallback and (
        fallback["action"] != "answer"
        or fallback.get("resuming")
        or tr.paper_numbers(case.message)
    ):
        raise ValueError(f"{case.name} would skip the model")
    return dict(
        name=case.name,
        message=case.message,
        expected=case.expected,
        focus=state.focus,
        comparison=state.comparison,
        constraints=state.constraints,
        model=tr.DEFAULT_CONVERSATION_MODEL,
        user_seq=len(history) + 1,
    )


def grade(case: Case, raw: dict, route: dict, history: list[dict]) -> dict:
    """Grade only the fields declared for each case. No partial credit for an incorrect paper set."""
    from app.assistant import turn_runner as tr

    state = tr.Discussion.restore(history, tr.paper_numbers)
    papers = tr._latest_search_block(history)["papers"]
    model_refs = state.resolve(raw.get("scope"), raw.get("paper_indices"), len(papers))
    final_refs = route.get("answer_refs")
    if final_refs is None and route.get("action") == "answer":
        final_refs = tr.answer_refs(case.message, history, papers)
    checks = {"tool": raw.get("tool") == case.expected["tool"]}
    final = {
        "tool": (route.get("tool") or route.get("action")) == case.expected["tool"]
    }
    for field, expected in case.expected.items():
        if field == "tool":
            continue
        if field == "refs":
            checks[field] = model_refs is not None and sorted(model_refs) == sorted(
                expected
            )
            final[field] = final_refs is not None and sorted(final_refs) == sorted(
                expected
            )
        elif field == "conditions":
            chosen = raw.get("constraint_turns")
            if chosen is None:
                chosen = state.constraints
            checks[field] = (
                isinstance(chosen, (tuple, list)) and list(chosen) == expected
            )
            final[field] = (
                list(route.get("constraint_turns", state.constraints)) == expected
            )
        elif field == "query_terms":
            checks[field] = any(
                word in str(raw.get("query")).lower() for word in expected
            )
            final[field] = any(
                word in str(route.get("query")).lower() for word in expected
            )
        elif field == "refinement":
            # The route uses this signal to carry over constraints. Check the raw decision.
            checks[field] = final[field] = raw.get(field) is expected
        else:
            checks[field] = raw.get(field) == expected
            final[field] = route.get(field) == expected
    return dict(
        raw_checks=checks,
        applied_checks=final,
        raw_refs=model_refs,
        applied_refs=final_refs,
        raw_pass=all(checks.values()),
        applied_pass=all(final.values()),
    )


async def run_one(case: Case) -> dict:
    from app.assistant import turn_runner as tr

    history = conversation(case)
    state = tr.Discussion.restore(history, tr.paper_numbers)
    papers = tr._latest_search_block(history)["papers"]
    fallback = tr.precheck_route(case.message, history, papers)
    result = manifest(case)
    client = tr.get_openai_client()
    # Use the real Responses endpoint and record the router output before
    # application-side validation. Do not count fallback text as a model reply.
    api = client.responses
    original = api.create
    trace = {}

    def observe(**kwargs):
        if trace:
            raise RuntimeError("Only one real request per case is allowed")
        trace["attempted"] = True
        try:
            r = original(**kwargs)
        except Exception as exc:
            trace.update(
                error=type(exc).__name__,
                status=getattr(exc, "status_code", None),
                code=getattr(exc, "code", None),
            )
            raise
        trace.update(
            model_returned=r.model,
            raw_text=r.output_text,
            input_tokens=r.usage.input_tokens,
            output_tokens=r.usage.output_tokens,
        )
        return r

    started = time.monotonic()
    api.create = observe
    try:
        route = await tr.route_turn(
            history,
            case.message,
            papers,
            state=state,
            user_seq=len(history) + 1,
            fallback=fallback,
        )
    finally:
        api.create = original
    result.update(elapsed_s=round(time.monotonic() - started, 3), trace=dict(trace))
    if "raw_text" not in trace:
        result["error"] = trace.get("error", "no_model_response_within_deadline")
        return result
    raw = tr._route_data(trace["raw_text"])
    result.update(
        raw=raw, applied_action=route["action"], **grade(case, raw, route, history)
    )
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--live",
        action="store_true",
        help="Run paid API requests for these fixed cases",
    )
    parser.add_argument(
        "--out", type=Path, help="New JSONL output file for the actual responses"
    )
    parser.add_argument("--case", choices=[c.name for c in cases()], action="append")
    args = parser.parse_args()
    chosen = [c for c in cases() if not args.case or c.name in args.case]
    plan = [manifest(c) for c in chosen]
    if not args.live:
        print(json.dumps(plan, ensure_ascii=False, indent=2))
        return
    if not args.out:
        parser.error("Use --out to retain the individual results")
    from routers.deps import openai_client
    from app.assistant import turn_runner as tr

    if tr.DEFAULT_CONVERSATION_MODEL != "gpt-6.1-sol":
        parser.error("This protocol is for gpt-6.1-sol only")
    openai_client._openai_client = tr.get_openai_client().with_options(
        max_retries=0, timeout=tr.ROUTE_TIMEOUT_SEC
    )
    with args.out.open("x", encoding="utf-8") as out:
        for c in chosen:
            row = asyncio.run(run_one(c))
            print(json.dumps(row, ensure_ascii=False), file=out, flush=True)
            print(
                c.name,
                row.get("error", "ok"),
                row.get("raw_pass"),
                row.get("applied_pass"),
                row["elapsed_s"],
                flush=True,
            )
            if row.get("error") and row["error"] != "no_model_response_within_deadline":
                raise SystemExit(2)


if __name__ == "__main__":
    main()
