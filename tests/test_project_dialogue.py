"""Real project, SSE, bookmark and workspace boundary. Only model/search providers are substituted."""
import json
from types import SimpleNamespace

import pytest

from app.assistant import turn_runner as runner
from routers.deps.storage import _get_bookmark_db, _get_conversation_db
from tests.test_bookmark_user_scoped_access import _auth

pytestmark = pytest.mark.asyncio
PROJECTS = "/api/me/research-projects"
START = PROJECTS + "/conversations"
THREADS = "/api/conversations/"


async def ask(client, headers, cid, message=None):
    response = await client.post(THREADS + cid + "/turns", headers=headers,
                                 json={} if message is None else {"message": message})
    assert response.status_code == 200, response.text
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert events[-1].get("done"), events
    return events[-1]["done"]["intent"]


@pytest.fixture
def providers(monkeypatch):
    calls = {"search": [], "writer": [], "router": []}

    async def search(query, username, *args, **kwargs):
        calls["search"].append((query, kwargs["save_papers"]))
        papers = [{"title": f"Solar energy {i}", "authors": ["R"], "result_key": f"k{i}",
                   "source": "openalex", "abstract": f"Solar forecasts under cloudy skies, experiment {i}.",
                   "openalex_id": f"W{i}", "not_a_paper_field": "discard-me"} for i in (1, 2)]
        return SimpleNamespace(results={"openalex": papers}, query_analysis={}, metadata={},
                               degraded=None, query_hash="solar")

    async def graph(papers):
        return {"nodes": [], "edges": []}

    async def reply(messages, emit):
        calls["writer"].append(messages)
        text = "실험 조건은 어떻게 정할까요?" if "공동 연구" not in messages[0]["content"] else "비교 [1] [2]"
        emit({"delta": text})
        return text

    def route(*args, **kwargs):
        messages = kwargs["messages"]
        calls["router"].append(messages)
        data = {"tool": "search_papers", "query": "solar forecasting"}
        if "비교" in messages[-1]["content"].split("새 메시지: ")[-1]:
            data = {"tool": "answer_from_results", "scope": "subset", "paper_indices": [1, 2]}
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(data)))])

    monkeypatch.setattr(runner, "run_search", search)
    monkeypatch.setattr(runner, "stream_llm", reply)
    monkeypatch.setattr(runner, "build_graph", graph)
    monkeypatch.setattr(runner, "create_chat_completion", route)
    monkeypatch.setattr(runner, "get_openai_client", lambda: None)
    return calls


async def test_project_entry_atomic_and_private(client, auth_headers):
    alice, bob = _auth("alice"), _auth("bob")
    p = (await client.post(PROJECTS, headers=alice, json={"name": "Solar", "findings": "private"})).json()
    body = {"message": "  실험을 설계하자  ", "project_id": p["id"], "project_revision": 1}
    assert (await client.post(START, headers=bob, json=body)).status_code == 404
    assert (await client.post(START, json=body)).status_code == 401
    for invalid in ({"message": "test"}, dict(body, message="   "), dict(body, new_project=True),
                    dict(body, project_revision=True), dict(body, mode="delete")):
        assert (await client.post(START, headers=alice, json=invalid)).status_code == 422
    new = await client.post(START, headers=alice, json=body)
    assert new.status_code == 201, new.text
    assert new.headers["cache-control"] == "private, no-store"
    assert (await client.post(START, headers=alice, json=body)).status_code == 409
    cid = new.json()["id"]
    assert len((await client.get("/api/me/conversations", headers=alice)).json()) == 1
    record = (await client.get(THREADS + cid, headers=alice)).json()
    assert record["project"] == {"id": p["id"], "revision": 2, "name": "Solar"}
    assert record["turns"][0]["content"] == "실험을 설계하자" and "private" not in str(record)
    assert (await client.get(THREADS + cid, headers=bob)).status_code == 404
    assert (await client.put(PROJECTS + "/" + p["id"] + "?revision=2", headers=alice,
                             json={"name": "detached"})).status_code == 200
    assert "project" not in (await client.get(THREADS + cid, headers=alice)).json()


async def test_discuss_search_compare_save_and_verify(client, auth_headers, providers):
    h = auth_headers
    start = await client.post(START, headers=h, json={"message": "흐린 날 태양광 발전량 예측", "mode": "discuss",
                                                     "new_project": True})
    assert start.status_code == 201, start.text
    cid = start.json()["id"]
    target = PROJECTS + "/" + start.json()["project_id"]
    assert await ask(client, h, cid) == "chat"
    assert not providers["router"] and not providers["search"]
    assert "연구자와 함께" in providers["writer"][0][0]["content"]
    assert await ask(client, h, cid, "관련 논문도 찾아줘") == "search"
    assert "흐린 날" in str(providers["router"]) and providers["search"] == [("solar forecasting", False)]
    assert await ask(client, h, cid, "1번과 2번을 비교해줘") == "answer"
    assert len(providers["search"]) == 1
    body = {"conversation_id": cid, "project_revision": 1, "search_seq": 4, "paper_indices": [2, 1]}
    for bad in ({"paper_indices": [3]}, {"paper_indices": [1, 1]}, {"search_seq": 2},
                {"project_revision": 2}, {"conversation_id": "foreign"}, {"abstract": "injected"}):
        result = await client.post(target + "/papers", headers=h, json={**body, **bad})
        assert result.status_code in (404, 409, 422), result.text
    assert (await client.post(target + "/papers", headers=_auth("bob"), json=body)).status_code == 404
    assert len((await client.get(PROJECTS, headers=h)).json()[0]["entries"]) == 1
    saved = await client.post(target + "/papers", headers=h, json=body)
    assert saved.status_code == 200, saved.text
    bookmarks = saved.json()["bookmark_ids"]
    assert saved.json()["project_revision"] == 2
    first = _get_bookmark_db().get_by_id(bookmarks[0])
    assert "discard-me" not in str(first) and first["papers"][0]["abstract"].endswith("2.")
    repeat = await client.post(target + "/papers", headers=h, json={**body, "project_revision": 2})
    assert repeat.json() == saved.json()
    check = await client.post(target + "/workspace/agent/workflow", headers=h, json={
        "revision": 0, "project_revision": 2, "goal": "Solar forecasts",
        "sources": [{"kind": "bookmark", "id": key} for key in bookmarks],
    })
    assert check.status_code == 200, check.text
    assert check.json()["evidence"] and check.json()["external_calls"] == 0
    assert await ask(client, h, cid, "새로운 논문 검색해 줘") == "search"
    assert (await client.post(target + "/papers", headers=h, json={**body, "project_revision": 2})).status_code == 409


async def test_explicit_search_does_not_send_project_notes(client, auth_headers, providers):
    h = auth_headers
    p = (await client.post(PROJECTS, headers=h, json={"name": "private-title", "questions": "private-note"})).json()
    entry = await client.post(START, headers=h, json={"project_id": p["id"], "project_revision": 1,
                                                     "message": "solar forecasting", "mode": "search"})
    assert await ask(client, h, entry.json()["id"]) == "search"
    assert not providers["router"] and providers["search"] == [("solar forecasting", False)]
    assert "private-" not in str(providers)
    assert _get_conversation_db().owned_project(p["id"], "other", "incarnation") is None


async def test_anchored_paper_discussion_never_reinterprets_an_old_rank(client, auth_headers, providers):
    h = auth_headers
    question = "Forecasting solar energy under cloud cover"
    item = (await client.post(START, headers=h, json={"message": question, "new_project": True,
                                                     "mode": "search"})).json()
    cid = item["id"]
    assert (await client.get(PROJECTS, headers=h)).json()[0]["questions"] == question
    assert await ask(client, h, cid) == "search"
    conv = (await client.get(THREADS + cid, headers=h)).json()
    result = conv["turns"][-1]
    ref = {"kind": "results", "id": result["id"], "search_seq": result["seq"], "paper_indices": [2, 1]}
    url = THREADS + cid + "/turns"
    for change, status in [({"id": "wrong"}, 409), ({"paper_indices": [3]}, 409),
                           ({"paper_indices": [1, 1]}, 422), ({"search": True}, 422)]:
        rejected = await client.post(url, headers=h, json={"message": "조건", "research_ref": {**ref, **change}})
        assert rejected.status_code == status
    prompt = {"message": "이 자료로 실험 설계해줘", "research_ref": ref}
    response = await client.post(url, headers=h, json=prompt)
    assert response.status_code == 200, response.text
    before = (await client.get(THREADS + cid, headers=h)).json()["turns"]
    assert len(before) == 4 and before[-1]["intent"] == "answer"
    assert next(b for b in before[-1]["blocks"] if b["type"] == "evidence_scope")["paper_indices"] == [2, 1]
    assert not providers["router"] and len(providers["search"]) == 1
    assert question in str(providers["writer"][-1])
    assert await ask(client, h, cid, "다른 주제의 새로운 논문 찾아줘") == "search"
    assert (await client.post(url, headers=h, json=prompt)).status_code == 409
    assert len((await client.get(THREADS + cid, headers=h)).json()["turns"]) == 6


async def test_project_write_failure_leaves_no_unlinked_bookmarks(client, auth_headers, providers, monkeypatch):
    h = auth_headers
    item = (await client.post(START, headers=h, json={"message": "solar", "new_project": True,
                                                     "mode": "search"})).json()
    assert await ask(client, h, item["id"]) == "search"
    url = PROJECTS + "/" + item["project_id"] + "/papers"
    payload = {"conversation_id": item["id"], "project_revision": 1, "search_seq": 2, "paper_indices": [1, 2]}
    old = _get_bookmark_db().get_all()
    with monkeypatch.context() as ctx:
        ctx.setattr(_get_conversation_db(), "write_project", lambda *args: None)
        assert (await client.post(url, headers=h, json=payload)).status_code == 409
    assert _get_bookmark_db().get_all() == old
    assert (await client.post(url, headers=h, json=payload)).status_code == 200


async def test_unavailable_router_never_sends_raw_private_discussion_to_search(client, auth_headers, providers, monkeypatch):
    h = auth_headers
    entry = (await client.post(START, headers=h, json={"new_project": True, "message": "연구 가설을 고쳐보자"})).json()
    def unavailable(*args, **kwargs):
        raise TimeoutError
    monkeypatch.setattr(runner, "create_chat_completion", unavailable)
    assert await ask(client, h, entry["id"]) == "chat"
    assert await ask(client, h, entry["id"], "조건은 한 달로 할게") == "chat"
    assert not providers["search"]
    assert "연구 가설" in str(providers["writer"][-1])


async def test_local_dialogue_measurement_uses_saved_pairs_and_masks_followups(client, auth_headers, providers):
    h = auth_headers
    entry = (await client.post(START, headers=h, json={"message": "저장한 실험 결과를 검토해 줘.", "new_project": True})).json()
    cid = entry["id"]
    assert await ask(client, h, cid) == "project_measurement"
    assert not providers["router"] and not providers["writer"]
    path = PROJECTS + "/" + entry["project_id"] + "/workspace"
    saved = await client.put(path + "?revision=0", headers=h, json={
        "cards": [], "document_ids": [], "baseline": "private-control", "hypothesis": "private-hypothesis",
        "controls": "동일 데이터", "success_criteria": "1%p",
        "experiment": {"candidate": "private-candidate", "metric": "Recall", "unit": "%", "direction": "higher",
                       "minimum_gain": "1", "repetitions": 2, "runs": [
                           {"baseline": "71", "candidate": "76"}, {"baseline": "73", "candidate": "72"}]},
    })
    assert saved.status_code == 200, saved.text
    assert await ask(client, h, cid, "우리 프로젝트의 실험값 비교해 주세요") == "project_measurement"
    conv = (await client.get(THREADS + cid, headers=h)).json()
    answer = conv["turns"][-1]["content"]
    assert "72%" in answer and "74%" in answer and "+2%p" in answer
    assert "수치 목표 충족" in answer and "하락 1회" in answer and "private-" not in str(conv)
    assert not any(providers.values())
    assert (await client.get(path, headers=h)).json()["revision"] == 1
    assert await ask(client, h, cid, "태양광 예측 관련 논문 검색해 줘") == "search"
    assert all(text not in str(providers) for text in ["private-", "72%", "74%", "+2%p"])
    assert (await client.delete(PROJECTS + "/" + entry["project_id"] + "?revision=1", headers=h)).status_code == 200
    assert await ask(client, h, cid, "실험 결과 어때?") == "project_measurement"
    assert "확인할 수 없" in (await client.get(THREADS + cid, headers=h)).json()["turns"][-1]["content"]
