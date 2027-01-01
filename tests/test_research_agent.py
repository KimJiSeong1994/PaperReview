"""Exercise research proposals through the authenticated API and real notebook database."""

import asyncio
import json
from unittest.mock import AsyncMock

import pytest

from app.assistant import turn_runner
from routers import project_workspace
from routers.deps.middleware import limiter
from routers.deps.storage import _get_conversation_db, _get_user_db
from tests.test_bookmark_user_scoped_access import _auth
from tests import test_project_workspace as workspace_tests
from tests.test_project_workspace import PROJECTS, _body, _references

study = workspace_tests.study

pytestmark = pytest.mark.asyncio
KEYS = ["a" * 64, "b" * 64]
REVIEW = {
    "revision": 1, "source_keys": KEYS, "goal": "검색 정확도를 개선할 수 있을까?",
    "direction": "higher", "minimum_gain": "1", "repetitions": 3, "use_ai": False,
}
ADVICE = {
    "hypothesis": "그래프 검색으로 근거 회수율이 높아진다.",
    "risk": "질문 유형의 불균형", "falsifier": "독립 표본에서 효과가 없다.",
    "next_step": "유형별 질문 수를 고정한다.", "citations": [1, 2],
}
REPLAY = {
    "revision": 1, "baseline": "A", "candidate": "B",
    "reference": "query_id,dataset_version,split,question_type,reference\n"
                 "private-q1,v1,test,Null,NO_ANSWER\nprivate-q2,v1,test,Time,private-gold\n",
    "predictions": json.dumps([
        {"query_id": "private-q2", "dataset_version": "v1", "split": "test",
         "baseline": "private-wrong", "candidate": "private-gold", "baseline_ms": 100, "candidate_ms": 104},
        {"query_id": "private-q1", "dataset_version": "v1", "split": "test",
         "baseline": "NO_ANSWER", "candidate": "NO_ANSWER", "baseline_ms": 90, "candidate_ms": 89},
    ]),
    "minimum_gain": "1", "max_null_drop": "1", "max_latency_increase": "10",
}
CONFIRM = {"revision": 1, "confirm": True}


@pytest.fixture(autouse=True)
def planner(monkeypatch):
    limiter.reset()
    stub = AsyncMock(return_value=json.dumps(ADVICE, ensure_ascii=False))
    monkeypatch.setattr(turn_runner, "stream_llm", stub)
    yield stub
    limiter.reset()


@pytest.fixture
async def notebook(client, auth_headers, monkeypatch):
    # Keep ownership, revision checks, proposal storage and card rendering real. Only the
    # deep-review resolver is stubbed so a case can simulate revoked source access.
    db = _get_conversation_db()
    who = "test-admin", _get_user_db().get("test-admin")["account_incarnation"]
    project = db.write_project(*who, {
        "name": "Test", "goal": "", "questions": "", "findings": "", "conflicts": "",
        "entries": [{"kind": "reviews", "id": "private-review"}],
    })
    cells = {}
    for key, row, value in zip(KEYS, ("Dense RAG", "GraphRAG"), ("72.50%", "74.25%"), strict=True):
        cells[key] = {
            "key": key, "row": row, "column": "Recall", "value": value, "type": "table_cell",
            "paper_id": "private-paper", "claim_id": "private-claim", "paper_title": "private-title",
            "page": 4, "table": "Table 3", "verification_status": "verified",
            "conditions": {"dataset": "Multihop", "split": "dev", "budget": "8k",
                           "model": "8B", "protocol": "top 5"},
            "text": f"{row} | Recall | {value}",
        }

    async def resolve(principal, refs, *, titles=None):
        return [cells.get(ref["key"]) for ref in refs]

    monkeypatch.setattr(project_workspace, "resolve_cards", resolve)
    cards = [{"key": key, "kind": "review", "id": "private-review", "note": "private-note"} for key in KEYS]
    url = f"{PROJECTS}/{project['id']}/workspace"
    body = _body([], cards, comparison=KEYS)
    saved = await client.put(url + "?revision=0", headers=auth_headers, json=body)
    assert saved.status_code == 200, saved.text
    return url, cells, body


async def _propose(client, headers, url, body, kind="review"):
    response = await client.post(f"{url}/agent/{kind}", headers=headers, json=body)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    item = response.json()
    assert item["id"] and item["created_at"] and item["kind"] == kind
    assert item["revision"] == body["revision"] and item["status"] == "pending"
    return item


async def test_review_is_a_separate_deduplicated_draft_until_confirmed(client, auth_headers, notebook, planner):
    url, _, _ = notebook
    before = (await client.get(url, headers=auth_headers)).json()
    assert (await client.get(url + "/agent", headers=auth_headers)).json() == {"proposals": []}
    item = await _propose(client, auth_headers, url, REVIEW)
    assert await _propose(client, auth_headers, url, REVIEW) == item
    assert (await client.get(url, headers=auth_headers)).json() == before
    drafts = await client.get(url + "/agent", headers=auth_headers)
    assert drafts.headers["cache-control"] == "private, no-store"
    assert drafts.json()["proposals"] == [item]
    assert "private-note" not in drafts.text
    planner.assert_not_awaited()
    details = item["details"]
    assert details["goal"] == REVIEW["goal"] and details["source_keys"] == KEYS
    assert details["can_apply"] and details["advice"]["mode"] == "rules"
    assert details["pair"]["delta"] == "+1.75%p" and details["pair"]["relative"] == "+2.41%"
    plan = details["plan"]
    assert plan["baseline"] == "Dense RAG" and "8k" in plan["controls"]
    assert plan["experiment"] == {
        "metric": "Recall", "unit": "%", "candidate": "GraphRAG", "minimum_gain": "1",
        "direction": "higher", "repetitions": 3, "runs": [], "source_keys": KEYS,
    }
    approve = f"{url}/agent/{item['id']}/approve"
    for invalid in ({"revision": 1}, {**CONFIRM, "confirm": False}, {**CONFIRM, "plan": {"baseline": "fake"}}):
        assert (await client.post(approve, headers=auth_headers, json=invalid)).status_code == 422
    assert (await client.get(url, headers=auth_headers)).json() == before
    response = await client.post(approve, headers=auth_headers, json=CONFIRM)
    assert response.status_code == 200, response.text
    assert response.json()["proposal"]["status"] == "approved"
    saved = response.json()["workspace"]
    assert {k: saved[k] for k in plan} == plan
    assert saved["revision"] == 2 and saved["cards"] == before["cards"]
    decision, = saved["decisions"]
    assert decision["status"] == "proposed" and decision["experiment"] == plan["experiment"]
    assert [ref["key"] for ref in decision["evidence"]] == KEYS
    assert (await client.get(url, headers=auth_headers)).json() == saved
    assert (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"][0]["status"] == "approved"


async def test_model_opt_in_sends_only_selected_conditions_and_cannot_change_gate(client, auth_headers, notebook, planner):
    url, cells, _ = notebook
    cells[KEYS[1]]["conditions"]["budget"] = "4k"
    item = await _propose(client, auth_headers, url, {**REVIEW, "use_ai": True})
    planner.assert_awaited_once()
    context = planner.await_args.args[0][-1]["content"]
    assert "8k" in context and "4k" in context and "GraphRAG" in context
    assert all(token not in context for token in ["private-", *KEYS, "72.50", "74.25"])
    details = item["details"]
    assert details["advice"]["mode"] == "model"
    assert details["plan"]["hypothesis"] == ADVICE["hypothesis"]
    assert details["pair"]["status"] == "hold" and details["pair"]["delta"] is None
    assert "예산" in details["checks"]
    assert all(not details["plan"]["experiment"][field] for field in ("unit", "metric", "minimum_gain", "runs"))


@pytest.mark.parametrize("bad", [
    "unparseable private-response", json.dumps({**ADVICE, "citations": [1, 3]}),
    json.dumps({**ADVICE, "verdict": "met"}), json.dumps({**ADVICE, "hypothesis": "99%"}),
    RuntimeError("private-response"),
])
async def test_unsafe_or_failed_model_reply_falls_back_to_rules(client, auth_headers, notebook, planner, bad):
    url, _, _ = notebook
    if isinstance(bad, Exception):
        planner.side_effect = bad
    else:
        planner.return_value = bad
    item = await _propose(client, auth_headers, url, {**REVIEW, "use_ai": True})
    details = item["details"]
    assert details["advice"]["mode"] == "fallback"
    assert details["plan"]["hypothesis"] != ADVICE["hypothesis"]
    assert details["pair"]["delta"] == "+1.75%p"
    assert "private-response" not in json.dumps(item)


async def test_unverified_sources_stay_on_hold_without_model_or_writes(client, auth_headers, study, planner):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    saved = await client.put(url + "?revision=0", headers=auth_headers, json=_body(sources, refs))
    item = await _propose(client, auth_headers, url, {
        **REVIEW, "source_keys": [ref["key"] for ref in refs], "use_ai": True,
    })
    planner.assert_not_awaited()
    assert not item["details"]["can_apply"] and item["details"]["pair"]["status"] == "hold"
    assert "PRIVATE_" not in json.dumps(item)
    failed = await client.post(f"{url}/agent/{item['id']}/approve", headers=auth_headers, json=CONFIRM)
    assert failed.status_code in (409, 422)
    assert (await client.get(url, headers=auth_headers)).json() == saved.json()


async def test_invalid_reviews_never_consume_model_calls_or_write_proposals(client, auth_headers, notebook, planner):
    url, _, _ = notebook
    for changes in [
        {"revision": 0}, {"source_keys": KEYS[:1]}, {"source_keys": KEYS[:1] * 2},
        {"source_keys": [KEYS[0], "c" * 64]}, {"source_keys": ["fake", KEYS[0]]},
        {"goal": "  "}, {"repetitions": 31}, {"minimum_gain": "-1"}, {"use_ai": "true"},
        {"direction": "best"}, {"minimum_gain": "100.01"},
    ]:
        response = await client.post(url + "/agent/review", headers=auth_headers,
                                     json={**REVIEW, "use_ai": True, **changes})
        assert response.status_code in (409, 422), response.text
    assert (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"] == []
    planner.assert_not_awaited()


async def test_approval_checks_fresh_sources_and_rejecting_stale_proposals_is_safe(client, auth_headers, notebook):
    url, cells, body = notebook
    item = await _propose(client, auth_headers, url, REVIEW)
    path = f"{url}/agent/{item['id']}"
    saved = cells.pop(KEYS[0])
    assert (await client.post(path + "/approve", headers=auth_headers, json=CONFIRM)).status_code == 409
    cells[KEYS[0]] = saved
    updated = await client.put(url + "?revision=1", headers=auth_headers, json={**body, "controls": "new"})
    assert updated.status_code == 200
    for rev in [1, 2]:
        response = await client.post(path + "/approve", headers=auth_headers, json={**CONFIRM, "revision": rev})
        assert response.status_code == 409
    rejected = await client.post(path + "/reject", headers=auth_headers, json={**CONFIRM, "revision": 2})
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["proposal"]["status"] == "rejected"
    assert (await client.get(url, headers=auth_headers)).json() == updated.json()


async def test_replay_only_keeps_summary_and_preserves_existing_measurements(client, auth_headers, notebook, planner):
    url, _, body = notebook
    experiment = {"metric": "Latency", "unit": "ms", "candidate": "Existing",
                  "runs": [{"baseline": "22.500", "candidate": "16.005"}]}
    saved = await client.put(url + "?revision=1", headers=auth_headers, json={**body, "experiment": experiment})
    assert saved.status_code == 200
    initial = saved.json()
    review = await _propose(client, auth_headers, url, {**REVIEW, "revision": 2})
    approval = await client.post(f"{url}/agent/{review['id']}/approve", headers=auth_headers,
                                 json={**CONFIRM, "revision": 2})
    assert approval.status_code in (409, 422)
    item = await _propose(client, auth_headers, url, {**REPLAY, "revision": 2}, "replay")
    assert (await client.get(url, headers=auth_headers)).json() == initial
    assert item["details"]["baseline"] == "A" and item["details"]["candidate"] == "B"
    result = item["details"]["result"]
    assert result["overall"]["delta"] == "+50%p" and result["verdict"] == "met"
    assert result["latency"]["relative"] == "+4%"
    path = f"{url}/agent/{item['id']}/approve"
    responses = await asyncio.gather(*(
        client.post(path, headers=auth_headers, json={**CONFIRM, "revision": 2}) for _ in range(2)
    ))
    assert 200 in [r.status_code for r in responses]
    assert all(r.status_code in (200, 409) for r in responses)
    book = (await client.get(url, headers=auth_headers)).json()
    assert book["revision"] == 3
    assert all(book[field] == initial[field] for field in initial if field not in {"decisions", "revision"})
    decision, = book["decisions"]
    assert decision["status"] == "experiment_result"
    assert "experiment" not in decision
    stored = _get_conversation_db()._read("SELECT details FROM research_proposals", ())
    assert len(stored) == 2
    for serialized in [*(row["details"] for row in stored), json.dumps(book), json.dumps(item)]:
        assert all(token not in serialized for token in ["private-q1", "private-q2", "private-gold", "private-wrong"])
    planner.assert_not_awaited()


async def test_replay_invalid_uploads_do_not_surface_or_store_input(client, auth_headers, notebook):
    url, _, _ = notebook
    for changes in [{"predictions": "private-wrong"}, {"reference": "[]"}, {"max_null_drop": "101"},
                    {"predictions": REPLAY["predictions"].replace("private-q1", "other-query")}]:
        result = await client.post(url + "/agent/replay", headers=auth_headers, json={**REPLAY, **changes})
        assert result.status_code == 422, result.text
        assert "private-" not in result.text
    assert (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"] == []


async def test_ownership_project_boundary_and_delete_cascade(client, auth_headers, notebook):
    url, _, _ = notebook
    item = await _propose(client, auth_headers, url, REPLAY, "replay")
    path = f"{url}/agent/{item['id']}"
    stranger = _auth("other-replay-user")
    assert (await client.get(url + "/agent")).status_code == 401
    assert (await client.get(url + "/agent", headers=stranger)).status_code == 404
    for route, data in [(url + "/agent/review", REVIEW), (url + "/agent/replay", REPLAY),
                        (path + "/approve", CONFIRM), (path + "/reject", CONFIRM)]:
        assert (await client.post(route, headers=stranger, json=data)).status_code == 404
    another = await client.post(PROJECTS, headers=auth_headers, json={"name": "Another"})
    other = f"{PROJECTS}/{another.json()['id']}/workspace/agent/{item['id']}/approve"
    assert (await client.post(other, headers=auth_headers, json={**CONFIRM, "revision": 0})).status_code == 404
    response = await client.delete(url.removesuffix("/workspace") + "?revision=1", headers=auth_headers)
    assert response.status_code == 200
    assert _get_conversation_db()._read("SELECT id FROM research_proposals", ()) == []
    assert (await client.get(url + "/agent", headers=auth_headers)).status_code == 404


async def test_initial_replay_and_repeated_resolution_are_idempotent(client, auth_headers):
    project = await client.post(PROJECTS, headers=auth_headers, json={"name": "No evidence yet"})
    url = f"{PROJECTS}/{project.json()['id']}/workspace"
    item = await _propose(client, auth_headers, url, {**REPLAY, "revision": 0}, "replay")
    path = f"{url}/agent/{item['id']}"
    assert _get_conversation_db()._read("SELECT project_id FROM project_workspaces", ()) == []
    accept = {"revision": 0, "confirm": True}
    first = await client.post(path + "/approve", headers=auth_headers, json=accept)
    assert first.status_code == 200
    assert first.json()["workspace"]["revision"] == 1
    assert first.json()["workspace"]["decisions"][0]["evidence"] == []
    again = await client.post(path + "/approve", headers=auth_headers, json=accept)
    assert again.status_code == 200 and again.json() == first.json()
    assert (await client.post(path + "/reject", headers=auth_headers, json=CONFIRM)).status_code == 409
    assert (await client.get(url, headers=auth_headers)).json() == first.json()["workspace"]


async def test_changed_project_rolls_back_pending_replay_even_when_notebook_revision_matches(
    client, auth_headers, notebook,
):
    url, _, _ = notebook
    item = await _propose(client, auth_headers, url, REPLAY, "replay")
    project = url.removesuffix("/workspace")
    changed = await client.put(project + "?revision=1", headers=auth_headers, json={"name": "New scope"})
    assert changed.status_code == 200
    before = (await client.get(url, headers=auth_headers)).json()
    assert before["revision"] == item["revision"] == 1
    path = f"{url}/agent/{item['id']}"
    approval = await client.post(path + "/approve", headers=auth_headers, json=CONFIRM)
    assert approval.status_code == 409
    assert (await client.get(url, headers=auth_headers)).json() == before
    assert (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"] == [item]
    for _ in range(2):
        rejected = await client.post(path + "/reject", headers=auth_headers, json=CONFIRM)
        assert rejected.status_code == 200 and rejected.json()["proposal"]["status"] == "rejected"
    assert (await client.post(path + "/approve", headers=auth_headers, json=CONFIRM)).status_code == 409
    assert (await client.get(url, headers=auth_headers)).json() == before


@pytest.mark.parametrize("claim", [
    "공식 실험에서 p = 0.002로 유의했다.",
    "논문에서 후보의 정확도가 0.98로 확인되었다.",
    "유의미한 개선이 입증되었으므로 즉시 채택하세요.",
    "The treatment was statistically significant and outperformed the baseline.",
    "효과가 통계적으로 유의했다.",
])
async def test_planner_does_not_turn_unverified_findings_into_evidence(
    client, auth_headers, notebook, planner, claim,
):
    url, _, _ = notebook
    planner.return_value = json.dumps({**ADVICE, "next_step": claim}, ensure_ascii=False)
    item = await _propose(client, auth_headers, url, {**REVIEW, "use_ai": True})
    assert item["details"]["advice"]["mode"] == "fallback"
    assert claim not in json.dumps(item, ensure_ascii=False)
    assert item["details"]["pair"]["delta"] == "+1.75%p"


async def test_expired_reference_redacts_pending_and_rejected_reviews_in_one_batch(
    client, auth_headers, notebook, monkeypatch, planner,
):
    url, cells, _ = notebook
    first = await _propose(client, auth_headers, url, REVIEW)
    await _propose(client, auth_headers, url, {**REVIEW, "goal": "새로운 질문"})
    resolve = AsyncMock(wraps=project_workspace.resolve_cards)
    monkeypatch.setattr(project_workspace, "resolve_cards", resolve)
    removed = cells.pop(KEYS[0])
    response = await client.get(url + "/agent", headers=auth_headers)
    assert response.status_code == 200
    assert all(token not in response.text for token in ("Dense RAG", "72.50", "74.25", "+1.75", "8k"))
    for item in response.json()["proposals"]:
        d = item["details"]
        assert not d["can_apply"]
        assert d["pair"]["status"] == "hold" and d["pair"]["delta"] is None
        assert d["locations"] == [{}, {}]
        assert d["plan"]["experiment"]["source_keys"] == KEYS
        assert not d["plan"]["experiment"]["metric"]
    resolve.assert_awaited_once()
    assert len(resolve.await_args.args[1]) == 2
    planner.assert_not_awaited()
    # No mutation of the stored preview if the original references are restored.
    cells[KEYS[0]] = removed
    assert first in (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"]
    cells.pop(KEYS[0])
    for _ in range(2):
        rejected = await client.post(f"{url}/agent/{first['id']}/reject", headers=auth_headers, json=CONFIRM)
        assert rejected.status_code == 200
        assert rejected.json()["proposal"]["details"]["pair"]["delta"] is None
    assert "+1.75" not in (await client.get(url + "/agent", headers=auth_headers)).text


async def test_relabelled_rows_with_unchanged_values_cannot_approve_a_different_method(client, auth_headers, notebook):
    url, cells, _ = notebook
    item = await _propose(client, auth_headers, url, REVIEW)
    cells[KEYS[0]].update(row="Another retrieval", text="Another retrieval | Recall | 72.50%")
    # The arithmetic result has not changed, but the heading that names the method has.
    response = await client.post(f"{url}/agent/{item['id']}/approve", headers=auth_headers, json=CONFIRM)
    assert response.status_code == 409
    assert not (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"][0]["details"]["can_apply"]
    assert (await client.get(url, headers=auth_headers)).json()["decisions"] == []


async def test_source_revoked_while_waiting_for_ai_never_becomes_a_pending_draft(
    client, auth_headers, notebook, planner,
):
    url, cells, _ = notebook

    async def delayed_reply(*_args):
        cells.pop(KEYS[0])
        return json.dumps(ADVICE, ensure_ascii=False)

    planner.side_effect = delayed_reply
    response = await client.post(url + "/agent/review", headers=auth_headers, json={**REVIEW, "use_ai": True})
    assert response.status_code == 409
    assert (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"] == []


async def test_approval_retains_hold_reason_and_planning_provenance(client, auth_headers, notebook, planner):
    url, cells, _ = notebook
    cells[KEYS[1]]["conditions"]["budget"] = "4k"
    planner.return_value = json.dumps({**ADVICE, "risk": "8B 모델의 예산을 고정하세요."}, ensure_ascii=False)
    item = await _propose(client, auth_headers, url, {**REVIEW, "use_ai": True})
    assert item["details"]["advice"]["mode"] == "model"
    reply = await client.post(f"{url}/agent/{item['id']}/approve", headers=auth_headers, json=CONFIRM)
    assert reply.status_code == 200, reply.text
    record, = reply.json()["workspace"]["decisions"]
    assert record["status"] == "proposed"
    assert "AI" in record["text"] and "비교 보류" in record["text"] and "예산 불일치" in record["text"]
    assert "8B 모델" in record["text"] and "74.25" not in record["text"]
    assert record["experiment"]["runs"] == []


async def test_corrected_paper_requires_fresh_keys_from_query_to_approval(client, auth_headers, monkeypatch):
    """Exercise real claim extraction, matching, key lookup, proposal and history."""
    from routers import reviews

    source = {"kind": "review", "id": "evaluation"}
    record = {"title": "Retrieval study", "id": source["id"], "report_markdown": ""}

    def claim(key, method, value):
        return {
            "id": key, "source_paper_id": "study", "text": f"{method} Recall is {value}.",
            "verification_method": "table_cell", "verification_status": "verified",
            "evidence": f"{method} | Recall | {value}",
            "evidence_source": {
                "paper_id": "study", "scope": "full_text", "table": "Table 4", "page": 3,
                "row": method, "column": "Recall", "value": value,
                "conditions": {"model": "8B", "dataset": "Example", "split": "test",
                               "budget": "8k", "protocol": "top five"},
            },
        }

    detail = {"session_id": source["id"], "claims": [
        claim("c1", "Dense", "72.50%"), claim("c2", "Graph", "74.25%"),
    ]}
    monkeypatch.setattr(reviews, "resolve_owned_completed_review", lambda *_: record)
    monkeypatch.setattr(reviews, "get_verification_detail", AsyncMock(return_value=detail))
    actor = _get_user_db().get("test-admin")["account_incarnation"]
    project = _get_conversation_db().write_project("test-admin", actor, {
        "name": "Correction", "entries": [{"kind": "reviews", "id": source["id"]}],
    })
    url = f"{PROJECTS}/{project['id']}/workspace"

    async def collect(revision):
        response = await client.post(url + "/query", headers=auth_headers, json={
            "question": "Recall", "sources": [source],
        })
        passages = response.json()["sources"][0]["passages"]
        assert [p["type"] for p in passages] == ["table_cell", "table_cell"]
        cards = [{**source, "key": p["key"]} for p in passages]
        saved = await client.put(url + f"?revision={revision}", headers=auth_headers, json=_body([], cards))
        assert saved.status_code == 200
        return await _propose(client, auth_headers, url, {
            **REVIEW, "revision": revision + 1, "source_keys": [c["key"] for c in cards],
        })

    first = await collect(0)
    assert first["details"]["pair"]["delta"] == "+1.75%p"
    detail["claims"][1] = claim("c2", "Graph", "71.00%")
    old, = (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"]
    assert old["details"]["pair"]["status"] == "hold"
    assert not old["details"]["can_apply"]
    prior = await client.post(f"{url}/agent/{first['id']}/approve", headers=auth_headers, json=CONFIRM)
    assert prior.status_code == 409
    current = await collect(1)
    assert current["details"]["pair"]["delta"] == "-1.5%p"
    assert first["details"]["source_keys"][1] != current["details"]["source_keys"][1]
    approved = await client.post(f"{url}/agent/{current['id']}/approve", headers=auth_headers,
                                 json={**CONFIRM, "revision": 2})
    assert approved.status_code == 200
    decision, = approved.json()["workspace"]["decisions"]
    assert [r["key"] for r in decision["evidence"]] == current["details"]["source_keys"]
