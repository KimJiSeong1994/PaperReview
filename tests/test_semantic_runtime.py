"""A private CPU index must be bounded and never leak between project owners."""
import threading
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.assistant import semantic_runtime as runtime
from routers import project_workspace
from tests.test_project_workspace import _query, model, study  # noqa: F401


@pytest.fixture
def cache(monkeypatch):
    created = []

    class Worker:
        def __init__(self, version, deadline):
            self.deadline = deadline
            self.indices = 0
            self.dead = threading.Event()
            self.fail = False
            created.append(self)

        def index(self, texts):
            self.indices += 1

        def score_all(self, question, count):
            if self.fail:
                raise RuntimeError
            return [i / count for i in range(count)]

        def close(self):
            self.dead.set()

    monkeypatch.setattr(runtime, "_LocalReranker", Worker)
    pool = runtime.SemanticRuntime(idle_seconds=30)
    yield pool, created
    pool.close()


def run(pool, scope=b"scope", texts=("first", "second"), version="test"):
    return pool.score(scope, time.time() + 30, version, texts, "my question")


def test_reuses_frozen_index_and_maps_orders_without_retaining_passages(cache):
    pool, workers = cache
    assert pool.prepare("test")
    assert len(workers) == 1 and workers[0].indices == 0
    assert run(pool) == [0, 0.5]
    assert run(pool, texts=("second", "first")) == [0.5, 0]
    assert len(workers) == 1 and workers[0].indices == 1
    assert "first" not in str(vars(pool)) and "my question" not in str(vars(pool))
    run(pool, texts=("edited", "first"))
    assert len(workers) == 1 and workers[0].indices == 2


def test_destroys_process_for_owner_project_or_snapshot_changes(cache):
    pool, workers = cache
    scopes = [runtime.identity(SimpleNamespace(username=name, account_incarnation=inc), pid)
              for name, inc, pid in [("Kim", "01", "p"), ("Kim", "02", "p"), ("Kim", "02", "q"), ("Lee", "02", "q")]]
    assert len(set(scopes)) == 4
    for scope in scopes:
        run(pool, scope)
    run(pool, scopes[-1], version="new")
    assert len(workers) == 5 and all(w.dead.is_set() for w in workers[:-1])
    pool.discard(scopes[0])
    assert not workers[-1].dead.is_set()
    pool.discard(scopes[-1])
    assert workers[-1].dead.is_set()


def test_failure_timeout_and_expiry_cannot_reuse_a_stale_matrix(cache):
    pool, workers = cache
    run(pool)
    workers[0].fail = True
    with pytest.raises(RuntimeError):
        run(pool)
    assert workers[0].dead.is_set()
    with pytest.raises(TimeoutError):
        pool.score(b"scope", time.time()-1, "test", ("a", "b"), "q")
    assert len(workers) == 1
    tiny = runtime.SemanticRuntime(idle_seconds=.05)
    run(tiny)
    assert workers[-1].dead.wait(2)
    run(tiny)
    tiny.close()
    assert len(workers) == 3 and all(w.dead.is_set() for w in workers)


def test_zero_ttl_keeps_one_shot_and_skips_prewarm(cache):
    _, workers = cache
    local = runtime.SemanticRuntime(idle_seconds=0)
    assert not local.prepare("test")
    run(local)
    run(local)
    assert len(workers) == 2 and all(w.dead.is_set() for w in workers)


@pytest.mark.asyncio
async def test_prepare_requires_owner_and_no_private_text(client, auth_headers, study, monkeypatch):  # noqa: F811
    call = AsyncMock(return_value=True)
    monkeypatch.setattr(project_workspace, "prepare_semantic", call)
    path = study[0] + "/prepare-semantic"
    assert (await client.post(path)).status_code == 401
    assert (await client.post(path.replace(study[0].split("/")[-2], "unknown"), headers=auth_headers)).status_code == 404
    for outcome in (True, False):
        call.return_value = outcome
        response = await client.post(path, headers=auth_headers)
        assert response.status_code == 200 and response.json() == {"accepted": True}
        assert response.headers["cache-control"] == "private, no-store"
    assert call.await_count == 2


@pytest.mark.asyncio
async def test_terms_with_ai_also_rechecks_before_external_call(client, auth_headers, study, model, monkeypatch):  # noqa: F811
    monkeypatch.setattr(project_workspace, "resolve_cards", AsyncMock(return_value=[None]))
    response = await _query(client, auth_headers, study, synthesize=True)
    assert response.status_code == 409 and "PRIVATE" not in response.text
    model.assert_not_awaited()

def test_unrelated_pdf_detach_does_not_wait_for_cpu_work(cache):
    pool, _ = cache
    run(pool, b"first")
    finished = threading.Event()
    with pool._lock:
        def detach():
            pool.discard(b"unrelated")
            finished.set()
        task = threading.Thread(target=detach)
        task.start()
        assert finished.wait(1)
    task.join(1)
