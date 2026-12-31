"""Mixed-source comparisons must retain active conditions and isolate personal papers."""

import json

from app.assistant import turn_runner as tr
from tests.test_conversations_api import _bookmark, _events, _with_results, env as env
from tests.test_documents import _add, _speak_as, docs as docs


def _start(env):
    cid = _with_results(env)
    env.calls["route"] = json.dumps({
        "tool": "answer_from_results", "scope": "subset", "paper_indices": [2], "constraint_turns": [3],
    })
    _events(env.client, cid, "연구용 질의는 320개이고 GPU 한 장만 사용합니다. 가능할까요?")
    env.bookmarks[:] = [_bookmark("owned", "실험 원문", "", [], report="평가 근거")]
    return cid, {"kind": "bookmark", "id": "owned", "search_seq": 2, "paper_indices": [2]}


def _prompt(env):
    return "\n".join(str(m["content"]) for m in env.calls["llm"][-1])


def test_saved_comparison_recovers_active_goal_even_beyond_recent_history(env):
    cid, ref = _start(env)
    _events(env.client, cid, {"message": "저장한 자료와 2번의 비용 비교", "research_ref": ref})
    assert "질의는 320개" in _prompt(env)
    for _ in range(5):
        _events(env.client, cid, "그 둘의 지연시간은?")
    prompt = _prompt(env)
    assert prompt.count("질의는 320개") == 1
    assert "저장한 자료와 2번의 비용 비교" in prompt
    assert "[2] Paper 2" in prompt and "[1] Paper 1" not in prompt


def test_semantic_correction_survives_repeated_mixed_answers_and_does_not_resurface(env):
    cid, ref = _start(env)
    _events(env.client, cid, {"message": "저장한 자료와 2번의 비용 비교", "research_ref": ref})
    env.calls["route"] = json.dumps({
        "tool": "answer_from_results", "scope": "comparison", "constraint_turns": [7, 2, 999],
        "correction": "앞 조건을 취소합니다",
    })
    _events(env.client, cid, "앞 조건을 취소합니다. CPU만 사용하는 상황에서 비용은?")
    for _ in range(4):
        _events(env.client, cid, "그 둘의 차이는?")
    prompt = _prompt(env)
    assert prompt.count("CPU만 사용하는") == 1
    assert "GPU 한 장" not in prompt
    state = env.db.get_conversation(cid, "alice", "inc-a")["turns"][-1]["answer_context"]
    assert state["constraints"] == [7] and state["mixed_request_seq"] == 5
    env.calls["route"] = '{"tool":"search_papers","query":"새 분야"}'
    _events(env.client, cid, "별개로 로봇 분야 논문 찾아줘")
    _events(env.client, cid, {"message": "다시 비교해 줘", "research_ref": {**ref, "search_seq": 18}})
    assert "CPU만 사용하는" not in _prompt(env)


def test_mixed_paper_never_includes_another_documents_question(docs, monkeypatch):
    cid, _ = _start(docs)
    doc_a = _add(docs, title="첫 원고").json()["id"]
    doc_b = _add(docs, title="둘째 원고").json()["id"]
    _speak_as(monkeypatch, docs, "비공개 첫 답변 [P1]", "둘째 답변 [P2][2]", "후속 [P1][2]")
    for name, doc in (("이전 원고 전용표식", doc_a), ("현재 원고 기준", doc_b)):
        _events(docs.client, cid, {"message": name, "research_ref": {
            "kind": "document", "id": doc, "search_seq": 2, "paper_indices": [2],
        }})
    assert "이전 원고 전용표식" not in _prompt(docs)
    _events(docs.client, cid, {"message": "그 둘의 차이", "research_ref": {"kind": "document", "id": doc_b}})
    prompt = _prompt(docs)
    assert "이전 원고 전용표식" not in prompt and "비공개 첫 답변" not in prompt
    assert "현재 원고 기준" in prompt and "질의는 320개" in prompt


def test_mixed_context_does_not_lose_long_conditions_or_unretire_them():
    history = [
        {"role": "user", "seq": 1, "content": "검색"},
        {"role": "assistant", "seq": 2, "blocks": [{"type": "search_results", "papers": [{}]}]},
        {"role": "user", "seq": 3, "content": "폐기된 제약"},
        {"role": "assistant", "seq": 4, "answer_context": {"search_seq": 2, "constraints": [3]}},
        {"role": "user", "seq": 5, "content": "새 조건 " + "가" * 600 + "추론 70ms"},
        {"role": "assistant", "seq": 6, "answer_context": {"search_seq": 2, "constraints": [5]}},
        {"role": "user", "seq": 7, "content": "비교", "blocks": [{
            "type": "research_ref", "kind": "review", "id": "r", "search_seq": 2, "paper_indices": [1],
        }]},
        {"role": "assistant", "seq": 8, "blocks": [{"type": "review_ref", "session_id": "r"}],
         "answer_context": {"mixed_request_seq": 7}},
    ]
    state = tr.Discussion.restore(history, tr.paper_numbers)
    assert state.retired == (3,)
    assert "폐기된 제약" not in str(state.recent(history))
    assert "추론 70ms" in state.mixed_context(history, 7, state.constraints)


def test_explicit_full_withdrawal_in_pair_question_retires_the_old_condition(env):
    cid, ref = _start(env)
    _events(env.client, cid, {"message": "저장 자료와 2번 비교", "research_ref": ref})
    _events(env.client, cid, "이전 조건은 모두 취소하지 말고 그 둘의 비용은?")
    assert "GPU 한 장" in _prompt(env)
    _events(env.client, cid, "이전 조건은 모두 취소하고 그 둘의 비용은?")
    assert "GPU 한 장" not in _prompt(env)
    _events(env.client, cid, "그 둘의 지연시간은?")
    assert "GPU 한 장" not in _prompt(env)
    assert "평가 근거" in _prompt(env) and "[2] Paper 2" in _prompt(env)
