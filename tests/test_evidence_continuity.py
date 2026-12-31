"""End-to-end evidence checks using owned fixture records and no external model."""

import json

import pytest

from app.assistant import turn_runner
from routers import reviews
from scripts.audit_conversation_evidence import audit_conversations
from tests.test_conversations_api import (
    _bookmark, _events, _papers, _search_response, _summary_numbers, _with_results, env as env,
)
from tests.test_documents import _add, _speak_as, docs as docs


def _scope(events):
    return next(event["block"] for event in events if event.get("block", {}).get("type") == "evidence_scope")


def _text(events):
    return "".join(event.get("delta", "") for event in events)


@pytest.mark.parametrize("count", [20, 50])
def test_whole_set_is_supplied_and_title_only_items_are_disclosed(env, count, monkeypatch):
    papers = _papers(count)
    papers["openalex"][4].pop("abstract")
    env.calls["search_response"] = _search_response(papers)
    cid = env.client.post("/api/conversations", json={"message": "그래프 논문 검색"}).json()["id"]
    _events(env.client, cid)
    _events(env.client, cid, "1번과 3번 비교해 줘")
    _speak_as(monkeypatch, env, f"논문 [1] 및 [{count}]을 확인했어요. 잘못된 근거 [5]")
    events = _events(env.client, cid, "지금 본 두 편만 말고 이번 검색 결과 전체의 공통점은 뭐야?")
    assert _summary_numbers(env) == [f"[{i}]" for i in range(1, count + 1)]
    assert f"[{count}]" in _text(events) and "[5]" not in _text(events)
    assert _scope(events) == {
        "type": "evidence_scope", "scope": "all", "total": count,
        "paper_indices": list(range(1, count + 1)),
        "abstract_indices": [i for i in range(1, count + 1) if i != 5],
        "full_text_indices": [],
    }


def test_all_results_without_any_abstract_does_not_invent_a_comparison(env):
    cid = env.client.post("/api/conversations", json={"message": "그래프 논문 검색"}).json()["id"]
    _events(env.client, cid)
    count = len(env.calls["llm"])
    events = _events(env.client, cid, "검색 결과 전체를 비교해 주세요")
    assert _scope(events)["abstract_indices"] == [] and _scope(events)["paper_indices"] == [1, 2]
    assert "초록이 없어" in _text(events) and len(env.calls["llm"]) == count


def test_explicit_long_range_does_not_drop_the_tail(env):
    env.calls["search_response"] = _search_response(_papers(50))
    cid = env.client.post("/api/conversations", json={"message": "그래프 논문 검색"}).json()["id"]
    _events(env.client, cid)
    events = _events(env.client, cid, "1번부터 50번까지 각각 한 줄로 정리해 줘")
    assert _scope(events)["paper_indices"] == list(range(1, 51))
    assert _summary_numbers(env)[-1] == "[50]"


def test_full_text_scope_is_retained_on_reload(env):
    cid = _with_results(env)
    env.calls["paper_text"] = "원문을 직접 검토할 수 있는 예시"
    events = _events(env.client, cid, "2번 핵심 내용 설명해줘")
    scope = _scope(events)
    assert scope["paper_indices"] == [2] and scope["full_text_indices"] == [2]
    assert scope in env.client.get(f"/api/conversations/{cid}").json()["turns"][-1]["blocks"]


def _mixed(env, kind, monkeypatch):
    cid = _with_results(env)
    _events(env.client, cid, "1번과 3번 비교해 줘")
    env.bookmarks[:] = [_bookmark("owned", "저장 자료", "q", [], report="저장한 근거")]
    monkeypatch.setattr(reviews, "resolve_owned_completed_review", lambda session_id, principal: {
        "id": session_id, "title": "저장 자료", "report_markdown": "저장한 근거", "papers": [],
    })
    ref = {"kind": kind, "id": "owned", "search_seq": 2, "paper_indices": [2]}
    _events(env.client, cid, {"message": "저장한 자료와 2번을 비교해 줘", "research_ref": ref})
    return cid


@pytest.mark.parametrize(("kind", "label"), [("bookmark", "B1"), ("review", "R1")])
def test_repeated_comparison_reuses_the_actual_pair_and_checks_both_citations(env, monkeypatch, kind, label):
    cid = _mixed(env, kind, monkeypatch)
    _speak_as(monkeypatch, env, "검색 논문 [2]만 인용", f"저장 자료 [{label}]와 논문 [2]")
    events = _events(env.client, cid, "그 둘의 비용은?")
    assert _scope(events)["inherited"] and _scope(events)["paper_indices"] == [2]
    assert "저장한 근거" in str(env.calls["llm"][-1])
    assert "[2] Paper 2" in str(env.calls["llm"][-1]) and "[3] Paper 3" not in str(env.calls["llm"][-1])
    assert "근거 인용을 확인하지 못했습니다" in _text(events)
    env.calls["route"] = json.dumps({"tool": "answer_from_results", "scope": "comparison"})
    events = _events(env.client, cid, "성능 격차는?")
    assert _text(events) == f"저장 자료 [{label}]와 논문 [2]"
    assert _scope(events)["inherited"]
    turns = env.client.get(f"/api/conversations/{cid}").json()["turns"]
    metrics = audit_conversations([{"turns": turns}])["metrics"]
    assert metrics["mixed_comparison_count"] == 3
    assert metrics["mixed_comparison_with_all_sources_cited_count"] == 1


def test_deleted_saved_source_cannot_be_replaced_by_an_older_pair(env, monkeypatch):
    cid = _mixed(env, "bookmark", monkeypatch)
    env.bookmarks.clear()
    before = len(env.calls["llm"])
    events = _events(env.client, cid, "그 둘의 한계는?")
    assert len(env.calls["llm"]) == before
    assert "다시 선택" in _text(events) or "다시 선택" in events[-1].get("error", "")


def test_explicit_rank_and_new_search_end_the_mixed_comparison(env, monkeypatch):
    cid = _mixed(env, "review", monkeypatch)
    events = _events(env.client, cid, "4번 핵심 내용 설명해줘")
    assert _scope(events)["paper_indices"] == [4]
    assert "저장한 근거" not in str(env.calls["llm"][-1])
    env.calls["route"] = '{"tool":"search_papers","query":"다른 주제"}'
    _events(env.client, cid, "다른 연구를 찾아 줘")
    env.calls["route"] = '{"tool":"answer_from_results","scope":"comparison"}'
    assert _events(env.client, cid, "그 둘의 한계는?")[-1]["done"]["intent"] == "clarify"


def test_document_comparison_uses_selected_papers_and_distinguishes_partial_pages(docs, monkeypatch):
    cid = _with_results(docs)
    doc_id = _add(docs, pages=["x" * 16000] * 10).json()["id"]
    _speak_as(monkeypatch, docs, "근거 [P8][2] [P9] [4]", "다시 [2]", "후속 [P1, P8][2]", "이 원고만 [P1]")
    ref = {"kind": "document", "id": doc_id, "search_seq": 2, "paper_indices": [2]}
    events = _events(docs.client, cid, {"message": "내 PDF와 2번 비교", "research_ref": ref})
    block = events[0]["block"]
    assert block["read_pages"] == 7 and block["partial_page"] == 8
    assert _scope(events)["paper_indices"] == [2]
    assert "[P8][2]" in _text(events) and "[P9]" not in _text(events) and "[4]" not in _text(events)
    assert "8쪽" in str(docs.calls["llm"][-1]) and "[2] Paper 2" in str(docs.calls["llm"][-1])
    assert "[3] Paper 3" not in str(docs.calls["llm"][-1])
    pinned = {"kind": "document", "id": doc_id}
    events = _events(docs.client, cid, {"message": "그 둘은 어떤 차이가 있어?", "research_ref": pinned})
    assert _scope(events)["inherited"]
    assert "PDF" in _text(events) and "인용" in _text(events)
    events = _events(docs.client, cid, {"message": "그 둘의 비용도 비교해 줘", "research_ref": pinned})
    assert _scope(events)["inherited"] and _scope(events)["paper_indices"] == [2]
    assert _text(events) == "후속 [P1][P8][2]"
    events = _events(docs.client, cid, {"message": "이 PDF만 설명해 줘", "research_ref": pinned})
    assert not any(e.get("block", {}).get("type") == "evidence_scope" for e in events)
    assert "[2] Paper 2" not in str(docs.calls["llm"][-1])


def test_detached_document_is_not_reopened_for_a_pronoun(docs, monkeypatch):
    cid = _with_results(docs)
    doc_id = _add(docs, title="첫 논문").json()["id"]
    _speak_as(monkeypatch, docs, "근거 [P1][2]", "보내면 안 되는 원문")
    _events(docs.client, cid, {"message": "이 원고와 2번 비교", "research_ref": {
        "kind": "document", "id": doc_id, "search_seq": 2, "paper_indices": [2],
    }})
    before = len(docs.calls["llm"])
    events = _events(docs.client, cid, "그 둘의 차이는?")
    assert events[-1]["done"]["intent"] == "clarify"
    assert "PDF" in _text(events)
    assert len(docs.calls["llm"]) == before


def test_a_different_document_never_reuses_the_prior_selection(docs, monkeypatch):
    cid = _with_results(docs)
    doc_a = _add(docs, title="첫 논문").json()["id"]
    doc_b = _add(docs, title="둘째 논문").json()["id"]
    _speak_as(monkeypatch, docs, "근거 [P1][2]", "바뀐 논문 [P1]")
    _events(docs.client, cid, {"message": "이 원고와 2번 비교", "research_ref": {
        "kind": "document", "id": doc_a, "search_seq": 2, "paper_indices": [2],
    }})
    events = _events(docs.client, cid, {"message": "그 둘의 차이는?", "research_ref": {"kind": "document", "id": doc_b}})
    assert events[0]["block"]["id"] == doc_b
    assert not any(e.get("block", {}).get("type") == "evidence_scope" for e in events)
    assert "[2] Paper 2" not in str(docs.calls["llm"][-1])


def test_two_is_ambiguous_when_three_sources_were_compared(env):
    cid = _with_results(env)
    env.bookmarks[:] = [_bookmark("owned", "자료", "q", [], report="원문")]
    _events(env.client, cid, {"message": "비교", "research_ref": {
        "kind": "bookmark", "id": "owned", "search_seq": 2, "paper_indices": [2, 3],
    }})
    before = len(env.calls["llm"])
    events = _events(env.client, cid, "그 둘의 특징은?")
    assert events[-1]["done"]["intent"] == "clarify"
    assert len(env.calls["llm"]) == before
