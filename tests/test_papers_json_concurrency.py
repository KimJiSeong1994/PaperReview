"""Slow enrichment must not undo what others did to papers.json meanwhile."""

import json
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.SearchAgent import search_agent as agent_module
from app.SearchAgent.search_agent import SearchAgent
from routers import papers as papers_router
from routers.deps import get_current_user, storage
from src.storage.papers_json import papers_lock


@pytest.fixture
def agent(tmp_path):
    made = SearchAgent.__new__(SearchAgent)
    made.papers_file = str(tmp_path / "papers.json")
    made.openai_api_key = None
    made.similarity_calculator = None
    write(made, [{"title": "Kept paper", "searched_by": "alice"}, {"title": "Deleted paper", "searched_by": "alice"}])
    return made


def write(agent, papers):
    with open(agent.papers_file, "w", encoding="utf-8") as f:
        json.dump({"papers": papers}, f)


def read(agent):
    with open(agent.papers_file, encoding="utf-8") as f:
        return {p["title"]: p for p in json.load(f)["papers"]}


def admin_edit(agent):
    """What an admin delete plus an account anonymization leave behind."""
    with papers_lock:  # also proves the slow part runs outside the lock
        write(agent, [{"title": "Kept paper", "searched_by": "deleted-user"}])


def test_collecting_references_keeps_a_concurrent_deletion(agent):
    def slow_lookup(paper, _limit):
        if paper["title"] == "Deleted paper":
            admin_edit(agent)
        return [{"title": "ref"}]

    agent.reference_collector = SimpleNamespace(get_references=slow_lookup)
    result = agent.collect_references()
    assert result["references_found"] == 2 and result["total_papers"] == 1
    assert read(agent) == {"Kept paper": {
        "title": "Kept paper", "searched_by": "deleted-user", "references": [{"title": "ref"}]}}


def test_extracting_texts_keeps_a_concurrent_deletion(agent):
    def slow_extract(papers, _limit):
        for paper in papers:
            paper.update(full_text="body", full_text_length=4)
        admin_edit(agent)
        return {"total": 2, "success": 2, "failed": 0, "already_exists": 0}

    agent.text_extractor = SimpleNamespace(extract_batch=slow_extract)
    assert agent.extract_full_texts()["texts_extracted"] == 2
    assert read(agent) == {"Kept paper": {
        "title": "Kept paper", "searched_by": "deleted-user", "full_text": "body", "full_text_length": 4}}


def test_overlapping_extraction_keeps_the_text_already_saved(agent):
    def failed_download(papers, _limit):
        for paper in papers:
            paper.update(full_text="abstract", full_text_length=8)
        with papers_lock:
            write(agent, [{"title": "Kept paper", "full_text": "real body", "full_text_length": 9}])
        return {"total": 2, "success": 0, "failed": 2, "already_exists": 0}

    agent.text_extractor = SimpleNamespace(extract_batch=failed_download)
    agent.extract_full_texts()
    assert read(agent)["Kept paper"]["full_text"] == "real body"


def test_graph_update_looks_up_citations_outside_the_lock(agent, tmp_path, monkeypatch):
    monkeypatch.setattr(agent_module, "CITATION_COLLECTION_DELAY", 0)
    agent.graph_path = str(tmp_path / "graph.pkl")
    agent.embeddings_dir = str(tmp_path)
    locked = []

    def get_citations(_paper, max_citations):
        locked.append(agent_module._derived_files_lock.locked())
        return [{"title": "Citing study"}]

    agent.reference_collector = SimpleNamespace(get_citations=get_citations)
    saved = agent.save_papers({"s": [{"title": "Citing study"}, {"title": "Cited work"}]}, generate_embeddings=False)
    assert locked == [False, False]
    assert saved["graph_updated"] and saved["graph_info"]["ext_citation_edges_added"] == 1


def test_concurrent_saves_all_survive(agent):
    def save(n):
        agent.save_papers({"s": [{"title": f"New paper {n}"}]}, generate_embeddings=False, update_graph=False)

    threads = [threading.Thread(target=save, args=(n,)) for n in range(12)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len(read(agent)) == 14


def test_an_unreadable_corpus_is_left_alone(agent):
    with open(agent.papers_file, "w", encoding="utf-8") as f:
        f.write('{"papers": [{"title": "Kept')
    saved = agent.save_papers({"s": [{"title": "New"}]}, generate_embeddings=False, update_graph=False)
    assert saved["success"] is False
    with open(agent.papers_file, encoding="utf-8") as f:
        assert f.read() == '{"papers": [{"title": "Kept'


def test_admin_and_account_deletion_share_the_lock():
    assert storage._papers_lock is papers_lock


def test_a_second_corpus_job_is_turned_away_and_the_guard_is_released():
    first = papers_router._single_corpus_job()
    next(first)
    with pytest.raises(HTTPException) as refused:
        next(papers_router._single_corpus_job())
    assert refused.value.status_code == 409
    first.close()
    next(papers_router._single_corpus_job())


def test_corpus_job_endpoint_needs_a_user_and_can_run_again_after_finishing(monkeypatch):
    monkeypatch.setattr(papers_router, "_corpus_job", threading.Lock())
    monkeypatch.setattr(papers_router.limiter, "enabled", False)
    monkeypatch.setattr(papers_router, "search_agent", SimpleNamespace(
        extract_full_texts=lambda *_a, **_k: {"busy": papers_router._corpus_job.locked()}))
    app = FastAPI()
    app.include_router(papers_router.router)
    client = TestClient(app)
    assert client.post("/api/extract-texts").status_code == 401
    assert not papers_router._corpus_job.locked()

    app.dependency_overrides[get_current_user] = lambda: "alice"
    for _ in range(2):
        response = client.post("/api/extract-texts")
        assert (response.status_code, response.json()) == (200, {"busy": True})
    with papers_router._corpus_job:
        assert client.post("/api/enrich-papers").status_code == 409
