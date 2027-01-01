"""Transport recovery and explicit cancellation of the intended assistant turn."""

import asyncio
import threading

from fastapi.testclient import TestClient

from app.assistant import turn_runner
from tests.test_conversations_api import _bookmark, _events, env as env


def test_stop_matches_the_owned_running_turn_and_preserves_partial_output(env, monkeypatch):
    entered = threading.Event()
    cancelled = threading.Event()

    async def blocking_llm(messages, emit):
        emit({"delta": "일부 답변"})
        entered.set()
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            cancelled.set()
            raise

    monkeypatch.setattr(turn_runner, "stream_llm", blocking_llm)
    with TestClient(env.client.app) as client:
        cid = client.post("/api/conversations", json={"message": "RAG 논문"}).json()["id"]
        url = f"/api/conversations/{cid}"
        streams = []
        thread = threading.Thread(target=lambda: streams.append(client.post(f"{url}/turns", json={})))
        thread.start()
        try:
            assert entered.wait(5)
            current = client.get(url).json()["turns"][-1]
            stop_url = f"{url}/turns/{current['id']}/stop"
            assert env.other.post(stop_url).status_code == 404
            assert client.post(f"{url}/turns/outdated/stop").status_code == 409
            assert not cancelled.is_set()
            assert client.post(stop_url).status_code == 200
            assert cancelled.wait(5)
            thread.join(5)
            assert not thread.is_alive()
            assert f": turn {current['seq']} {current['id']}" in streams[0].text
            assert client.post(stop_url).status_code == 409
            stopped = client.get(url).json()["turns"][-1]
            assert stopped["id"] == current["id"] and stopped["status"] == "error"
            assert stopped["stopped"] and "일부 답변" in stopped["content"]
            assert all(block["type"] != "_stopped_partial" for block in stopped["blocks"])
        finally:
            if thread.is_alive():
                client.post(f"{url}/turns/{client.get(url).json()['turns'][-1]['id']}/stop")
                thread.join(5)


def test_stop_does_not_claim_a_detached_or_already_finished_task(env):
    cid = env.client.post("/api/conversations", json={"message": "질문"}).json()["id"]
    turn = env.db.append_turn(cid, "assistant", "", status="running")
    url = f"/api/conversations/{cid}/turns/{turn['id']}/stop"
    assert env.client.post(url).status_code == 409
    assert env.client.get(f"/api/conversations/{cid}").json()["turns"][-1]["status"] == "running"


def test_retry_uses_original_ordered_research_selection(env, monkeypatch):
    env.bookmarks[:] = [_bookmark("bk", "선택한 연구", "q", [], report="본문")]
    cid = env.client.post("/api/conversations", json={"message": "그래프 검색"}).json()["id"]
    _events(env.client, cid)
    ref = {"kind": "bookmark", "id": "bk", "search_seq": 2, "paper_indices": [2, 1]}
    seen = []

    async def capture(db, conversation_id, turn_id, principal, history, emit, research_ref=None, private=False, fast_mode=False):
        assert not private and not fast_mode
        seen.append(research_ref)
        db.finish_turn(turn_id, "", [], None, "error", None, None)
        emit({"error": "연결 오류"})

    monkeypatch.setattr(turn_runner, "run_turn", capture)
    _events(env.client, cid, {"message": "비교", "research_ref": ref})
    _events(env.client, cid)
    assert len(seen) == 2 and seen[0] == seen[1]
    assert all(seen[1][key] == value for key, value in ref.items())
    env.bookmarks.clear()
    assert env.client.post(f"/api/conversations/{cid}/turns", json={}).status_code == 404
    assert len(seen) == 2


def test_incomplete_or_noninteger_selection_is_rejected(env):
    cid = env.client.post("/api/conversations", json={"message": "질문"}).json()["id"]
    for invalid in [
        {"search_seq": 2},
        {"paper_indices": [1]},
        {"search_seq": True, "paper_indices": [1]},
        {"search_seq": 2, "paper_indices": ["2"]},
        {"search_seq": 2, "paper_indices": [turn_runner.MAX_BLOCK_PAPERS + 1]},
    ]:
        response = env.client.post(f"/api/conversations/{cid}/turns", json={
            "message": "비교", "research_ref": {"kind": "bookmark", "id": "bk", **invalid},
        })
        assert response.status_code == 422
    assert len(env.client.get(f"/api/conversations/{cid}").json()["turns"]) == 1
