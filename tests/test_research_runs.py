"""Real HTTP/SQLite checks for approval, bounded local search and one-shot confirmation."""

import asyncio
import json
from datetime import datetime

import pytest

from routers.deps.middleware import limiter
from routers.deps.storage import _get_conversation_db
from routers.research_runs import advance_once
from tests.test_bookmark_user_scoped_access import _auth
from tests.test_project_workspace import PROJECTS, _body

pytestmark = pytest.mark.asyncio
PROGRAM = {
    "title": "Routing trial", "baseline": "Dense", "candidate": "Graph",
    "model_version": "model-1", "router_version": "router-1", "strategy": "adaptive",
    "thresholds": ["0.4", "0.7"], "minimum_gain": "1", "max_null_drop": "1",
    "max_latency_increase": "10", "max_candidates": 2, "patience": 2,
    "max_evaluations": 10, "max_seconds": 120,
}
AGENT = "/agent/runs"


def _input(*, revision=0, confirm_loss=False, ties=False, prefix="", **settings):
    # Both candidates improve on the explore baseline. Only 0.4 also routes the
    # medium-confidence example. No question identifier or answer may leave the scorer.
    gold = ["query_id,dataset_version,split,question_type,reference"]
    predictions = []
    for split in ("explore", "confirm"):
        for n, score in enumerate(("0.1", "0.95", "0.5")):
            query = f"{prefix}private-{split}-{n}"
            kind = "Null" if n == 0 else "Temporal"
            gold.append(f"{query},v1,{split},{kind},private-gold")
            loss = split == "confirm" and confirm_loss
            predictions.append({
                "query_id": query, "dataset_version": "v1", "split": split,
                "baseline": "private-gold" if not n or ties or loss else "private-wrong",
                "candidate": "private-wrong" if n and loss else "private-gold",
                "route_score": score, "baseline_ms": 100, "candidate_ms": 102, "router_ms": 2,
            })
    return {
        "revision": revision, "program": {**PROGRAM, **settings},
        "reference": "\n".join(gold), "predictions": json.dumps(predictions[::-1]),
    }


@pytest.fixture
async def workspace(client, auth_headers):
    limiter.reset()
    response = await client.post(PROJECTS, headers=auth_headers, json={"name": "Experiment"})
    assert response.status_code == 201, response.text
    yield f"{PROJECTS}/{response.json()['id']}/workspace"
    limiter.reset()


async def _draft(client, headers, workspace, **kw):
    reply = await client.post(workspace + AGENT, headers=headers, json=_input(**kw))
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "private, no-store"
    assert "private-" not in reply.text
    item = reply.json()
    assert item["status"] == "draft"
    assert item["details"]["trials"] == [] and item["details"]["confirmation"] is None
    return item


async def _read(client, headers, workspace, item):
    response = await client.get(workspace + AGENT, headers=headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    assert all(key not in response.text for key in ("private-", "explore_ids", "confirm_ids"))
    return next(v for v in response.json()["runs"] if v["id"] == item["id"])


async def _act(client, headers, workspace, item, action, expected=200, **overrides):
    body = {
        "revision": item["revision"], "version": item["details"]["version"],
        "confirm": True, **overrides,
    }
    url = f"{workspace}{AGENT}/{item['id']}/{action}"
    response = await client.post(url, headers=headers, json=body)
    assert response.status_code == expected, response.text
    if expected == 200:
        assert response.headers["cache-control"] == "private, no-store"
        assert "private-" not in response.text
        return response.json()["run"]


def _assert_erased(db, item):
    row, = db._read(
        "SELECT exploration,confirmation,sample_keys FROM research_runs WHERE id=?", (item["id"],),
    )
    assert all(value is None for value in row)


def _drain(db):
    for _ in range(20):
        if not advance_once(db):
            return
    pytest.fail("The two-candidate run did not terminate within the worker budget")


async def test_draft_is_inert_and_actions_bind_the_server_program(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace)
    db = _get_conversation_db()
    assert not advance_once(db)
    assert item == await _read(client, auth_headers, workspace, item)
    assert item == await _draft(client, auth_headers, workspace)
    row, = db._read("SELECT * FROM research_runs WHERE id=?", (item["id"],))
    assert "private-" not in json.dumps(dict(row))
    for changes in ({"confirm": False}, {"confirm": 1}, {"program": {"max_candidates": 6}}):
        await _act(client, auth_headers, workspace, item, "start", 422, **changes)
    await _act(client, auth_headers, workspace, item, "start", 409, version=item["details"]["version"] + 1)
    assert not advance_once(db)
    first = await _act(client, auth_headers, workspace, item, "start")
    repeat = await _act(client, auth_headers, workspace, item, "start")
    assert first["id"] == repeat["id"] and first["status"] == repeat["status"] == "queued"
    assert advance_once(db)
    active = await _read(client, auth_headers, workspace, item)
    assert active["details"]["confirmation"] is None
    assert len(active["details"]["trials"]) == 1
    assert active["details"]["evaluated_rows"] == 3
    await _act(client, auth_headers, workspace, item, "stop", 409)
    paused = await _act(client, auth_headers, workspace, active, "pause")
    assert paused["status"] == "paused" and not advance_once(db)
    other = await _draft(client, auth_headers, workspace, prefix="another-")
    await _act(client, auth_headers, workspace, other, "start", 409)
    resumed = await _act(client, auth_headers, workspace, paused, "resume")
    stopped = await _act(client, auth_headers, workspace, resumed, "stop")
    assert stopped["status"] == "stopped" and not advance_once(db)
    assert stopped["details"]["trials"] == active["details"]["trials"]
    assert stopped["details"]["confirmation"] is None
    _assert_erased(db, stopped)
    await _act(client, auth_headers, workspace, stopped, "resume", 409)
    await _act(client, auth_headers, workspace, stopped, "record", 409)


@pytest.mark.parametrize("confirm_loss", [False, True])
async def test_single_independent_check_and_manual_record_only(client, auth_headers, workspace, confirm_loss):
    db = _get_conversation_db()
    initial = _body([], experiment={"candidate": "Manual", "unit": "ms", "metric": "Latency",
                                    "runs": [{"baseline": "4", "candidate": "2"}]})
    saved = await client.put(workspace + "?revision=0", headers=auth_headers, json=initial)
    assert saved.status_code == 200
    draft = await _draft(client, auth_headers, workspace, revision=1, confirm_loss=confirm_loss)
    await _act(client, auth_headers, workspace, draft, "start")
    # Emulate concurrent consumers and a restarted process with independent DB locks.
    second = type(db)(db._db_path)
    await asyncio.gather(asyncio.to_thread(_drain, db), asyncio.to_thread(_drain, second))
    finished = await _read(client, auth_headers, workspace, draft)
    details = finished["details"]
    assert finished["status"] == "completed" and not details["recorded"]
    assert len(details["trials"]) == 2
    assert {t["threshold"] for t in details["trials"]} == {"0.4", "0.7"}
    assert details["best_threshold"] == details["confirmation"]["threshold"] == "0.4"
    assert details["confirmation"]["verdict"] == ("missed" if confirm_loss else "met")
    assert details["evaluated_rows"] == 9
    _assert_erased(db, finished)
    ledger = db._read("SELECT role, COUNT(*) AS n FROM research_sample_usage GROUP BY role", ())
    assert {row["role"]: row["n"] for row in ledger} == {"explore": 3, "confirm": 3}
    assert not advance_once(db)
    assert (await client.get(workspace, headers=auth_headers)).json() == saved.json()
    for _ in range(2):
        recorded = await _act(client, auth_headers, workspace, finished, "record")
        assert recorded["details"]["recorded"]
    latest = (await client.get(workspace, headers=auth_headers)).json()
    assert latest["revision"] == 2 and latest["experiment"] == saved.json()["experiment"]
    decision, = latest["decisions"]
    assert decision["status"] == "experiment_result" and "private-" not in str(decision)


@pytest.mark.parametrize("limit", [{"max_evaluations": 6}, {"max_candidates": 1, "patience": 1}])
async def test_budget_reserves_the_final_check(client, auth_headers, workspace, limit):
    item = await _draft(client, auth_headers, workspace, **limit)
    await _act(client, auth_headers, workspace, item, "start")
    _drain(_get_conversation_db())
    final = await _read(client, auth_headers, workspace, item)
    d = final["details"]
    assert len(d["trials"]) == 1 and d["evaluated_rows"] == 6
    assert d["confirmation"]["threshold"] == d["trials"][0]["threshold"] == "0.7"


async def test_no_positive_delta_does_not_consume_confirmation(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace, ties=True, minimum_gain="0", patience=1)
    await _act(client, auth_headers, workspace, item, "start")
    _drain(_get_conversation_db())
    d = (await _read(client, auth_headers, workspace, item))["details"]
    assert d["best_threshold"] is None and d["confirmation"] is None
    assert d["evaluated_rows"] == 3 and len(d["trials"]) == 1
    # Confirmation data was never scored, so a new experiment can still reserve it.
    fresh = await _draft(client, auth_headers, workspace, title="New hypothesis")
    await _act(client, auth_headers, workspace, fresh, "start")


async def test_unapproved_draft_expires_without_consuming_a_single_sample(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace)
    db = _get_conversation_db()
    expires = datetime.fromisoformat(item["details"]["draft_expires_at"]).timestamp()
    assert advance_once(db, now=expires + 1)
    expired = await _read(client, auth_headers, workspace, item)
    assert expired["status"] == "expired" and not expired["details"]["trials"]
    _assert_erased(db, expired)
    assert not db._read("SELECT sample FROM research_sample_usage", ())
    await _act(client, auth_headers, workspace, expired, "start", 409)


async def test_expiry_survives_pause_and_restart(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace)
    active = await _act(client, auth_headers, workspace, item, "start")
    paused = await _act(client, auth_headers, workspace, active, "pause")
    deadline = datetime.fromisoformat(paused["details"]["deadline_at"]).timestamp()
    db = _get_conversation_db()
    assert advance_once(type(db)(db._db_path), now=deadline + 1)
    expired = await _read(client, auth_headers, workspace, item)
    assert expired["status"] == "expired" and expired["details"]["evaluated_rows"] == 0
    _assert_erased(db, expired)
    await _act(client, auth_headers, workspace, expired, "resume", 409)
    await _act(client, auth_headers, workspace, expired, "record", 409)


@pytest.mark.parametrize(("used", "requested"), [
    ("confirm", "confirm"), ("confirm", "explore"), ("explore", "confirm"),
])
async def test_an_independent_sample_is_never_recycled(client, auth_headers, workspace, used, requested):
    item = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, item, "start")
    _drain(_get_conversation_db())
    fresh = _input(title="One reused ID", prefix="new-")
    for key in ("reference", "predictions"):
        fresh[key] = fresh[key].replace(f"new-private-{requested}-2", f"private-{used}-2")
    reply = await client.post(workspace + AGENT, headers=auth_headers, json=fresh)
    assert reply.status_code == 200, reply.text
    await _act(client, auth_headers, workspace, reply.json(), "start", 409)
    assert not advance_once(_get_conversation_db())
    # Reusing only exploration rows with a fresh confirmation split is intentional.
    fresh = _input(title="New confirmation")
    for key in ("reference", "predictions"):
        fresh[key] = fresh[key].replace("private-confirm-", "fresh-confirm-")
    response = await client.post(workspace + AGENT, headers=auth_headers, json=fresh)
    assert response.status_code == 200
    await _act(client, auth_headers, workspace, response.json(), "start")


async def test_stale_project_or_notebook_cannot_silently_continue(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace)
    project = workspace.removesuffix("/workspace")
    changed = await client.put(project + "?revision=1", headers=auth_headers, json={"name": "Other scope"})
    assert changed.status_code == 200
    await _act(client, auth_headers, workspace, item, "start", 409)
    new = await _draft(client, auth_headers, workspace, title="Updated")
    await _act(client, auth_headers, workspace, new, "start")
    res = await client.put(workspace + "?revision=0", headers=auth_headers, json=_body([]))
    assert res.status_code == 200
    _drain(_get_conversation_db())
    stale = await _read(client, auth_headers, workspace, new)
    assert stale["status"] in {"expired", "stopped", "failed"}
    assert stale["details"]["trials"] == [] and stale["details"]["confirmation"] is None
    await _act(client, auth_headers, workspace, stale, "record", 409, revision=1)


async def test_project_and_owner_isolation_and_cascade(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace)
    foreign = _auth("another-research-account")
    assert (await client.get(workspace + AGENT)).status_code == 401
    assert (await client.get(workspace + AGENT, headers=foreign)).status_code == 404
    assert (await client.post(workspace + AGENT, headers=foreign, json=_input())).status_code == 404
    await _act(client, foreign, workspace, item, "start", 404)
    other = await client.post(PROJECTS, headers=auth_headers, json={"name": "Other project"})
    other_url = f"{PROJECTS}/{other.json()['id']}/workspace"
    await _act(client, auth_headers, other_url, item, "start", 404)
    await _act(client, auth_headers, workspace, item, "start")
    assert advance_once(_get_conversation_db())
    deleted = await client.delete(workspace.removesuffix("/workspace") + "?revision=1", headers=auth_headers)
    assert deleted.status_code == 200
    assert not _get_conversation_db()._read("SELECT id FROM research_runs", ())
    assert not _get_conversation_db()._read("SELECT sample FROM research_sample_usage", ())
    assert not advance_once(_get_conversation_db())
    assert (await client.get(workspace + AGENT, headers=auth_headers)).status_code == 404


@pytest.mark.parametrize("bad", [
    {"thresholds": ["0.4", "0.40"]}, {"thresholds": ["0.5", "1.2"]},
    {"strategy": "shell"}, {"max_evaluations": 5}, {"max_seconds": 0},
    {"patience": True}, {"max_candidates": 0}, {"command": "invalid"},
])
async def test_invalid_constraints_fail_before_queueing(client, auth_headers, workspace, bad):
    result = await client.post(workspace + AGENT, headers=auth_headers, json=_input(**bad))
    assert result.status_code == 422, result.text
    assert (await client.get(workspace + AGENT, headers=auth_headers)).json() == {"runs": []}
    assert not advance_once(_get_conversation_db())


async def test_failed_scorer_publishes_no_partial_score_and_does_not_block_other_projects(
    client, auth_headers, workspace, monkeypatch, caplog,
):
    from routers import research_runs

    db = _get_conversation_db()
    item = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, item, "start")

    def fail_after_partial_score(details, observations):
        details["trials"].append({"delta": "private-secret"})
        raise ValueError("private-exception")

    with monkeypatch.context() as patch:
        patch.setattr(research_runs, "step", fail_after_partial_score)
        assert advance_once(db)
    failed = await _read(client, auth_headers, workspace, item)
    assert failed["status"] == "failed" and not failed["details"]["trials"]
    assert failed["details"]["confirmation"] is None
    assert "private-exception" not in caplog.text
    _assert_erased(db, failed)
    await _act(client, auth_headers, workspace, failed, "record", 409)
    # Reusing the same query IDs in another project should remain independent.
    other = await client.post(PROJECTS, headers=auth_headers, json={"name": "Independent"})
    second = f"{PROJECTS}/{other.json()['id']}/workspace"
    new = await _draft(client, auth_headers, second)
    await _act(client, auth_headers, second, new, "start")
    _drain(db)
    assert (await _read(client, auth_headers, second, new))["status"] == "completed"


async def test_stop_after_finalist_selection_never_reads_holdout(client, auth_headers, workspace):
    db = _get_conversation_db()
    item = await _draft(client, auth_headers, workspace, max_evaluations=6)
    await _act(client, auth_headers, workspace, item, "start")
    assert advance_once(db)
    finalist = await _read(client, auth_headers, workspace, item)
    assert finalist["details"]["phase"] == "confirm" and finalist["details"]["best_threshold"]
    assert finalist["details"]["confirmation"] is None
    assert not db._read("SELECT sample FROM research_sample_usage WHERE role='confirm'", ())
    await _act(client, auth_headers, workspace, finalist, "stop")
    assert not advance_once(db)
    assert not db._read("SELECT sample FROM research_sample_usage WHERE role='confirm'", ())
    _assert_erased(db, item)


async def test_record_rejects_newer_notebook_and_keeps_its_contents(client, auth_headers, workspace):
    item = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, item, "start")
    _drain(_get_conversation_db())
    final = await _read(client, auth_headers, workspace, item)
    response = await client.put(workspace + "?revision=0", headers=auth_headers,
                                json=_body([], hypothesis="Edited from another tab"))
    assert response.status_code == 200
    for revision in (0, 1):
        await _act(client, auth_headers, workspace, final, "record", 409, revision=revision)
    assert (await client.get(workspace, headers=auth_headers)).json() == response.json()
    assert not (await _read(client, auth_headers, workspace, final))["details"]["recorded"]


async def test_a_trial_crossing_its_wall_clock_deadline_is_not_accepted(
    client, auth_headers, workspace, monkeypatch,
):
    from types import SimpleNamespace

    from routers import research_runs

    item = await _draft(client, auth_headers, workspace)
    running = await _act(client, auth_headers, workspace, item, "start")
    deadline = datetime.fromisoformat(running["details"]["deadline_at"]).timestamp()
    original = research_runs.step
    clock = SimpleNamespace(now=deadline - 1)
    clock.time = lambda: clock.now

    def finish_late(details, observations):
        result = original(details, observations)
        clock.now = deadline + 1
        return result

    monkeypatch.setattr(research_runs, "time", clock)
    monkeypatch.setattr(research_runs, "step", finish_late)
    assert advance_once(_get_conversation_db())
    expired = await _read(client, auth_headers, workspace, item)
    assert expired["status"] == "expired"
    assert not expired["details"]["trials"] and expired["details"]["best_threshold"] is None
    assert expired["details"]["confirmation"] is None
    _assert_erased(_get_conversation_db(), expired)


@pytest.mark.parametrize("route", [AGENT, "/agent/replay"])
async def test_never_echo_private_files_on_request_validation(client, auth_headers, workspace, route):
    for bad in ({"reference": "private-answers", "predictions": "private-predictions"},
                {**_input(), "predictions": "private-answers" * 80000}):
        result = await client.post(workspace + route, headers=auth_headers, json=bad)
        assert result.status_code == 422
        assert result.headers["cache-control"] == "private, no-store"
        assert "private-" not in result.text


@pytest.mark.parametrize("broken", ["{", "{}", '{"evaluator":"old"}'])
async def test_corrupt_run_cannot_starve_the_queue(client, auth_headers, workspace, broken):
    db = _get_conversation_db()
    first = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, first, "start")
    with db._connect() as conn:
        conn.execute("UPDATE research_runs SET details=? WHERE id=?", (broken, first["id"]))
    other = await client.post(PROJECTS, headers=auth_headers, json={"name": "Other"})
    second = f"{PROJECTS}/{other.json()['id']}/workspace"
    good = await _draft(client, auth_headers, second)
    await _act(client, auth_headers, second, good, "start")
    _drain(db)
    assert db._read("SELECT status FROM research_runs WHERE id=?", (first["id"],))[0]["status"] == "failed"
    _assert_erased(db, first)
    assert (await _read(client, auth_headers, second, good))["status"] == "completed"
    assert (await client.get(workspace + AGENT, headers=auth_headers)).status_code == 200


async def test_live_run_stays_visible_before_archived_runs(client, auth_headers, workspace):
    db = _get_conversation_db()
    item = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, item, "start")
    with db._connect() as conn:
        conn.executemany(
            """INSERT INTO research_runs(id,project_id,project_revision,revision,status,created_at,updated_at,expires,details)
               SELECT ?,project_id,project_revision,revision,'stopped','2099-01-01',updated_at,expires,details
               FROM research_runs WHERE id=?""", [(str(n), item["id"]) for n in range(105)],
        )
    visible = await _read(client, auth_headers, workspace, item)
    assert visible["status"] == "queued"
    paused = await _act(client, auth_headers, workspace, visible, "pause")
    await _act(client, auth_headers, workspace, paused, "start", 409)


@pytest.mark.parametrize("no_route", [False, True])
async def test_confirmation_tie_is_not_reported_as_improvement(client, auth_headers, workspace, no_route):
    body = _input(minimum_gain="0")
    predictions = json.loads(body["predictions"])
    for row in predictions:
        if row["split"] == "confirm":
            if no_route:
                row["route_score"] = "0.1"
            else:
                row["candidate"] = row["baseline"]
    body["predictions"] = json.dumps(predictions)
    response = await client.post(workspace + AGENT, headers=auth_headers, json=body)
    assert response.status_code == 200
    item = response.json()
    await _act(client, auth_headers, workspace, item, "start")
    _drain(_get_conversation_db())
    d = (await _read(client, auth_headers, workspace, item))["details"]
    assert d["best_threshold"] == "0.4"
    assert d["confirmation"]["delta"] == "0%p"
    assert d["confirmation"]["verdict"] == "missed"
    assert "충족했습니다" not in d["reason"]


async def test_legacy_decomposed_holdout_is_not_recyclable(client, auth_headers, workspace):
    import hashlib
    import unicodedata

    db = _get_conversation_db()
    project = workspace.split("/")[-2]
    old = unicodedata.normalize("NFD", "질문-private-confirm-0")
    digest = hashlib.sha256(old.encode()).hexdigest()
    old_key = hashlib.sha256((project + ":" + digest).encode()).hexdigest()
    with db._connect() as conn:
        conn.execute("INSERT INTO research_sample_usage VALUES (?,?,'confirm')", (project, old_key))
    draft = await _draft(client, auth_headers, workspace, prefix="질문-")
    await _act(client, auth_headers, workspace, draft, "start", 409)


async def test_confirmation_requires_a_previously_selected_finalist(client, auth_headers, workspace):
    db = _get_conversation_db()
    draft = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, draft, "start")
    with db._connect() as conn:
        details = json.loads(conn.execute("SELECT details FROM research_runs WHERE id=?", (draft["id"],)).fetchone()[0])
        details.update(phase="confirm", best_threshold="0.4")
        conn.execute("UPDATE research_runs SET details=? WHERE id=?", (json.dumps(details), draft["id"]))
    assert advance_once(db)
    row, = db._read("SELECT status, confirmation FROM research_runs WHERE id=?", (draft["id"],))
    assert row["status"] == "failed" and row["confirmation"] is None
    assert not db._read("SELECT * FROM research_sample_usage WHERE role='confirm'")


async def test_truncated_sample_ledger_cannot_bypass_partition_check(client, auth_headers, workspace):
    db = _get_conversation_db()
    draft = await _draft(client, auth_headers, workspace)
    with db._connect() as conn:
        conn.execute("UPDATE research_runs SET sample_keys=? WHERE id=?",
                     (json.dumps({"explore": [], "confirm": []}), draft["id"]))
    await _act(client, auth_headers, workspace, draft, "start", 409)
    assert not advance_once(db)


async def test_usage_is_rechecked_after_approval_before_scoring_the_locked_candidate(client, auth_headers, workspace):
    draft = await _draft(client, auth_headers, workspace, max_candidates=1)
    await _act(client, auth_headers, workspace, draft, "start")
    db = _get_conversation_db()
    assert advance_once(db)
    with db._connect() as conn:
        row = conn.execute("SELECT project_id, sample_keys FROM research_runs WHERE id=?", (draft["id"],)).fetchone()
        key = json.loads(row["sample_keys"])["confirm"][0]
        # Model a concurrent import or legacy writer consuming one of the proposed holdout IDs.
        conn.execute("INSERT INTO research_sample_usage VALUES (?,?,'explore')", (row["project_id"], key))
    assert advance_once(db)
    item = await _read(client, auth_headers, workspace, draft)
    assert item["status"] == "failed" and item["details"]["confirmation"] is None
    assert not db._read("SELECT * FROM research_sample_usage WHERE role='confirm'", ())
    _assert_erased(db, item)


@pytest.mark.parametrize("old_status", ["draft", "queued", "running", "paused"])
async def test_legacy_incomplete_runs_expire_visibly_and_release_capacity(client, auth_headers, workspace, old_status):
    db = _get_conversation_db()
    item = await _draft(client, auth_headers, workspace)
    assert item["details"]["evaluator"] == "offline-routing-v2"
    with db._connect() as conn:
        old = {**item["details"], "evaluator": "offline-routing-v1"}
        conn.execute("UPDATE research_runs SET status=?,details=? WHERE id=?",
                     (old_status, json.dumps(old), item["id"]))
    if old_status in ("paused", "running"):
        assert advance_once(db)
    retired = await _read(client, auth_headers, workspace, item)
    assert retired["status"] == "expired" and "새 실험" in retired["details"]["reason"]
    assert retired["details"]["evaluator"] == "offline-routing-v1"
    _assert_erased(db, item)
    fresh = await _draft(client, auth_headers, workspace)
    assert fresh["id"] != item["id"]
    await _act(client, auth_headers, workspace, fresh, "start")


async def test_completed_legacy_remains_readable_and_legacy_run_can_be_stopped(client, auth_headers, workspace):
    db = _get_conversation_db()
    item = await _draft(client, auth_headers, workspace)
    await _act(client, auth_headers, workspace, item, "start")
    _drain(db)
    completed = await _read(client, auth_headers, workspace, item)
    other = await _draft(client, auth_headers, workspace, prefix="other-")
    with db._connect() as conn:
        for run in (completed, other):
            details = {**run["details"], "evaluator": "offline-routing-v1"}
            conn.execute("UPDATE research_runs SET details=? WHERE id=?", (json.dumps(details), run["id"]))
    stopped = await _act(client, auth_headers, workspace, other, "stop")
    assert stopped["status"] == "stopped"
    legacy = await _read(client, auth_headers, workspace, item)
    assert legacy["status"] == "completed"
    assert legacy["details"] == {**completed["details"], "evaluator": "offline-routing-v1"}
    assert not advance_once(db)


async def test_decomposed_korean_id_cannot_move_from_routing_to_live_validation(client, auth_headers, workspace):
    import unicodedata

    from tests.test_research_benchmarks import PATH, _input as benchmark_input

    initial = await _draft(client, auth_headers, workspace, prefix="질문-")
    await _act(client, auth_headers, workspace, initial, "start")
    db = _get_conversation_db()
    _drain(db)
    original = "질문-private-confirm-1"
    benchmark = benchmark_input()
    questions = json.loads(benchmark["queries"])
    questions[0]["query_id"] = unicodedata.normalize("NFD", original)
    benchmark["queries"] = json.dumps(questions)
    quote = await client.post(workspace + PATH + "/quote", headers=auth_headers, json=benchmark)
    assert quote.status_code == 200
    start = await client.post(workspace + PATH + "/start", headers=auth_headers,
                              json={**benchmark, "quote_id": quote.json()["quote_id"], "confirm": True})
    assert start.status_code == 409
    assert "private-" not in start.text
    assert not db._read("SELECT * FROM retrieval_benchmarks")
