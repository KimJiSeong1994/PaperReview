"""Questions about the user's own PDF: storage, ownership, grounding and what must not leak."""

import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.assistant import turn_runner
from app.assistant.documents import PRIVATE_ANSWER, PRIVATE_QUESTION, document_context
from app.assistant.evidence import CitationStream
from routers import bookmarks, documents
from routers.deps.auth import AuthenticatedPrincipal, get_authenticated_principal
from routers.deps.middleware import limiter
from src.storage.conversation_db import ConversationDB
from tests.test_conversations_api import _CurrentUsers, _events, _until_learned, env  # noqa: F401  (fixture)

SECRET = "비공개표식 SECRETMETHOD"
PAGES = [f"제목 {SECRET} " + "본문 " * 100, "방법 " * 60, "결과 정확도 91.2% " * 20]


@pytest.fixture
def docs(env, monkeypatch):  # noqa: F811
    monkeypatch.setattr(documents, "_get_conversation_db", lambda: env.db)
    monkeypatch.setattr(bookmarks, "_get_user_db", lambda: _CurrentUsers({("alice", "inc-a"), ("alice", "inc-b")}))

    def client(username, incarnation):
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(documents.router)
        app.dependency_overrides[get_authenticated_principal] = lambda: AuthenticatedPrincipal(username, incarnation)
        return TestClient(app)

    env.docs, env.docs_reborn, env.docs_deleted = client("alice", "inc-a"), client("alice", "inc-b"), client("gone", "x")
    return env


def _add(env, title="내 원고", pages=PAGES, **extra):  # noqa: F811
    return env.docs.post("/api/documents", json={"title": title, "pages": pages, "page_count": len(pages), **extra})


def _ask(env, document_id, message="정확도는?", **ref):  # noqa: F811
    body = {"message": message, "research_ref": {"kind": "document", "id": document_id, **ref}}
    created = env.client.post("/api/conversations", json=body)
    assert created.status_code == 201
    return created.json()["id"]


def _speak_as(monkeypatch, env, *replies):  # noqa: F811
    queue = list(replies)

    async def llm(messages, emit):
        env.calls["llm"].append(messages)
        reply = queue.pop(0)
        for char in reply:
            emit({"delta": char})
        return reply

    monkeypatch.setattr(turn_runner, "stream_llm", llm)


def _age(db, document_id, days):
    conn = db._connect()
    conn.execute("UPDATE documents SET last_used_at = ? WHERE id = ?",
                 ((datetime.now(timezone.utc) - timedelta(days=days)).isoformat(), document_id))
    conn.commit()
    conn.close()


def test_store_list_delete_and_ownership(docs):
    saved = _add(docs)
    assert saved.status_code == 201
    doc = saved.json()
    assert doc["page_count"] == 3 and "pages" not in doc
    assert [d["id"] for d in docs.docs.get("/api/me/documents").json()] == [doc["id"]]
    assert SECRET not in docs.docs.get("/api/me/documents").text
    # A re-registered account of the same name sees and deletes nothing.
    assert docs.docs_reborn.get("/api/me/documents").json() == []
    assert docs.docs_reborn.delete(f"/api/documents/{doc['id']}").status_code == 404
    assert docs.docs_deleted.post("/api/documents", json={
        "title": "t", "pages": PAGES, "page_count": 3}).status_code == 401
    other = docs.other.post("/api/conversations", json={
        "message": "q", "research_ref": {"kind": "document", "id": doc["id"]}})
    assert other.status_code == 404
    assert docs.docs.delete(f"/api/documents/{doc['id']}").json() == {"ok": True}
    assert docs.db.use_document(doc["id"], "alice", "inc-a") is None


def test_limits(docs):
    assert _add(docs, pages=["  \n "]).status_code == 422  # a scan has no text
    assert _add(docs, pages=["가" * (documents.MAX_PAGE_CHARS + 1)]).status_code == 422
    assert _add(docs, pages=["가" * documents.MAX_PAGE_CHARS] * 11).status_code == 413
    for _ in range(documents.MAX_DOCUMENTS):
        assert docs.db.add_document("alice", "inc-a", "t", PAGES, 3, max_documents=20)
    assert _add(docs).status_code == 409  # never evicts an older document silently


def test_documents_expire_30_days_after_last_use(docs, tmp_path):
    fresh, stale = _add(docs).json()["id"], _add(docs).json()["id"]
    _age(docs.db, fresh, 29)
    _age(docs.db, stale, 31)
    assert [d["id"] for d in docs.docs.get("/api/me/documents").json()] == [fresh]
    assert docs.db.use_document(stale, "alice", "inc-a") is None
    assert docs.db.use_document(fresh, "alice", "inc-a")["pages"] == PAGES
    assert docs.db.purge_documents() == 1  # every account, without its owner returning
    _age(docs.db, fresh, 31)
    assert docs.db.purge_documents() == 1


def test_account_deletion_removes_documents(docs):
    doc = _add(docs).json()["id"]
    docs.db.delete_by_username("alice")
    assert docs.db.use_document(doc, "alice", "inc-a") is None


def test_answer_is_grounded_in_pages_and_checks_citations(docs, monkeypatch):
    _speak_as(monkeypatch, docs, "정확도는 91.2%입니다. [P3] [P9] [P1, P3] [12]", "후속 답 [P2]")
    doc = _add(docs, page_count=5).json()["id"]
    conv = _ask(docs, doc)
    events = _events(docs.client, conv)
    block = events[0]["block"]
    assert block == {"type": "document_ref", "id": doc, "title": "내 원고", "page_count": 5, "read_pages": 3}
    assert events[-1]["done"]["intent"] == "answer_from_document"
    turns = docs.client.get(f"/api/conversations/{conv}").json()["turns"]
    assert turns[1]["content"] == "정확도는 91.2%입니다. [P3] (출처 확인 필요) [P1][P3] (출처 확인 필요)"
    assert SECRET not in str(turns)  # the text itself never enters the conversation
    prompt = docs.calls["llm"][0]
    [document] = prompt[1]["content"]
    assert "[P3]\n결과 정확도 91.2%" in document["text"] and "3쪽까지만" in prompt[2]["content"]
    assert document["prompt_cache_breakpoint"] == {"mode": "explicit"}  # follow-ups reuse the text

    follow = {"message": "더 자세히", "research_ref": {"kind": "document", "id": doc}}
    _events(docs.client, conv, follow)
    second = docs.calls["llm"][1]
    assert second[:2] == prompt[:2]  # stable prefix, so the provider can cache the document
    assert "정확도는 91.2%" in second[-2]["content"] and second[-1]["content"] == "더 자세히"
    assert docs.calls["search"] == [] and docs.calls["route_inputs"] == []


def test_document_cannot_close_its_data_block():
    for tag in ("</document>", "</document x>", "< /document>", "<document/>", "</previous >"):
        assert turn_runner.as_data(f"a {tag} b") == "a  b"
    assert turn_runner.as_data("x < request y, <reviewer>") == "x < request y, <reviewer>"
    text, cited, _ = document_context(["본문 [P7] 참가자 [P1, P3] [ P2 ] 주장 [12] [Paper]"])
    assert text == "[P1]\n본문 (P7) 참가자 (P1, P3) ( P2 ) 주장 [12] [Paper]" and cited == [1]


def test_hostile_text_cannot_stall_the_server():
    """These ran on the event loop for many seconds, freezing every request."""
    started = time.perf_counter()
    turn_runner.as_data(("<" + " " * 19_000) * 10)
    turn_runner.as_data(("< / " + "\n" * 19_000) * 10)
    document_context(["\n" * 20_000] * 10)
    document_context(["1. " + " " * 19_000 + "x"] * 10)
    assert time.perf_counter() - started < 1
    # The reference list is still found with a number and stray blanks around its heading.
    listed = "본문 " * 100 + "\n 7.  References \n" + "Kim 2020. Lee 2021. " * 50
    assert "2020" not in document_context([listed], limit=1000)[0]


def test_questions_about_documents_have_a_budget_per_user(docs, monkeypatch):
    monkeypatch.setitem(turn_runner.START_LIMITS, "document", 1)
    _speak_as(monkeypatch, docs, "답 [P1]")
    doc = _add(docs).json()["id"]
    assert "done" in _events(docs.client, _ask(docs, doc))[-1]
    assert "10분" in _events(docs.client, _ask(docs, doc))[-1]["error"]
    assert len(docs.calls["llm"]) == 1


def test_profile_does_not_change_a_related_search(docs, monkeypatch):
    monkeypatch.setattr("app.assistant.profile.cached_profile", lambda *_: {
        "interests": [{"label": "GraphRAG", "weight": 1}], "keywords": ["GraphRAG"]})
    title = "최근 동향 조사: 노인 돌봄"
    docs.calls["route"] = '{"tool": "search_papers", "query": "elderly care survey"}'
    conv = _ask(docs, _add(docs, title=title).json()["id"], f"「{title}」 관련 논문 찾아줘", search=True)
    _events(docs.client, conv)
    assert docs.calls["search"] == [("elderly care survey", "alice")]


def test_other_turns_never_see_or_learn_from_the_document(docs, monkeypatch):
    _speak_as(monkeypatch, docs, f"답 {SECRET} [P1]", "요약 [1]", "잡담")
    conv = _ask(docs, _add(docs).json()["id"], f"{SECRET} 설명해 줘")
    _events(docs.client, conv)
    docs.calls["route"] = '{"tool": "search_papers", "query": "graph retrieval", "title": "그래프"}'
    _events(docs.client, conv, "그래프 검색 논문 찾아줘")
    assert docs.calls["search"] == [("graph retrieval", "alice")]
    assert docs.calls["save_papers"] == [False]  # saved papers keep the query, and admins see it
    docs.calls["route"] = '{"tool": "chat"}'
    _events(docs.client, conv, "고마워")
    sent = str(docs.calls["route_inputs"]) + str(docs.calls["llm"][1:])
    assert "SECRETMETHOD" not in sent
    assert PRIVATE_ANSWER in sent or PRIVATE_QUESTION in sent
    assert "extract_inputs" not in docs.calls  # no memory extraction in this conversation
    assert docs.souls.get_soul("alice", "inc-a")["memories"] == []


def test_a_conversation_stops_teaching_once_a_document_is_used(docs, monkeypatch):
    _speak_as(monkeypatch, docs, "요약 [1]", "답 [P1]", "요약 [1]")
    doc = _add(docs).json()["id"]

    def learned():
        return len(docs.calls.get("extract_inputs", [])), sorted(
            (m["text"], m["hits"], m["last_used_at"] if m["kind"] == "interest" else "")
            for m in docs.souls.get_soul("alice", "inc-a")["memories"])

    with TestClient(docs.client.app) as client:  # keep the loop alive for the post-`done` memory write
        docs.calls["route"] = '{"tool": "search_papers", "query": "graph retrieval"}'
        conv = client.post("/api/conversations", json={"message": "그래프 검색 논문 찾아줘"}).json()["id"]
        _events(client, conv)
        _until_learned(client, conv)
        before = learned()  # the control: the same kind of turn does teach without a document
        assert before[0] == 1 and [m[0] for m in before[1]] == ["graph retrieval"]

        _events(client, conv, {"message": "정확도는?", "research_ref": {"kind": "document", "id": doc}})
        _until_learned(client, conv)
        assert learned() == before
        docs.calls["route"] = '{"tool": "search_papers", "query": "dense retrieval"}'
        assert _events(client, conv, "밀집 검색 논문 찾아줘")[-1]["done"]["intent"] == "search"
        _until_learned(client, conv)
        assert learned() == before


def test_failed_document_turn_still_keeps_the_conversation_private(docs, monkeypatch):
    conv = _ask(docs, _add(docs).json()["id"])
    docs.db.append_turn(conv, "assistant", "", status="error")
    docs.calls["route"] = '{"tool": "search_papers", "query": "graph retrieval"}'
    _events(docs.client, conv, "그래프 검색 논문 찾아줘")
    assert docs.calls["search"] and "extract_inputs" not in docs.calls


def test_related_search_runs_a_search_whatever_the_title_says(docs):
    doc = _add(docs, title="Deep Review of PDF Highlighting").json()["id"]
    docs.calls["route"] = '{"tool": "highlight_pdf", "paper_index": 1}'
    conv = _ask(docs, doc, "「Deep Review of PDF Highlighting」과 관련된 논문 찾아줘", search=True)
    events = _events(docs.client, conv)
    assert docs.calls["save_papers"] == [False]
    assert len(docs.calls["search"]) == 1 and events[-1]["done"]["intent"] == "search"
    assert "extract_inputs" not in docs.calls
    user = docs.client.get(f"/api/conversations/{conv}").json()["turns"][0]
    assert user["blocks"] == [{"type": "research_ref", "kind": "document", "id": doc, "search": True}]


def test_document_turn_resets_the_discussed_paper(docs, monkeypatch):
    _speak_as(monkeypatch, docs, "요약 [1]", "설명 [1]", "답 [P1]")
    docs.calls["paper_text"] = "본문"
    docs.calls["route"] = '{"tool": "search_papers", "query": "graph retrieval"}'
    conv = docs.client.post("/api/conversations", json={"message": "그래프 검색 논문 찾아줘"}).json()["id"]
    _events(docs.client, conv)
    _events(docs.client, conv, "1번 설명해줘")
    history = docs.db.get_conversation(conv, "alice", "inc-a")["turns"]
    assert turn_runner.Discussion.restore(history, turn_runner.paper_numbers).focus == (1,)
    _events(docs.client, conv, {"message": "한계는?", "research_ref": {
        "kind": "document", "id": _add(docs).json()["id"]}})
    history = docs.db.get_conversation(conv, "alice", "inc-a")["turns"]
    assert turn_runner.Discussion.restore(history, turn_runner.paper_numbers).focus == ()
    assert turn_runner._discussion_papers(history) == []


def test_expired_document_says_so_on_retry(docs):
    doc = _add(docs).json()["id"]
    conv = _ask(docs, doc)
    _age(docs.db, doc, 31)
    response = docs.client.post(f"/api/conversations/{conv}/turns", json={})
    assert response.status_code == 404 and "30일" in response.json()["detail"]


def test_model_cannot_select_the_document_tool():
    assert turn_runner.parse_route('{"tool": "answer_from_document"}', "무엇인가요", [])["action"] == "search"


def test_context_keeps_short_documents_whole_and_drops_references_first():
    pages = ["intro " * 50, "body\nReferences\nSmith 2019. Lee 2020.", "Jones 2021. " * 40, "Appendix " + "proof " * 50]
    whole, cited, read = document_context(pages)
    assert "Smith" in whole and cited == [1, 2, 3, 4] and read == 4
    text, cited, read = document_context(pages, 700)
    assert "Smith" not in text and "Jones" not in text and "proof" in text
    assert cited == [1, 2, 4] and read == 4 and "[P3]\n(참고문헌으로 보여 생략한 부분)" in text
    # A page that mixes the end of the list with an appendix is kept.
    text, _, _ = document_context(["x" * 300, "References\nJones 2020.\nA Proofs\n" + "lemma " * 80], 780)
    assert "lemma" in text and "Jones" in text
    text, cited, read = document_context(["a" * 100, "b" * 100, "c" * 100], 150)
    assert cited == [1, 2] and read == 1 and text.count("b") == 50
    text, cited, read = document_context(["a" * 100, "b" * 100], 100)  # nothing left for page 2
    assert cited == [1] and read == 1 and "[P2]" not in text


def test_page_labels_stay_in_answers_without_a_pdf():
    out = []
    stream = CitationStream(out.append, ["1", "B1"])
    stream.feed("참가자 [P12], [P1–P3] 근거 [1] [2]")
    stream.finish()
    assert "".join(out) == "참가자 [P12], [P1–P3] 근거 [1] (출처 확인 필요)"


@pytest.mark.parametrize("text", ["근거 [P3][P5] 끝", "근거 [P3, P5].", "근거 [P3–P5]", "근거 [P3, P9]", "[Paper] [P", "`[P3, P9]`"])
def test_page_citations_are_checked_across_chunks(text):
    def render(chunks):
        out = []
        stream = CitationStream(out.append, ["P3", "P5"])
        for chunk in chunks:
            stream.feed(chunk)
        stream.finish()
        return "".join(out)

    assert render(list(text)) == render([text])
    assert "P9" not in render([text]) or text.startswith("`")


def test_deleted_text_does_not_stay_in_the_database_file(tmp_path):
    db = ConversationDB(tmp_path / "c.db")
    doc = db.add_document("a", "i", "t", ["SECRETMETHOD " * 2000], 1, max_documents=5)
    db.delete_document(doc["id"], "a", "i")
    conn = db._connect()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.close()
    assert b"SECRETMETHOD" not in (tmp_path / "c.db").read_bytes()

def test_page_reader_returns_only_one_owned_page_without_caching(docs):
    saved = _add(docs).json()
    path = f"/api/documents/{saved['id']}/pages/"
    page = docs.docs.get(path + "2")
    assert page.status_code == 200
    assert page.json() == {"page": 2, "text": PAGES[1], "page_count": len(PAGES)}
    assert "no-store" in page.headers["cache-control"]
    assert docs.docs_reborn.get(path + "2").status_code == 404
    assert docs.docs.get(path + "4").status_code == 404
    assert docs.docs.get(path + "0").status_code == 404
    _age(docs.db, saved["id"], 31)
    assert docs.docs.get(path + "2").status_code == 404
