"""End-to-end policy checks against the actual owner-bound notebook API."""
from unittest.mock import AsyncMock

import pytest

from app.assistant import turn_runner
from routers.deps.middleware import limiter
from tests import test_research_agent as research
from tests import test_research_benchmarks as bench
from tests.test_bookmark_user_scoped_access import _auth
from tests.test_project_workspace import _body

notebook = research.notebook
study = research.study
workspace = bench.workspace
pytestmark = pytest.mark.asyncio
URL = "/agent/workflow"
GOAL = {"goal": "Recall 기준과 후보를 비교해줘", "project_revision": 1, "revision": 1}
PLAN = {**GOAL, "source_keys": research.KEYS, "minimum_gain": "1", "direction": "higher"}


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    limiter.reset()
    blocked = AsyncMock(side_effect=AssertionError("unexpected model call"))
    monkeypatch.setattr(turn_runner, "stream_llm", blocked)
    yield
    blocked.assert_not_awaited()
    limiter.reset()


async def request(client, headers, url, data, status=200, *, advance=False):
    result = await client.post(url + URL + ("/advance" if advance else ""), json=data, headers=headers)
    assert result.status_code == status, (result.status_code, result.text[:200])
    assert result.headers["cache-control"] == "private, no-store"
    return result.json()


async def test_plan_recheck_advance_and_manual_approval(client, auth_headers, notebook):
    url, cells, _ = notebook
    out = await request(client, auth_headers, url, PLAN)
    assert out["action"] == "propose" and out["status"] == "ready"
    assert out["comparison"]["delta"] == "+1.75%p" and out["external_calls"] == 0
    assert [s["tool"] for s in out["steps"]] == ["scope", "compare", "design", "decide"]
    assert [e["key"] for e in out["evidence"]] == research.KEYS
    assert out["design"]["repetitions"] == 3 and "private-note" not in str(out)
    proposals = url + "/agent"
    assert (await client.get(proposals, headers=auth_headers)).json()["proposals"] == []
    body = {**PLAN, "receipt_id": out["receipt_id"], "confirm": True}
    await request(client, auth_headers, url, {**body, "confirm": False}, 422, advance=True)
    await request(client, auth_headers, url, {**body, "goal": "다른 질문"}, 409, advance=True)
    await request(client, auth_headers, url, {**body, "source_keys": research.KEYS[::-1]}, 409, advance=True)
    act = await request(client, auth_headers, url, body, advance=True)
    assert act["proposal_id"] and act["action"] == "propose"
    assert await request(client, auth_headers, url, body, advance=True) == act
    record, = (await client.get(proposals, headers=auth_headers)).json()["proposals"]
    assert record["status"] == "pending" and record["id"] == act["proposal_id"]
    assert (await client.get(url, headers=auth_headers)).json()["revision"] == 1
    path = proposals + "/" + record["id"] + "/approve"
    approved = await client.post(path, headers=auth_headers, json={"revision": 1, "confirm": True})
    assert approved.status_code == 200
    current = (await client.get(url, headers=auth_headers)).json()
    assert current["revision"] == 2 and current["experiment"]["source_keys"] == research.KEYS
    await request(client, auth_headers, url, body, 409, advance=True)


async def test_no_implicit_reads_or_out_of_scope_actions(client, auth_headers, notebook):
    url, _, _ = notebook
    blocked = await request(client, auth_headers, url, GOAL)
    assert blocked["status"] == "blocked" and blocked["action"] == "none" and not blocked["evidence"]
    assert blocked["measurement"] is None and blocked["verification"] is None
    assert "private-" not in str(blocked)
    await request(client, _auth("workflow-reader"), url, PLAN, 404)
    await request(client, auth_headers, url, {**PLAN, "project_revision": 2}, 409)
    await request(client, auth_headers, url, {**PLAN, "benchmark_id": "missing"}, 404)
    for changes in [{"goal": "  "}, {"goal": "z"*501}, {"source_keys": [research.KEYS[0]]*2},
                    {"semantic": True}, {"use_experiment": 1}, {"use_ai": True}, {"repetitions": 31},
                    {"source_keys": ["invalid"]}, {"goal": "private-goal", "unexpected": "private-data"}]:
        invalid = await request(client, auth_headers, url, {**PLAN, **changes}, 422)
        assert "private-" not in str(invalid)


async def test_rejects_missing_or_mismatched_source_before_commit(client, auth_headers, notebook):
    url, cells, _ = notebook
    result = await request(client, auth_headers, url, PLAN)
    body = {**PLAN, "receipt_id": result["receipt_id"], "confirm": True}
    cells[research.KEYS[1]]["conditions"]["model"] = "different"
    held = await request(client, auth_headers, url, PLAN)
    assert held["status"] == "blocked" and held["comparison"]["delta"] is None
    assert held["action"] == "none" and not held["design"] and held["blockers"]
    await request(client, auth_headers, url, body, 409, advance=True)
    cells.clear()
    await request(client, auth_headers, url, PLAN, 409)
    await request(client, auth_headers, url, body, 409, advance=True)


async def test_owned_pdf_search_is_nonmutating_until_explicit_pin(client, auth_headers, study):
    url, sources = study
    doc = sources[0]
    search = {**GOAL, "goal": "응답 시간 지연", "sources": [doc]}
    await request(client, auth_headers, url, {**search, "revision": 0}, 404)
    initial = await client.put(url+"?revision=0", headers=auth_headers, json=_body(sources))
    assert initial.status_code == 200
    result = await request(client, auth_headers, url, search)
    assert result["action"] == "pin" and result["status"] == "review"
    assert result["evidence"][0]["page"] == 2 and "PRIVATE_ABSTRACT" not in str(result)
    assert not (await client.get(url, headers=auth_headers)).json()["cards"]
    approved = {**search, "receipt_id": result["receipt_id"], "confirm": True}
    await request(client, auth_headers, url, {**approved, "receipt_id": "0"*64}, 409, advance=True)
    done = await request(client, auth_headers, url, approved, advance=True)
    assert done["revision"] == 2
    state = (await client.get(url, headers=auth_headers)).json()
    assert [c["key"] for c in state["cards"]] == [e["key"] for e in result["evidence"]]
    assert state["cards"][0]["passage"]["page"] == 2 and state["hypothesis"] == initial.json()["hypothesis"]
    await request(client, auth_headers, url, approved, 409, advance=True)


async def test_uses_actual_measurement_and_rechecks_benchmark(client, auth_headers, workspace):
    approval = await bench._approve(client, auth_headers, workspace, bench._input())
    item = await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    out = await request(client, auth_headers, workspace, {
        **GOAL, "revision": 0, "benchmark_id": item["id"], "use_experiment": True,
    })
    assert out["measurement"]["status"] == "pending" and not out["evidence"]
    assert out["action"] == "none"
    verified = out["verification"]
    assert len(verified["criteria"]) == 5
    assert verified["status"] == ("entailed" if all(c["met"] for c in verified["criteria"]) else "refuted")
    assert [s["tool"] for s in out["steps"]] == ["scope", "measure", "verify", "decide"]
    assert (await client.get(workspace, headers=auth_headers)).json()["revision"] == 0


@pytest.mark.parametrize("goal", ["Recall@10 비교", "지연 시간만 비교하세요", "Recall과 precision 모두 비교"])
async def test_does_not_replace_the_requested_metric(client, auth_headers, notebook, goal):
    url, _, _ = notebook
    result = await request(client, auth_headers, url, {**PLAN, "goal": goal})
    assert result["status"] == "blocked" and result["action"] == "none"
    assert result["comparison"]["delta"] is None and result["design"] is None


async def test_qualified_metric_can_come_from_the_common_protocol(client, auth_headers, notebook):
    url, cells, _ = notebook
    for cell in cells.values():
        cell["conditions"]["protocol"] = "Recall @ 10"
    result = await request(client, auth_headers, url, {**PLAN, "goal": "Recall@10의 개선 폭"})
    assert result["action"] == "propose"


@pytest.mark.parametrize("change", ["", "unit", "candidate", "metric", "source_keys"])
async def test_measured_experiment_is_bound_to_its_actual_methods(client, auth_headers, notebook, change):
    url, _, body = notebook
    exp = dict(candidate="GraphRAG", metric="Recall", unit="%", direction="higher", minimum_gain="1",
               repetitions=1, source_keys=research.KEYS, runs=[{"baseline":"71", "candidate":"80"}])
    if change:
        exp[change] = {"unit": "ms", "candidate": "Other", "metric": "Latency", "source_keys": research.KEYS[::-1]}[change]
    stored = await client.put(url + "?revision=1", headers=auth_headers,
                              json={**body, "experiment":exp, "baseline":"Dense RAG"})
    assert stored.status_code == 200
    result = await request(client, auth_headers, url, {**GOAL, "revision": 2, "use_experiment": True})
    assert result["measurement"]["status"] == ("pending" if change else "met")
    assert not result["evidence"] and result["action"] == "none"


async def test_finds_alternative_without_swapping_requested_methods(client, auth_headers, notebook):
    from app.assistant.research_workflow import evidence_selection

    _, cells, _ = notebook
    def source(key, row, table, budget):
        p = {**cells[research.KEYS[0]], "row": row, "table": table, "key": key, "text": f"{row} | Recall | 72.50%"}
        p["conditions"] = {**p["conditions"], "budget": budget}
        return {"kind": "review", "id": "r", "key": key, "passage": p}
    items = [source("a", "DenseRAG", "1", "4k"), source("b", "GraphRAG", "1", "8k"),
             source("c", "Alpha", "2", "8k"), source("d", "Beta", "2", "8k")]
    named, _ = evidence_selection("DenseRAG 대 GraphRAG Recall 비교", [], items)
    assert [x["key"] for x in named] == ["a", "b"]
    compatible, _ = evidence_selection("Recall 비교", items[:2], items[2:])
    assert [x["key"] for x in compatible] == ["c", "d"]


@pytest.mark.parametrize("goal,tool", [("임계값 반복 실험", "runs"), ("예측 파일 재평가", "replay"),
                                      ("전제와 논증 검증", "logic"), ("검색 실측", "benchmarks")])
async def test_missing_scope_routes_only_to_matching_input_screen(client, auth_headers, notebook, goal, tool):
    result = await request(client, auth_headers, notebook[0], {**GOAL, "goal": goal})
    assert result["next"]["tool"] == tool and result["action"] == "none" and not result["evidence"]


async def test_bounded_retry_only_on_explicit_sources_finds_peer_after_six(client, auth_headers, notebook, monkeypatch):
    from routers import research_workflow

    url, cells, _ = notebook
    a, b = [cells[k] for k in research.KEYS]
    unrelated = [{"key": str(i)*64, "type": "review", "text": "Recall context"} for i in range(5)]
    calls = []
    async def ranked(principal, refs, question, *, limit=6):
        calls.append(limit)
        assert refs == [{"kind": "review", "id": "private-review"}]
        return [{**refs[0], "title":"paper", "status":"ready", "passages":[a, *unrelated, b][:limit]}]

    monkeypatch.setattr(research_workflow, "collect_evidence", ranked)
    result = await request(client, auth_headers, url, {**GOAL, "sources":[{"kind":"review","id":"private-review"}]})
    assert calls == [6, 24]
    assert [e["key"] for e in result["evidence"]] == research.KEYS
    assert result["action"] == "propose" and result["search_info"]["candidate_count"] == 7
    assert "추가 탐색" in result["steps"][1]["message"]


async def test_losing_a_source_during_design_aborts_without_partial_output(client, auth_headers, notebook, monkeypatch):
    from routers import research_workflow

    url, cells, _ = notebook
    original = research_workflow.propose_design
    async def revoke(*args, **kwargs):
        result = await original(*args, **kwargs)
        cells.clear()
        return result

    monkeypatch.setattr(research_workflow, "propose_design", revoke)
    error = await request(client, auth_headers, url, PLAN, 409)
    assert "private-review" not in str(error)
    assert not (await client.get(url + "/agent", headers=auth_headers)).json()["proposals"]


async def test_stops_for_unrelated_source_goal_instead_of_naming_a_winner(client, auth_headers, notebook):
    result = await request(client, auth_headers, notebook[0], {**PLAN,"goal":"Alpha vs Beta Recall 비교"})
    assert result["action"] == "none" and result["comparison"]["delta"] is None


async def test_never_copies_a_conflicting_claim_into_an_automatic_proposal(client, auth_headers, notebook):
    url, cells, _ = notebook
    cells[research.KEYS[0]]["verification_status"] = "contradicted"
    out = await request(client, auth_headers, url, PLAN)
    assert out["status"] == "blocked" and out["action"] == "none" and out["design"] is None
    assert out["next"]["tool"] == "claim"


async def test_no_unrelated_keyword_hit_does_not_fabricate_evidence(client, auth_headers, study):
    url, sources = study
    res = await request(client, auth_headers, url, {
        **GOAL,"revision":0,"sources":[sources[1]],"goal":"해왕성 위성의 궤도는?",
    })
    assert res["status"] == "blocked" and res["action"] == "none" and res["evidence"] == []


async def test_same_saved_labels_cannot_imply_alignment_with_a_different_goal(client, auth_headers, notebook):
    url, _, body = notebook
    exp = dict(candidate="Graph", metric="latency", unit="ms", direction="lower", minimum_gain="1",
               repetitions=1, source_keys=[], runs=[{"baseline":"100", "candidate":"75"}])
    saved = await client.put(url + "?revision=1", headers=auth_headers,
                             json={**body, "experiment":exp, "baseline":"Dense"})
    assert saved.status_code == 200
    result = await request(client, auth_headers, url, {**GOAL, "revision":2,"use_experiment":True})
    assert result["measurement"]["status"] == "pending" and result["status"] == "blocked"
    result = await request(client, auth_headers, url,
                           {**GOAL, "revision":2, "goal":"지연 시간 검토","use_experiment":True})
    assert result["measurement"]["status"] == "met" and result["action"] == "none"


async def test_does_not_propose_an_unrelated_pair_on_a_weak_semantic_match(client, auth_headers, notebook, monkeypatch):
    from routers import research_workflow

    url, cells, _ = notebook
    ref = {"kind":"review","id":"private-review"}
    async def irrelevant(*args):
        return [{**ref, "title":"title", "passages":list(cells.values()), "status":"ready"}], {
            "mode":"hybrid", "reason":"ok", "candidate_count":2}
    monkeypatch.setattr(research_workflow, "semantic_evidence", irrelevant)
    out = await request(client, auth_headers, url, {
        **GOAL,"sources":[ref], "semantic":True, "goal":"천체의 궤도를 연구한 분야",
    })
    assert out["action"] == "none" and out["design"] is None
    assert out["comparison"]["delta"] is None


async def test_non_mutating_workflow_cannot_advance_when_no_operation_is_offered(client, auth_headers, notebook):
    url, _, _ = notebook
    result = await request(client, auth_headers, url, GOAL)
    await request(client, auth_headers, url,
                  {**GOAL, "receipt_id":result["receipt_id"], "confirm":True}, 409, advance=True)
    assert (await client.get(url,headers=auth_headers)).json()["revision"] == 1
