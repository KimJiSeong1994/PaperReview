"""Authenticated paired retrieval through ASGI and isolated SQLite. No paid requests."""

import asyncio
import json
import threading
from unittest.mock import Mock

import pytest

from routers import research_benchmarks as api
from routers.deps.middleware import limiter
from routers.deps.storage import _get_conversation_db
from tests import test_research_runs as runs
from tests.test_bookmark_user_scoped_access import _auth
from tests.test_project_workspace import PROJECTS, _body

pytestmark = pytest.mark.asyncio
PATH = "/agent/benchmarks"
CONFIRM = {"revision": 0, "confirm": True}


def _input(mode="tfidf", revision=0, **options):
    return {
        "revision": revision,
        "program": {"mode": mode, "title": "Retrieval", "top_k": 2, "threshold": "0.6",
                    "minimum_gain": "1", "max_latency_increase": "10", "max_seconds": 60, **options},
        "corpus": "doc_id,text\nd1,private-corpus Paris capital France\nd2,private-text ice solid water\n",
        "queries": json.dumps([
            {"query_id": f"private-id-{i}", "query": "private-query " + text, "expected_id": doc, "route_score": score}
            for i, (text, doc, score) in enumerate([
                ("capital France", "d1", "0.6"), ("solid water", "d2", "0"), ("Paris", "d1", "1"),
            ])
        ]),
    }


@pytest.fixture
async def workspace(client, auth_headers, monkeypatch):
    limiter.reset()
    monkeypatch.setenv("RESEARCH_EMBEDDING_ENABLED", "0")
    monkeypatch.setattr(api.embeddings, "get_openai_client", Mock(side_effect=AssertionError("unexpected provider")))
    response = await client.post(PROJECTS, headers=auth_headers, json={"name": "Paired retrieval"})
    assert response.status_code == 201
    yield f"{PROJECTS}/{response.json()['id']}/workspace"
    await _finish()
    api.embeddings.get_openai_client.assert_not_called()
    limiter.reset()


@pytest.fixture
def provider(monkeypatch):
    monkeypatch.setenv("RESEARCH_EMBEDDING_ENABLED", "1")
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "1")
    monkeypatch.setenv("RESEARCH_DAILY_MICROUSD", "100000")
    monkeypatch.setenv("OPENAI_API_KEY", "private-dummy")
    monkeypatch.delenv("OPENAI_BASE_URL", raising=False)
    stub = Mock(return_value=(0, 3, 3))
    monkeypatch.setattr(api.embeddings, "rerank_embedding", stub)
    return stub


async def _finish():
    if api._jobs:
        await asyncio.wait_for(asyncio.gather(*list(api._jobs)), 15)


async def _post(client, headers, workspace, suffix, data, expected=200):
    response = await client.post(workspace + PATH + suffix, headers=headers, json=data)
    assert response.status_code == expected, response.text
    assert response.headers["cache-control"] == "private, no-store"
    assert "private-" not in response.text
    return response.json()


async def _approve(client, headers, workspace, data):
    quote = await _post(client, headers, workspace, "/quote", data)
    return {**data, "confirm": True, "quote_id": quote["quote_id"], "allow_external": True,
            **{k: quote["budget"][k] for k in ("max_tokens", "max_cost_microusd")}}


async def _list(client, headers, workspace):
    response = await client.get(workspace + PATH, headers=headers)
    assert response.status_code == 200
    assert "private-" not in response.text
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()["benchmarks"]


def _reserved():
    rows = _get_conversation_db()._read("SELECT reserved_microusd FROM retrieval_daily_budget")
    return sum(r[0] for r in rows)


async def test_quote_is_pure_explicit_and_bound_to_both_files_and_plan(client, auth_headers, workspace):
    data = _input()
    quote = await _post(client, auth_headers, workspace, "/quote", data)
    assert (quote["routed"], quote["documents"], quote["questions"]) == (2, 2, 3)
    assert quote["budget"]["max_tokens"] == quote["budget"]["max_cost_microusd"] == 0
    approval = {**data, "quote_id": quote["quote_id"], "confirm": True}
    for changes, status in [
        ({"confirm": False}, 422), ({"confirm": 1}, 422),
        ({"queries": data["queries"] + " "}, 409), ({"corpus": data["corpus"].replace("Paris", "ROME")}, 409),
        ({"program": {**data["program"], "minimum_gain": "2"}}, 409),
    ]:
        await _post(client, auth_headers, workspace, "/start", {**approval, **changes}, status)
    for bad in [{"corpus": data["corpus"]}, _input(top_k=3), _input(threshold="1.01"), _input("embedding")]:
        await _post(client, auth_headers, workspace, "/quote", bad, 422)
    assert await _list(client, auth_headers, workspace) == []
    assert not _get_conversation_db()._read("SELECT * FROM research_sample_usage")
    assert (await client.get(workspace, headers=auth_headers)).json()["revision"] == 0


async def test_alternated_label_blind_retrieval_and_record_preserves_manual_runs(client, auth_headers, workspace, monkeypatch):
    calls = []

    class ObservedEngine(api.RetrievalEngine):
        def __init__(self, docs, **kwargs):
            assert set(kwargs) == {"mode", "top_k", "threshold", "rerank"}
            assert all("private-query" not in text for _, text in docs)
            super().__init__(docs, **kwargs)

        def baseline(self, query):
            calls.append(("baseline", query))
            return super().baseline(query)

        def candidate(self, query, score):
            calls.append(("candidate", query))
            return super().candidate(query, score)

    monkeypatch.setattr(api, "RetrievalEngine", ObservedEngine)
    body = _body([], experiment={"candidate": "Manual", "unit": "ms", "runs": [{"baseline": "4", "candidate": "3"}]})
    before = (await client.put(workspace + "?revision=0", headers=auth_headers, json=body)).json()
    approval = await _approve(client, auth_headers, workspace, _input(revision=1))
    first, again = await asyncio.gather(*(_post(client, auth_headers, workspace, "/start", approval) for _ in range(2)))
    assert first["id"] == again["id"]
    await _finish()
    item, = await _list(client, auth_headers, workspace)
    assert item["status"] == "completed" and item["details"]["completed_pairs"] == 3
    assert item["details"]["result"]["count"] == 3
    assert item["details"]["usage"]["calls"] == 0
    assert [kind for kind, _ in calls] == ["baseline", "candidate", "candidate", "baseline", "baseline", "candidate"]
    assert all(calls[i][1] == calls[i + 1][1] for i in (0, 2, 4))
    assert (await client.get(workspace, headers=auth_headers)).json() == before
    row, = _get_conversation_db()._read("SELECT * FROM retrieval_benchmarks")
    assert "private-" not in json.dumps(dict(row))
    for _ in range(2):
        await _post(client, auth_headers, workspace, f"/{item['id']}/record", {"revision": 1, "confirm": True})
    after = (await client.get(workspace, headers=auth_headers)).json()
    assert after["revision"] == 2 and after["experiment"] == before["experiment"]
    assert len(after["decisions"]) == 1 and after["decisions"][0]["status"] == "experiment_result"


async def test_paid_consent_bound_caps_and_no_duplicate_calls(client, auth_headers, workspace, provider):
    approval = await _approve(client, auth_headers, workspace, _input("embedding"))
    assert not provider.called and _reserved() == 0
    for change in [{"allow_external": False}, {"max_tokens": 0}, {"max_cost_microusd": 0}]:
        await _post(client, auth_headers, workspace, "/start", {**approval, **change}, 422)
    assert not provider.called and _reserved() == 0
    item = await _post(client, auth_headers, workspace, "/start", approval)
    await _finish()
    again = await _post(client, auth_headers, workspace, "/start", approval)
    assert item["id"] == again["id"] and again["status"] == "completed"
    usage = again["details"]["usage"]
    assert usage["calls"] == provider.call_count == 2
    assert usage["tokens"] == usage["cost_microusd"] == _reserved() == 6
    assert usage["pending"] is None
    for call in provider.call_args_list:
        assert call.args[0].startswith("private-query") and len(call.args[1]) == 2
        assert all("private-id" not in s for s in call.args[1])


@pytest.mark.parametrize("failure", ["timeout", "invalid_usage"])
async def test_ambiguous_provider_result_keeps_reservation_without_replay(
    client, auth_headers, workspace, provider, failure, caplog,
):
    approval = await _approve(client, auth_headers, workspace, _input("embedding"))
    if failure == "timeout":
        provider.side_effect = TimeoutError("private-provider-details")
    else:
        provider.return_value = (0, 1000000, 1000000)
    await _post(client, auth_headers, workspace, "/start", approval)
    await _finish()
    retry = await _post(client, auth_headers, workspace, "/start", approval)
    assert retry["status"] == "failed" and retry["details"]["result"] is None
    assert retry["details"]["usage"]["pending"] and _reserved() == approval["max_cost_microusd"]
    assert provider.call_count == 1 and "private-provider-details" not in caplog.text


async def test_price_daily_cap_and_revision_changes_reject_old_approvals(client, auth_headers, workspace, provider, monkeypatch):
    data = _input("embedding")
    approval = await _approve(client, auth_headers, workspace, data)
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.5")
    await _post(client, auth_headers, workspace, "/start", approval, 409)
    monkeypatch.setenv("RESEARCH_DAILY_MICROUSD", "1")
    await _post(client, auth_headers, workspace, "/quote", data, 422)
    assert (await client.put(workspace + "?revision=0", headers=auth_headers, json=_body([]))).status_code == 200
    await _post(client, auth_headers, workspace, "/start", approval, 409)
    assert _reserved() == 0 and not provider.called


async def test_live_cap_reduction_stops_later_requests(client, auth_headers, workspace, provider, monkeypatch):
    def reduce_cap(*args, **kwargs):
        monkeypatch.setenv("RESEARCH_DAILY_MICROUSD", "1")
        return 0, 3, 3

    provider.side_effect = reduce_cap
    approval = await _approve(client, auth_headers, workspace, _input("embedding"))
    await _post(client, auth_headers, workspace, "/start", approval)
    await _finish()
    item, = await _list(client, auth_headers, workspace)
    assert item["status"] == "failed" and provider.call_count == 1 and _reserved() == 3


async def test_engine_lookup_error_is_not_silently_treated_as_project_deletion(client, auth_headers, workspace, monkeypatch):
    monkeypatch.setattr(api.RetrievalEngine, "candidate", Mock(side_effect=KeyError("private-label")))
    approval = await _approve(client, auth_headers, workspace, _input())
    await _post(client, auth_headers, workspace, "/start", approval)
    await _finish()
    item, = await _list(client, auth_headers, workspace)
    assert item["status"] == "failed" and item["details"]["result"] is None


@pytest.mark.parametrize("action", ["stop", "expire", "delete"])
async def test_inflight_request_stops_without_retries_or_partial_results(
    client, auth_headers, workspace, provider, action, monkeypatch,
):
    entered, release = threading.Event(), threading.Event()
    db = _get_conversation_db()

    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(8)
        return 0, 3, 3

    provider.side_effect = blocked
    approval = await _approve(client, auth_headers, workspace, _input("embedding"))
    item = await _post(client, auth_headers, workspace, "/start", approval)
    path = f"/{item['id']}/stop"
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert _reserved() == approval["max_cost_microusd"]
        if action == "stop":
            # Another project cannot spend this project's committed but unconfirmed reservation.
            monkeypatch.setenv("RESEARCH_DAILY_MICROUSD", str(approval["max_cost_microusd"]))
            other = await client.post(PROJECTS, headers=auth_headers, json={"name": "Contender"})
            project = other.json()["id"]
            contender = f"{PROJECTS}/{project}/workspace"
            second = await _approve(client, auth_headers, contender, _input("embedding"))
            await _post(client, auth_headers, contender, "/start", second, 409)
            assert not db._read("SELECT * FROM research_sample_usage WHERE project_id=?", (project,))
            draft = await runs._draft(client, auth_headers, workspace)
            await runs._act(client, auth_headers, workspace, draft, "start", 409)
            await _post(client, auth_headers, workspace, path, CONFIRM)
        elif action == "expire":
            with api.write(db) as conn:
                conn.execute("UPDATE retrieval_benchmarks SET deadline=0 WHERE id=?", (item["id"],))
            api.ledger.expire(db)
        else:
            result = await client.delete(workspace.removesuffix("/workspace") + "?revision=1", headers=auth_headers)
            assert result.status_code == 200
    finally:
        release.set()
        await _finish()
    assert provider.call_count == 1 and _reserved() == approval["max_cost_microusd"]
    if action == "delete":
        assert not db._read("SELECT * FROM retrieval_benchmarks")
        assert not db._read("SELECT * FROM research_sample_usage")
    else:
        stopped, = await _list(client, auth_headers, workspace)
        assert stopped["status"] == ("stopped" if action == "stop" else "expired")
        assert stopped["details"]["result"] is None
        await _post(client, auth_headers, workspace, f"/{item['id']}/record", CONFIRM, 409)


async def test_owner_and_reserved_search_samples(client, auth_headers, workspace):
    other = _auth("benchmark-outsider")
    assert (await client.get(workspace + PATH, headers=other)).status_code == 404
    await _post(client, other, workspace, "/quote", _input(), 404)
    run = await runs._draft(client, auth_headers, workspace)
    current = await runs._act(client, auth_headers, workspace, run, "start")
    data = _input()
    okay = await _approve(client, auth_headers, workspace, data)
    await _post(client, auth_headers, workspace, "/start", okay, 409)
    assert runs.advance_once(_get_conversation_db())
    await runs._act(client, auth_headers, workspace, current, "stop")
    overlap = {**data, "queries": data["queries"].replace("private-id-1", "private-explore-0")}
    blocked = await _approve(client, auth_headers, workspace, overlap)
    await _post(client, auth_headers, workspace, "/start", blocked, 409)
    item = await _post(client, auth_headers, workspace, "/start", okay)
    await _finish()
    await _post(client, other, workspace, f"/{item['id']}/record", CONFIRM, 404)
    # Re-keying the same questions must not allow another supposedly independent test.
    changed = {**data, "queries": data["queries"].replace("private-id-", "private-changed-")}
    replay = await _approve(client, auth_headers, workspace, changed)
    await _post(client, auth_headers, workspace, "/start", replay, 409)


@pytest.mark.parametrize("malformed", ["{", "{}", '{"protocol":"paired-top1-v1","usage":{}}'])
async def test_broken_expiry_never_blocks_offline_work_or_refunds_unknown_cost(
    client, auth_headers, workspace, malformed,
):
    db = _get_conversation_db()
    project_id = workspace.split("/")[-2]
    with api.write(db) as conn:
        conn.execute("INSERT INTO retrieval_daily_budget VALUES ('2027-01-01', 321)")
        conn.execute(
            """INSERT INTO retrieval_benchmarks
               (id,project_id,revision,project_revision,quote_id,status,created_at,updated_at,deadline,details)
               VALUES ('broken',?,0,1,'q','running','2027-01-01','2027-01-01',0,?)""",
            (project_id, malformed),
        )
    assert not runs.advance_once(db)
    assert db._read("SELECT status FROM retrieval_benchmarks")[0]["status"] == "failed"
    assert db._read("SELECT reserved_microusd FROM retrieval_daily_budget")[0]["reserved_microusd"] == 321
    assert await _list(client, auth_headers, workspace) == []
    draft = await runs._draft(client, auth_headers, workspace)
    await runs._act(client, auth_headers, workspace, draft, "start")
    assert runs.advance_once(db)
