"""Offline checks of the live protocol. No provider calls in CI."""

import asyncio
from types import SimpleNamespace

from app.assistant import turn_runner as tr
from scripts.evaluate_live_semantics import cases, conversation, grade, manifest


def test_all_cases_reach_the_router_and_order_pair_flips_the_target():
    plan = {c.name: manifest(c) for c in cases()}
    assert len(plan) == 12
    assert plan["order-a"]["message"] == plan["order-b"]["message"]
    assert plan["order-a"]["comparison"] == (1, 3)
    assert plan["order-b"]["comparison"] == (3, 1)
    assert plan["order-a"]["expected"]["refs"] != plan["order-b"]["expected"]["refs"]
    assert plan["goal-a"]["user_seq"] - 3 > 8


def test_application_fallback_cannot_inflate_raw_model_accuracy():
    c = cases()[0]
    result = grade(
        c,
        {"tool": "answer_from_results", "scope": "focus"},
        {"tool": "answer_from_results", "answer_refs": [2, 4]},
        conversation(c),
    )
    assert result["raw_checks"]["tool"]
    assert not result["raw_pass"] and result["applied_pass"]


def test_routing_and_streaming_share_the_chat_model_and_record_usage(monkeypatch):
    calls, usage = [], []

    def complete(client, **kwargs):
        calls.append(kwargs["model"])
        if kwargs.get("stream"):
            return iter(
                [
                    SimpleNamespace(
                        choices=[
                            SimpleNamespace(delta=SimpleNamespace(content="응답"))
                        ],
                        usage=1,
                    )
                ]
            )
        reply = SimpleNamespace(
            content='{"tool":"answer_from_results","scope":"comparison"}'
        )
        return SimpleNamespace(choices=[SimpleNamespace(message=reply)], usage=1)

    monkeypatch.setattr(tr, "get_openai_client", lambda: None)
    monkeypatch.setattr(tr, "create_chat_completion", complete)
    monkeypatch.setattr(
        tr,
        "record_llm_usage",
        lambda stage, model, counts: usage.append((stage, model)),
    )
    monkeypatch.setattr(tr, "DEFAULT_CONVERSATION_MODEL", "conversation-test-model")
    history = conversation(cases()[0])
    state = tr.Discussion.restore(history, tr.paper_numbers)
    papers = tr._latest_search_block(history)["papers"]
    route = asyncio.run(
        tr.route_turn(
            history, "어느 쪽?", papers, state=state, user_seq=len(history) + 1
        )
    )
    text, model = asyncio.run(tr._speak([], "fallback", lambda event: None))
    assert route["answer_refs"] == [2, 4]
    assert (text, model) == ("응답", "conversation-test-model")
    assert calls == [model, model]
    assert usage == [("assistant_turn", model), ("assistant_stream", model)]
