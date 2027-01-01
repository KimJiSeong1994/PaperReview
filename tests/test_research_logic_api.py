"""Owner-scoped argument checks against real ASGI routes and disposable SQLite."""
from __future__ import annotations

import asyncio
from fractions import Fraction
from hashlib import sha256
import json
import operator
import os

import pytest
from scipy.stats import binomtest

from app.assistant import research_logic as logic
from app.assistant.research_inference import analyze_pairs
from routers.deps.storage import _get_conversation_db
from routers.research_logic import benchmark_facts
from tests import test_research_benchmarks as bench
from tests.test_bookmark_user_scoped_access import _auth
from tests.test_project_workspace import _body

workspace = bench.workspace
PATH = "/agent/logic"
BODY = {
    "revision": 0, "title": "별도 근거를 검토한다",
    "labels": {"A": "관측한 조건이 성립한다", "B": "결론이 성립한다"},
    "premises": ["A", "A -> B"], "conclusion": "B",
}


@pytest.fixture
def checker(monkeypatch):
    """Keep API persistence coverage on CI hosts without a Lean installation."""
    if not os.environ.get("RESEARCH_LEAN_BIN"):
        monkeypatch.setattr(logic, "_check", lambda source, names: ("verified", "4.0.0"))
    else:
        assert logic.available() and logic.lean_version()


async def _post(client, headers, path, body, status=200, action="check"):
    response = await client.post(path + PATH + "/" + action, headers=headers, json=body)
    assert response.status_code == status, (response.status_code, action)
    assert response.headers["cache-control"] == "private, no-store"
    assert "private-" not in response.text
    return response.json()


async def _record(client, headers, path, body, result, status=200, **changes):
    data = {**body, "confirm": True, "check_id": result["check_id"], **changes}
    return await _post(client, headers, path, data, status, "record")


def _values(facts):
    return {f["symbol"]: getattr(operator, f["op"])(int(f["left"]), int(f["right"])) for f in facts}


@pytest.mark.asyncio
@pytest.mark.parametrize("premises, conclusion, expected", [
    (["A", "A -> B"], "B", "entailed"),
    (["A -> B", "!B"], "A", "refuted"),
    (["A -> B", "B"], "A", "undetermined"),
    (["A", "!A"], "B", "inconsistent"),
    ([], "A | !A", "entailed"),
    ([], "A", "undetermined"),
])
async def test_own_argument_preview_is_read_only(client, auth_headers, workspace, checker, premises, conclusion, expected):
    before = (await client.get(workspace, headers=auth_headers)).json()
    body = {**BODY, "premises": premises, "conclusion": conclusion}
    result = await _post(client, auth_headers, workspace, body)
    assert result["status"] == expected
    assert result["lean_status"] == "verified"
    if os.environ.get("RESEARCH_LEAN_BIN"):
        assert result["lean_version"] == logic.lean_version()
    assert sha256(result["source"].encode()).hexdigest() == result["source_sha256"]
    assert BODY["title"] not in result["source"] and not result["facts"]
    assert (result["witness"] is not None) == (expected in ("entailed", "undetermined"))
    assert (result["counterexample"] is not None) == (expected in ("refuted", "undetermined"))
    assert (await client.get(workspace, headers=auth_headers)).json() == before
    assert not _get_conversation_db()._read("SELECT * FROM argument_checks")


@pytest.mark.asyncio
async def test_manual_check_approval_replay_history_and_project_deletion(client, auth_headers, workspace, checker):
    label = "자료의 표기 #eval 99 · by sorry"
    body = {**BODY, "labels": {**BODY["labels"], "B": label}}
    result = await _post(client, auth_headers, workspace, body)
    assert result["labels"]["B"] == label
    assert "#eval" not in result["source"] and "sorry" not in result["source"]
    await _record(client, auth_headers, workspace, body, result, 422, confirm=False)
    await _record(client, auth_headers, workspace, body, result, 422, confirm=1)
    await _record(client, auth_headers, workspace, body, result, 409, conclusion="!B")
    await _record(client, auth_headers, workspace, body, result, 409, title="다른 가설")
    assert not _get_conversation_db()._read("SELECT * FROM argument_checks")
    saved = await _record(client, auth_headers, workspace, body, result)
    assert saved["check"] == result
    assert saved["workspace"]["revision"] == 1
    assert len(saved["workspace"]["decisions"]) == 1
    assert saved["workspace"]["decisions"][0]["status"] == "proposed"
    assert await _record(client, auth_headers, workspace, body, result) == saved
    history = await client.get(workspace + PATH, headers=auth_headers)
    assert history.headers["cache-control"] == "private, no-store"
    assert len(history.json()["checks"]) == 1 and label not in history.text
    check_url = workspace + PATH + "/" + result["check_id"]
    assert (await client.get(check_url, headers=auth_headers)).json() == result
    other = _auth("external-reviewer")
    for endpoint in (workspace + PATH, check_url):
        assert (await client.get(endpoint, headers=other)).status_code == 404
    await _post(client, other, workspace, body, 404)
    await _record(client, other, workspace, body, result, 404)
    project = workspace.removesuffix("/workspace")
    assert (await client.delete(project + "?revision=1", headers=auth_headers)).status_code == 200
    assert (await client.get(check_url, headers=auth_headers)).status_code == 404
    assert not _get_conversation_db()._read("SELECT * FROM argument_checks")


@pytest.mark.asyncio
async def test_formula_rejects_freeform_code_and_unbound_symbols(client, auth_headers, workspace, monkeypatch):
    def never(*args, **kwargs):
        pytest.fail("untrusted input unexpectedly reached Lean")
    monkeypatch.setattr(logic, "_check", never)
    for data in [
        {"premises": ["A\n#eval private-test"]}, {"conclusion": "sorry"},
        {"conclusion": "A /- private-test -/"}, {"labels": {"X": "private-test"}},
        {"conclusion": "F"}, {"premises": ["A"] * 9}, {"premises": ["!" * 17 + "A"]},
        {"facts": [{"symbol": "A", "left": 0, "right": 1}]},
        {"source": "#eval private-text"}, {"conclusion": "A" * 121},
    ]:
        await _post(client, auth_headers, workspace, {**BODY, **data}, 422)


@pytest.mark.asyncio
async def test_unavailable_lean_cannot_be_saved_as_verified(client, auth_headers, workspace, monkeypatch):
    monkeypatch.delenv("RESEARCH_LEAN_BIN", raising=False)
    assert (await client.get(workspace + PATH, headers=auth_headers)).json() == {"available": False, "checks": []}
    result = await _post(client, auth_headers, workspace, BODY)
    assert result["status"] == "entailed" and result["lean_status"] == "unavailable"
    assert result["lean_version"] is None
    await _record(client, auth_headers, workspace, BODY, result, 409)
    assert not _get_conversation_db()._read("SELECT * FROM argument_checks")
    assert (await client.get(workspace, headers=auth_headers)).json()["revision"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("changed_project", [False, True])
async def test_stale_revision_rejected_without_a_partial_history(
    client, auth_headers, workspace, checker, changed_project,
):
    result = await _post(client, auth_headers, workspace, BODY)
    if changed_project:
        res = await client.put(workspace.removesuffix("/workspace") + "?revision=1", headers=auth_headers,
                               json={"name": "Different scope"})
    else:
        res = await client.put(workspace + "?revision=0", headers=auth_headers,
                               json=_body([], hypothesis="Keep this manual edit"))
    assert res.status_code == 200
    before = (await client.get(workspace, headers=auth_headers)).json()
    await _record(client, auth_headers, workspace, BODY, result, 409)
    assert (await client.get(workspace, headers=auth_headers)).json() == before
    assert not _get_conversation_db()._read("SELECT * FROM argument_checks")


@pytest.mark.asyncio
async def test_two_simultaneous_confirmations_create_only_one_decision(client, auth_headers, workspace, checker):
    item = await _post(client, auth_headers, workspace, BODY)
    body = {**BODY, "confirm": True, "check_id": item["check_id"]}
    responses = await asyncio.gather(*(client.post(workspace + PATH + "/record", headers=auth_headers,
                                                   json=body) for _ in range(2)))
    assert sorted(r.status_code for r in responses) in ([200, 409], [200, 200])
    assert len(_get_conversation_db()._read("SELECT * FROM argument_checks")) == 1
    state = (await client.get(workspace, headers=auth_headers)).json()
    assert state["revision"] == 1 and len(state["decisions"]) == 1


@pytest.mark.asyncio
async def test_binding_real_tfidf_measurements_never_copies_raw_queries(
    client, auth_headers, workspace, checker,
):
    approved = await bench._approve(client, auth_headers, workspace, bench._input())
    item = await bench._post(client, auth_headers, workspace, "/start", approved)
    await bench._finish()
    measured, = await bench._list(client, auth_headers, workspace)
    assert measured["status"] == "completed" and measured["id"] == item["id"]
    result = measured["details"]["result"]
    body = {**BODY, "benchmark_id": item["id"], "labels": {"F": "목표를 지지한다"},
            "premises": ["A & B & C & D & E -> F"], "conclusion": "A & B & C & D & E"}
    response = await _post(client, auth_headers, workspace, body)
    assert response["lean_status"] == "verified"
    assert set(response["labels"]) == set("ABCDEF")
    assert all(type(f["left"]) is type(f["right"]) is str for f in response["facts"])
    facts = _values(response["facts"])
    assert facts == {
        "A": result["delta_pp"] >= 1,
        "B": Fraction(str(result["candidate_p95_ms"])) * 100 <= Fraction(str(result["baseline_p95_ms"])) * 110,
        "C": result["ci_low_pp"] >= 1,
        "D": result["p_value"] < 0.05,
        "E": result["audit"]["reranked"] >= 1 and result["audit"]["distinct_targets"] >= 2,
    }
    assert response["status"] == ("entailed" if all(facts.values()) else "refuted")
    await _post(client, auth_headers, workspace, {**body, "labels": {"F": "의미", "A": "바꾼 정의"}}, 422)
    await _post(client, auth_headers, workspace, {**body, "benchmark_id": "missing"}, 404)
    await _post(client, _auth("different-researcher"), workspace, body, 404)
    saved = await _record(client, auth_headers, workspace, body, response)
    assert saved["workspace"]["decisions"][0]["status"] == "deferred"
    row, = _get_conversation_db()._read("SELECT details FROM argument_checks")
    assert json.loads(row["details"]) == response
    assert "private-" not in row["details"]
    assert "private-" not in json.dumps(saved)


def _observed(n, wins, losses, goal, p95, both=0):
    outcomes = ([(False, True)] * wins + [(True, False)] * losses + [(True, True)] * both
                + [(False, False)] * (n - wins - losses - both))
    return {
        "program": {"minimum_gain": goal, "max_latency_increase": "10"},
        "result": analyze_pairs(outcomes, minimum_gain=goal, baseline_ms=[0.1] * n, candidate_ms=[p95] * n),
    }


def test_fact_comparisons_use_unrounded_thresholds_and_exact_discordances():
    for n, w, loss, goal, p95 in [
        (3, 1, 0, "33.333333333333", 0.11), (3, 1, 0, "33.333333333334", 0.110000000001),
        (5, 5, 0, "0", 0.109999999999), (6, 6, 0, "0", 0.1),
        (100, 100, 0, "100", 0.1), (100, 0, 100, "0", 0.1), (50, 40, 1, "1", 0.11),
    ]:
        data = _observed(n, w, loss, goal, p95)
        lower = data["result"]["ci_low_pp"]
        _, facts = benchmark_facts(data)
        expected = {
            "A": Fraction(100 * (w - loss), n) >= Fraction(goal),
            "B": Fraction(str(p95)) <= Fraction("0.11"),
            "C": lower > 0 and Fraction(str(lower)) >= Fraction(goal),
            "D": binomtest(w, w + loss, 0.5).pvalue < 0.05,
        }
        assert _values(facts) == expected
        assert all(0 <= f["left"] <= 10**40 and 0 <= f["right"] <= 10**40 for f in facts)


@pytest.mark.asyncio
async def test_retry_cannot_relabel_a_previously_verified_receipt(client, auth_headers, workspace, checker):
    result = await _post(client, auth_headers, workspace, BODY)
    saved = await _record(client, auth_headers, workspace, BODY, result)
    for change in [
        {"title": "기록된 논증을 다른 주장에 연결"}, {"premises": []}, {"conclusion": "!B"},
        {"labels": {**BODY["labels"], "A": "전혀 다른 조건"}}, {"benchmark_id": "other"},
        {"revision": 1},
    ]:
        await _record(client, auth_headers, workspace, BODY, result, 409, **change)
    assert await _record(client, auth_headers, workspace, BODY, result) == saved
    assert len(_get_conversation_db()._read("SELECT * FROM argument_checks")) == 1


@pytest.mark.parametrize("bad", [
    {"wins": -1, "losses": 1, "candidate_correct": 0, "baseline_correct": 2},
    {"wins": True}, {"count": 3.0}, {"candidate_correct": True, "baseline_correct": 0},
    {"candidate_correct": 4, "baseline_correct": 3},
    {"candidate_correct": 0, "baseline_correct": -1},
    {"wins": 2, "losses": 1, "candidate_correct": 3, "baseline_correct": 2},
    {"wins": 2, "losses": 1, "candidate_correct": 1, "baseline_correct": 0},
    {"baseline_p95_ms": -1}, {"candidate_p95_ms": -0.1}, {"ci_low_pp": -101},
    {"p_value": 0.001}, {"ci_high_pp": 0}, {"audit": {"reranked": -1, "distinct_targets": 2}},
])
def test_invalid_stored_measurements_never_become_proof_assumptions(bad):
    data = _observed(3, 1, 0, "1", 0.11, both=1)
    data["result"].update(bad)
    with pytest.raises(ValueError):
        benchmark_facts(data)


@pytest.mark.asyncio
async def test_identical_prose_is_not_a_formal_equivalence(client, auth_headers, workspace):
    body = {**BODY, "labels": {"A": "지표가  개선된다", "B": "지표가 개선된다"},
            "premises": ["A"], "conclusion": "B"}
    checked = await _post(client, auth_headers, workspace, body)
    assert checked["status"] == "undetermined"
    assert any("한 기호" in warning for warning in checked["warnings"])
