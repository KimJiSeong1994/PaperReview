"""Exercise the project notebook through the same authenticated ASGI routes as the UI."""

import asyncio
import json
from unittest.mock import AsyncMock

import pytest

from app.assistant import turn_runner
from routers import project_workspace
from routers.deps.middleware import limiter
from routers.deps.storage import _get_conversation_db
from tests.test_bookmark_user_scoped_access import _auth

pytestmark = pytest.mark.asyncio
PROJECTS = "/api/me/research-projects"
PLAN = {"hypothesis": "그래프가 빠르다", "baseline": "RAG", "controls": "8B", "success_criteria": "100 ms"}
PDF_TEXT = "PRIVATE_PDF: the response latency was 70 ms. " + "This is the methods section. " * 10
ABSTRACT = "PRIVATE_ABSTRACT: baseline latency was 112 ms."


@pytest.fixture(autouse=True)
def model(monkeypatch):
    limiter.reset()
    stub = AsyncMock(return_value="[]")
    monkeypatch.setattr(turn_runner, "stream_llm", stub)
    yield stub
    limiter.reset()


async def _pdf(client, headers, text=PDF_TEXT):
    response = await client.post("/api/documents", headers=headers, json={
        "title": "Confidential draft", "page_count": 2, "pages": ["Preface", text],
    })
    assert response.status_code == 201, response.text
    return {"kind": "document", "id": response.json()["id"]}


@pytest.fixture
async def study(client, auth_headers):
    doc = await _pdf(client, auth_headers)
    bookmark = await client.post("/api/bookmarks", headers=auth_headers, json={
        "title": "Baseline study", "session_id": "test-source", "report_markdown": "",
        "papers": [{"title": "Baseline", "abstract": ABSTRACT}],
    })
    assert bookmark.status_code == 200, bookmark.text
    saved = {"kind": "bookmark", "id": bookmark.json()["id"]}
    project = await client.post(PROJECTS, headers=auth_headers, json={
        "name": "Latency", "entries": [{"kind": "saved", "id": saved["id"]}],
    })
    assert project.status_code == 201, project.text
    return f"{PROJECTS}/{project.json()['id']}/workspace", [doc, saved]


def _body(sources, cards=(), **changes):
    return {**PLAN, "document_ids": [s["id"] for s in sources if s["kind"] == "document"],
            "cards": list(cards), **changes}


async def _query(client, headers, study, **options):
    url, sources = study
    return await client.post(url + "/query", headers=headers, json={
        "sources": sources, "question": "latency?", **options,
    })


async def _references(client, headers, study):
    result = await _query(client, headers, study)
    assert result.status_code == 200, result.text
    assert result.headers["cache-control"] == "private, no-store"
    assert result.json()["answers"] == []
    doc, paper = result.json()["sources"]
    assert [doc["status"], paper["status"]] == ["ready", "ready"]
    assert doc["passages"][0]["page"] == 2 and doc["passages"][0]["text"] == PDF_TEXT.strip()
    assert paper["passages"][0]["type"] == "abstract" and paper["passages"][0]["text"] == ABSTRACT
    return [{**ref, "key": row["passages"][0]["key"]} for ref, row in zip(study[1], (doc, paper), strict=True)]


async def test_mixed_evidence_saves_refs_and_append_only_plan_snapshots(client, auth_headers, study, model):
    url, sources = study
    empty = await client.get(url, headers=auth_headers)
    assert empty.status_code == 200 and empty.json()["revision"] == 0
    refs = await _references(client, auth_headers, study)
    model.assert_not_awaited()
    decision = {"status": "proposed", "text": "Test on our data", "evidence": refs}
    body = _body(sources, [{**refs[0], "note": "rerun"}, {**refs[1], "note": ""}], decision=decision)
    saved = await client.put(url + "?revision=0", headers=auth_headers, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.headers["cache-control"] == "private, no-store"
    assert saved.json()["decisions"][0]["plan"] == PLAN
    assert saved.json()["decisions"][0]["evidence"] == refs
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=body)).status_code == 409
    changed = {**body, "controls": "70B", "decision": {"status": "experiment_result", "text": "130 ms"}}
    updated = await client.put(url + "?revision=1", headers=auth_headers, json=changed)
    assert updated.status_code == 200, updated.text
    current = await client.get(url, headers=auth_headers)
    assert current.headers["cache-control"] == "private, no-store"
    data = current.json()
    assert data["revision"] == 2 and data["cards"][0]["note"] == "rerun"
    assert [item["plan"]["controls"] for item in data["decisions"]] == ["8B", "70B"]
    assert [item["text"] for item in data["decisions"]] == ["Test on our data", "130 ms"]
    assert data["cards"][0]["passage"]["text"] == PDF_TEXT.strip()
    db = _get_conversation_db()
    raw = db._read("SELECT document FROM project_workspaces", ())[0][0]
    assert json.loads(raw)["cards"] == body["cards"]
    assert all(token not in raw for token in ("PRIVATE_PDF", "PRIVATE_ABSTRACT", "Confidential draft", "Baseline study"))
    # Workspace revisions and project revisions are independent, including on deletion.
    deleted = await client.delete(url.removesuffix("/workspace") + "?revision=1", headers=auth_headers)
    assert deleted.status_code == 200
    assert db._read("SELECT project_id FROM project_workspaces", ()) == []
    assert (await client.get(url, headers=auth_headers)).status_code == 404


async def test_owner_boundaries_and_invalid_sources_fail_closed(client, auth_headers, study):
    url, sources = study
    stranger = _auth("other-researcher")
    assert (await client.get(url)).status_code == 401
    assert (await client.get(url, headers=stranger)).status_code == 404
    assert (await client.put(url + "?revision=0", headers=stranger, json=_body([]))).status_code == 404
    assert (await _query(client, stranger, study)).status_code == 404
    foreign = await _pdf(client, stranger)
    assert (await _query(client, auth_headers, study, sources=[foreign])).status_code == 404
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=_body([foreign]))).status_code == 404
    extra = await client.post("/api/bookmarks/from-paper", headers=auth_headers, json={"title": "Not linked"})
    assert extra.status_code == 200
    other = {"kind": "bookmark", "id": extra.json()["id"]}
    assert (await _query(client, auth_headers, study, sources=[other])).status_code == 404
    assert (await _query(client, auth_headers, study, sources=sources * 2)).status_code == 422
    refs = await _references(client, auth_headers, study)
    for cards, code in [
        ([{**refs[0], "key": "0" * 64}], 409),
        ([{**refs[1], "key": refs[0]["key"]}], 409),
        ([{**refs[1], "passage": {"text": "injected"}}], 422),
        ([refs[0], refs[0]], 422),
    ]:
        result = await client.put(url + "?revision=0", headers=auth_headers, json=_body(sources, cards))
        assert result.status_code == code, result.text
    absent = _body(sources, [], decision={"status": "proposed", "text": "copied", "evidence": refs})
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=absent)).status_code == 422
    assert (await client.get(url, headers=auth_headers)).json()["revision"] == 0


@pytest.mark.parametrize("change", ["delete", "expire", "unlink"])
async def test_stale_references_lose_access_and_cannot_back_new_decisions(
    client, auth_headers, study, monkeypatch, change,
):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    body = _body(sources, refs)
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=body)).status_code == 200
    index = int(change == "unlink")
    if change == "unlink":
        response = await client.put(url.removesuffix("/workspace") + "?revision=1",
                                    headers=auth_headers, json={"name": "Now empty"})
        assert response.status_code == 200
    elif change == "expire":
        monkeypatch.setattr("src.storage.conversation_db._document_cutoff", lambda: "2099-01-01T00:00:00Z")
    else:
        response = await client.delete("/api/documents/" + refs[0]["id"], headers=auth_headers)
        assert response.status_code == 200
    result = await client.get(url, headers=auth_headers)
    assert result.json()["cards"][index]["passage"] is None
    assert result.json()["cards"][index]["title"] == ""
    assert ("PRIVATE_ABSTRACT" if index else "PRIVATE_PDF") not in result.text
    assert (await _query(client, auth_headers, study, sources=[sources[index]])).status_code == 404
    decision = {"status": "adopted", "text": "invalid", "evidence": [refs[index]]}
    bad = await client.put(url + "?revision=1", headers=auth_headers, json={**body, "decision": decision})
    assert bad.status_code == 409
    # The owner can still edit the plan without citing a stale card.
    good = await client.put(url + "?revision=1", headers=auth_headers, json={**body, "controls": "new"})
    assert good.status_code == 200 and good.json()["cards"][index]["passage"] is None


@pytest.mark.parametrize("revision", [0, 1])
async def test_concurrent_writers_cannot_lose_a_decision(client, auth_headers, study, monkeypatch, revision):
    url, _ = study
    if revision:
        assert (await client.put(url + "?revision=0", headers=auth_headers, json=_body([]))).status_code == 200
    # Force both requests to pass the initial read before either transaction commits.
    barrier = asyncio.Barrier(2)
    resolve = project_workspace.resolve_cards

    async def race(*args, **kwargs):
        await asyncio.wait_for(barrier.wait(), 3)
        return await resolve(*args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(project_workspace, "resolve_cards", race)
        replies = await asyncio.gather(*[
            client.put(f"{url}?revision={revision}", headers=auth_headers,
                       json=_body([], decision={"status": "proposed", "text": text}))
            for text in ("first", "second")
        ])
    assert sorted(r.status_code for r in replies) == [200, 409]
    stored = (await client.get(url, headers=auth_headers)).json()
    assert stored["revision"] == revision + 1
    assert stored["decisions"] == next(r.json()["decisions"] for r in replies if r.status_code == 200)
    assert len(stored["decisions"]) == 1


async def test_project_edit_mid_save_rejects_previously_resolved_bookmark(client, auth_headers, study, monkeypatch):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    resolve = project_workspace.resolve_cards

    async def unlink_after_resolution(*args, **kwargs):
        result = await resolve(*args, **kwargs)
        changed = await client.put(url.removesuffix("/workspace") + "?revision=1", headers=auth_headers,
                                   json={"name": "No links"})
        assert changed.status_code == 200
        return result

    with monkeypatch.context() as patch:
        patch.setattr(project_workspace, "resolve_cards", unlink_after_resolution)
        response = await client.put(url + "?revision=0", headers=auth_headers, json=_body(sources, refs))
    assert response.status_code == 409
    assert (await client.get(url, headers=auth_headers)).json()["cards"] == []


async def test_synthesis_requires_opt_in_and_uses_only_live_citation_keys(client, auth_headers, study, model):
    await _references(client, auth_headers, study)
    model.assert_not_awaited()
    model.return_value = json.dumps([{"text": "근거 비교", "citations": ["1.1", "2.1", "1.1"]}])
    valid = await _query(client, auth_headers, study, synthesize=True)
    assert valid.json()["answers"] == [{"text": "근거 비교", "citations": ["1.1", "2.1"]}]
    messages, _ = model.await_args.args
    payload = json.loads(messages[-1]["content"])
    assert payload["question"] == "latency?"
    assert payload["excerpts"]["1.1"] == {"text": PDF_TEXT.strip(), "type": "document"}
    assert payload["excerpts"]["2.1"] == {"text": ABSTRACT, "type": "abstract"}
    for ref in study[1]:
        assert ref["id"] not in messages[-1]["content"]
    for raw in ("not JSON", '[{"text":"invented","citations":["2.1"]}]', '[{"text":"uncited","citations":[]}]'):
        model.return_value = raw
        bad = await _query(client, auth_headers, study, sources=[study[1][0]], synthesize=True)
        assert bad.status_code == 200 and bad.json()["answers"] == []
        assert bad.json()["sources"][0]["passages"]
        assert "PRIVATE_ABSTRACT" not in model.await_args.args[0][-1]["content"]
    model.side_effect = TimeoutError()
    failed = await _query(client, auth_headers, study, synthesize=True)
    assert failed.status_code == 200 and failed.json()["answers"] == []
    assert failed.json()["sources"][0]["status"] == "ready"


async def test_comparison_order_is_durable_and_survives_a_legacy_save(client, auth_headers, study):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    order = [ref["key"] for ref in reversed(refs)]
    body = _body(sources, refs)
    for bad in ([order[0], order[0]], ["a" * 64], order * 3):
        r = await client.put(url + "?revision=0", headers=auth_headers, json={**body, "comparison": bad})
        assert r.status_code == 422
    r = await client.put(url + "?revision=0", headers=auth_headers, json={**body, "comparison": order})
    assert r.json()["comparison"] == order
    legacy = await client.put(url + "?revision=1", headers=auth_headers, json=body)
    assert legacy.json()["comparison"] == order
    assert (await client.get(url, headers=auth_headers)).json()["comparison"] == order


async def test_no_contradicted_review_claims_in_model_input(model):
    sources = [{"passages": [{"text": "do not send", "type": "review", "verification_status": "contradicted"},
                             {"text": "real evidence", "type": "document"}]}]
    model.return_value = '[{"text":"cited","citations":["1.2"]}]'
    assert await project_workspace._summarize("answer", sources) == [{"text": "cited", "citations": ["1.2"]}]
    assert "do not send" not in model.await_args.args[0][-1]["content"]
    model.return_value = '[{"text":"wrong","citations":["1.1"]}]'
    assert not await project_workspace._summarize("answer", sources)


async def test_synthesis_receives_conditions_but_no_internal_ids_or_titles(model):
    cell = {"type": "table_cell", "text": "Candidate | Recall | 85%", "table": "Table 4",
            "conditions": {"budget": "8k", "model": "8B"}, "paper_id": "private-paper",
            "claim_id": "private-claim", "paper_title": "private-title", "page": 22}
    await project_workspace._summarize("Recall?", [{"passages": [cell, {**cell, "paper_id": "other"}]}])
    content = model.await_args.args[0][-1]["content"]
    assert "private" not in content
    data = json.loads(content)["excerpts"]
    assert data["1.1"]["conditions"] == cell["conditions"]
    assert data["1.2"]["paper"] != data["1.1"]["paper"]
    assert data["1.1"]["page"] == 22


async def test_experiment_round_trip_retains_partial_decimals_and_immutable_snapshots(client, auth_headers, study):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    pair = [r["key"] for r in refs]
    design = {
        "candidate": "Candidate", "metric": "Recall", "unit": "%", "direction": "higher",
        "minimum_gain": "1.000000000001", "repetitions": 3, "source_keys": pair,
        "runs": [{"baseline": "72.50", "candidate": "74.25"}, {"baseline": "0", "candidate": ""}],
    }
    body = _body(sources, refs, comparison=pair, experiment=design)
    decision = {"status": "proposed", "text": "Recheck on our data", "evidence": refs}
    saved = await client.put(url + "?revision=0", headers=auth_headers, json={**body, "decision": decision})
    assert saved.status_code == 200, saved.text
    assert saved.json()["experiment"] == design
    assert saved.json()["decisions"][0]["plan"] == PLAN
    assert saved.json()["decisions"][0]["experiment"] == design

    # The notebook revision, not the project's metadata revision, protects both trials and history.
    second = {**design, "runs": [{"baseline": "80", "candidate": "86.222222222222"}]}
    changed = {**body, "experiment": second, "decision": {**decision, "status": "experiment_result"}}
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=changed)).status_code == 409
    assert (await client.put(url + "?revision=1", headers=auth_headers, json=changed)).status_code == 200
    data = (await client.get(url, headers=auth_headers)).json()
    assert data["experiment"] == second
    assert [d["experiment"] for d in data["decisions"]] == [design, second]
    assert not any("experiment" in d["plan"] for d in data["decisions"])

    # A different ordering in the evidence viewer must not re-label the original trials.
    legacy = _body(sources, refs, comparison=pair[::-1], decision=decision)
    retained = (await client.put(url + "?revision=2", headers=auth_headers, json=legacy)).json()
    assert retained["comparison"] == pair[::-1]
    assert retained["experiment"] == retained["decisions"][-1]["experiment"] == second
    cleared = (await client.put(url + "?revision=3", headers=auth_headers,
                                json=_body(sources, refs, experiment=None))).json()
    assert "experiment" not in cleared
    assert cleared["decisions"] == retained["decisions"]
    assert "experiment" not in (await client.get(url, headers=auth_headers)).json()


async def test_experiment_avoids_linking_a_decision_to_an_unrelated_pair(client, auth_headers, study):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    pair = [r["key"] for r in refs]
    design = {"metric": "Accuracy", "source_keys": pair}
    decision = {"status": "deferred", "text": "Different scope", "evidence": refs[:1]}
    body = _body(sources, refs, experiment=design)
    invalid = await client.put(url + "?revision=0", headers=auth_headers, json={**body, "decision": decision})
    assert invalid.status_code == 422

    saved = (await client.put(url + "?revision=0", headers=auth_headers, json=body)).json()
    assert saved["experiment"]["repetitions"] == 3
    assert saved["experiment"]["runs"] == []
    unrelated = await client.put(url + "?revision=1", headers=auth_headers, json=_body(sources, refs, decision=decision))
    assert unrelated.json()["experiment"] == saved["experiment"]
    assert "experiment" not in unrelated.json()["decisions"][-1]
    removed = await client.put(url + "?revision=2", headers=auth_headers, json=_body(sources, refs[:1], decision=decision))
    assert removed.json()["experiment"] == {**saved["experiment"], "source_keys": []}
    assert "experiment" not in removed.json()["decisions"][-1]


async def test_manual_experiment_has_no_implicit_sources(client, auth_headers, study):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    decision = {"status": "proposed", "text": "Manual evaluation"}
    for revision, unit in enumerate(["", "score", "%p"]):
        design = {"unit": unit, "direction": "lower", "minimum_gain": "+0.01",
                  "runs": [{"candidate": "-0.125"}, {"baseline": "+3.00"}]}
        response = await client.put(f"{url}?revision={revision}", headers=auth_headers,
                                    json=_body(sources, refs, experiment=design, decision=decision))
        assert response.status_code == 200, response.text
        saved = response.json()["experiment"]
        assert saved["source_keys"] == []
        assert saved["runs"] == [{"candidate": "-0.125", "baseline": ""}, {"baseline": "+3.00", "candidate": ""}]
        assert response.json()["decisions"][-1]["experiment"] == saved


async def test_no_forged_or_stale_experiment_binding(client, auth_headers, study):
    url, sources = study
    refs = await _references(client, auth_headers, study)
    pair = [r["key"] for r in refs]
    for keys in ([pair[0]], [pair[0]] * 2, [*pair, "b" * 64], [pair[0], "c" * 64], [pair[0], "A" * 64]):
        response = await client.put(url + "?revision=0", headers=auth_headers,
                                    json=_body(sources, refs, experiment={"source_keys": keys}))
        assert response.status_code == 422
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=_body(sources, refs))).status_code == 200
    assert (await client.delete("/api/documents/" + refs[0]["id"], headers=auth_headers)).status_code == 200
    rejected = await client.put(url + "?revision=1", headers=auth_headers,
                                json=_body(sources, refs, experiment={"source_keys": pair}))
    assert rejected.status_code == 409
    assert (await client.get(url, headers=auth_headers)).json()["revision"] == 1


async def test_experiment_validation_rejects_unbounded_or_ambiguous_values(client, auth_headers, study):
    url, _ = study
    invalid = [
        {"candidate": "x" * 251}, {"metric": "x" * 121}, {"direction": "best"}, {"unit": "sec"},
        {"repetitions": 0}, {"repetitions": 31}, {"repetitions": True}, {"repetitions": "3"},
        {"runs": [{}] * 31}, {"repetitions": 1, "runs": [{}, {}]}, {"verdict": "passed"},
        {"runs": [{"difference": "1"}]}, {"minimum_gain": "-1"}, {"minimum_gain": 1},
        {"unit": "%", "minimum_gain": "100.000000000001"},
        {"unit": "%", "runs": [{"candidate": "100.000000000001"}]},
        *[{"unit": unit, "runs": [{"baseline": "-0.1"}]} for unit in ("%", "ms", "ms/query", "s", "GB", "MB", "tokens")],
        *[{"runs": [{"candidate": raw}]} for raw in (
            1, 1.25, False, None, "1e2", "001.2 ms", "3.2%", " 3", "12.", "NaN", "1\n",
            "1234567890123456", "0.1234567890123",
        )],
    ]
    for design in invalid:
        response = await client.put(url + "?revision=0", headers=auth_headers, json=_body([], experiment=design))
        assert response.status_code == 422, design
    assert (await client.get(url, headers=auth_headers)).json()["revision"] == 0
