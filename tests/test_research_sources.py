"""A pinned source can be compared only with explicitly selected search papers."""

import pytest

from app.assistant import turn_runner
from routers import reviews
from tests.test_conversations_api import PAPERS, _bookmark, _events, _search_response, env as env


def _searched(env):
    # A numeric content citation requires more than a title and year.
    env.calls["search_response"] = _search_response({
        provider: [dict(paper, abstract="근거 " + paper["title"]) for paper in papers]
        for provider, papers in PAPERS.items()
    })
    env.bookmarks[:] = [_bookmark("saved", "저장한 연구", "q", [], report="고정 자료 원문")]
    cid = env.client.post("/api/conversations", json={"message": "그래프 검색"}).json()["id"]
    _events(env.client, cid)
    turn = env.client.get(f"/api/conversations/{cid}").json()["turns"][-1]
    assert any(block["type"] == "search_results" for block in turn["blocks"])
    return cid, {"kind": "bookmark", "id": "saved", "search_seq": turn["seq"], "paper_indices": [2]}


@pytest.mark.parametrize(("kind", "label"), [("bookmark", "B1"), ("review", "R1")])
def test_compare_only_requested_sources(env, monkeypatch, kind, label):
    cid, ref = _searched(env)
    ref["kind"] = kind
    monkeypatch.setattr(reviews, "resolve_owned_completed_review", lambda session_id, principal: {
        "id": session_id, "title": "저장한 연구", "report_markdown": "고정 자료 원문", "papers": [],
    })

    async def stream(messages, emit):
        env.calls["llm"].append(messages)
        text = f"저장 자료 [{label}]와 비교 [2] 잘못된 번호 [1]"
        emit({"delta": text})
        return text

    monkeypatch.setattr(turn_runner, "stream_llm", stream)
    events = _events(env.client, cid, {"message": "2번과 비교해 줘", "research_ref": ref})
    assert events[-1]["done"]["intent"] == ("answer_from_bookmarks" if kind == "bookmark" else "answer_from_review")
    text = "".join(event.get("delta", "") for event in events)
    assert f"[{label}]" in text and "[2]" in text and "[1]" not in text
    context = "\n".join(entry["content"] for entry in env.calls["llm"][-1][1:-1])
    assert "고정 자료 원문" in context and "[2] B" in context and "[1] A" not in context
    sent = env.client.get(f"/api/conversations/{cid}").json()["turns"][-2]
    assert sent["blocks"] == [{"type": "research_ref", **ref}]


def test_reject_invalid_source_combinations_before_appending(env):
    cid, ref = _searched(env)
    base = f"/api/conversations/{cid}"
    before = env.client.get(base).json()["turns"]
    for change, code in [({"search_seq": 99}, 409), ({"paper_indices": [3]}, 409),
                         ({"paper_indices": [1, 1]}, 422), ({"paper_indices": [0]}, 422),
                         ({"paper_indices": list(range(1, 10))}, 422)]:
        response = env.client.post(base + "/turns", json={"message": "비교", "research_ref": {**ref, **change}})
        assert response.status_code == code
    assert env.client.post("/api/conversations", json={"message": "새 비교", "research_ref": ref}).status_code == 422
    assert env.client.get(base).json()["turns"] == before
