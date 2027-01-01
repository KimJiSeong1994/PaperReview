"""Cross-stage field checks with an owner's real ASGI routes and disposable storage."""
from __future__ import annotations

import json
import unicodedata

import pytest

from app.assistant.research_retrieval import RetrievalEngine, prepare_inputs
from routers.deps.storage import _get_conversation_db
from tests import test_research_agent as reviews
from tests import test_research_benchmarks as bench
from tests import test_research_runs as runs

workspace = bench.workspace


def test_hangul_questions_and_document_keys_resolve_consistently():
    word = "인용"
    documents = json.dumps([{"doc_id": word, "text": "citation graph"}, {"doc_id": "b", "text": "통계적 검정"}])
    data = [
        {"query_id": "질문", "query": "citation", "expected_id": unicodedata.normalize("NFD", word), "route_score": 1},
        {"query_id": "other", "query": "통계적", "expected_id": "b", "route_score": 1},
    ]
    docs, questions = prepare_inputs(documents, json.dumps(data))
    assert questions[0][2] == docs[0][0]
    data[1]["query_id"] = unicodedata.normalize("NFD", data[0]["query_id"])
    with pytest.raises(ValueError):
        prepare_inputs(documents, json.dumps(data))


def test_a_zero_overlap_candidate_must_not_depend_on_unrelated_document_ids():
    # The matching fragment is beyond the old arbitrary first two zero-score documents.
    engine = RetrievalEngine([("a", "water"), ("b", "ice"), ("z", "서울대학교 연구실")],
                             mode="tfidf", top_k=2, threshold="0")
    assert engine.baseline("서울대학교에서") is None
    assert engine.candidate("서울대학교에서", "1") == "z"
    assert engine.candidate("zzzzz", "1") is None


@pytest.mark.asyncio
async def test_replayed_answers_are_no_longer_independent_in_either_confirmation_stage(client, auth_headers, workspace):
    body = {**reviews.REPLAY, "revision": 0}
    result = await client.post(workspace + "/agent/replay", headers=auth_headers, json=body)
    assert result.status_code == 200
    # Repeating exploratory analyses is allowed. The report never contains query IDs.
    again = await client.post(workspace + "/agent/replay", headers=auth_headers, json=body)
    assert again.json() == result.json() and "private-q1" not in again.text
    evaluation = bench._input()
    evaluation["queries"] = evaluation["queries"].replace("private-id-0", "private-q1")
    approval = await bench._approve(client, auth_headers, workspace, evaluation)
    await bench._post(client, auth_headers, workspace, "/start", approval, 409)
    raw = runs._input()
    for key in ("reference", "predictions"):
        raw[key] = raw[key].replace("private-confirm-0", "private-q1")
    res = await client.post(workspace + runs.AGENT, headers=auth_headers, json=raw)
    assert res.status_code == 200
    await runs._act(client, auth_headers, workspace, res.json(), "start", expected=409)
    assert not _get_conversation_db()._read("SELECT * FROM retrieval_benchmarks")


@pytest.mark.asyncio
async def test_old_decomposed_id_and_punctuation_do_not_reopen_closed_samples(client, auth_headers, workspace):
    original = bench._input()
    original["queries"] = original["queries"].replace("private-id-0", unicodedata.normalize("NFD", "한글"))
    approval = await bench._approve(client, auth_headers, workspace, original)
    await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    for prefix in ("한글", "different"):
        follow = bench._input()
        inputs = json.loads(follow["queries"])
        for n, row in enumerate(inputs):
            row["query_id"] = prefix if n == 0 else "new-" + str(n)
            row["query"] += "?" if prefix == "different" else " extra " + str(n)
        follow["queries"] = json.dumps(inputs)
        approval = await bench._approve(client, auth_headers, workspace, follow)
        await bench._post(client, auth_headers, workspace, "/start", approval, 409)


@pytest.mark.asyncio
async def test_unrequested_case_logs_are_absent_and_completion_explains_error_sources(client, auth_headers, workspace):
    approval = await bench._approve(client, auth_headers, workspace, bench._input())
    await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    item, = await bench._list(client, auth_headers, workspace)
    stats = item["details"]["result"]
    audit = stats["audit"]
    assert sum(audit["by_outcome"].values()) == stats["count"]
    assert audit["within_shortlist_misses"] + audit["missed_shortlist"] == stats["count"] - stats["candidate_correct"]
    assert audit["eligible"] == 2 and audit["distinct_targets"] == 2
    assert not _get_conversation_db()._read("SELECT * FROM retrieval_case_reviews")


@pytest.mark.asyncio
async def test_case_diagnostics_need_consent_and_never_return_raw_answers(client, auth_headers, workspace):
    approval = await bench._approve(client, auth_headers, workspace, bench._input(case_review=True))
    changed = {**approval, "program": {**approval["program"], "case_review": False}}
    await bench._post(client, auth_headers, workspace, "/start", changed, 409)
    item = await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    link = workspace + bench.PATH + "/" + item["id"] + "/cases"
    response = await client.get(link, headers=auth_headers)
    assert response.status_code == 200 and response.headers["cache-control"] == "private, no-store"
    assert "private-" not in response.text
    rows = response.json()["cases"]
    assert [r["position"] for r in rows] == [1, 2, 3]
    assert [r["eligible"] for r in rows] == [True, False, True]
    assert all(set(r) == {"position", "outcome", "eligible", "reranked", "lexical_hit", "shortlist_hit",
                         "baseline_abstained", "candidate_abstained"} for r in rows)
    assert (await client.get(link, headers=bench._auth("reader-other"))).status_code == 404
    assert "position" not in json.dumps(await bench._list(client, auth_headers, workspace))
    assert (await client.delete(workspace.removesuffix("/workspace") + "?revision=1", headers=auth_headers)).status_code == 200
    assert not _get_conversation_db()._read("SELECT * FROM retrieval_case_reviews")


def test_concentrated_targets_cannot_look_like_general_support():
    from app.assistant.research_audit import summarize_cases

    cases = [{"outcome": "win", "shortlist_hit": True, "eligible": True, "reranked": True,
              "lexical_hit": True, "baseline_abstained": False, "candidate_abstained": False}] * 60
    result = {"candidate_correct": 60, "verdict": "supported"}
    summary = summarize_cases(cases, [(n, "", "same", "") for n in range(60)], result)
    assert result["verdict"] == "inconclusive" and summary["distinct_targets"] == 1
    assert any("독립" in s for s in summary["warnings"])
