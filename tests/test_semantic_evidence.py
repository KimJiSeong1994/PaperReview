"""Offline project search retains permissions and exact excerpt identity."""
from unittest.mock import AsyncMock

import pytest

from app.assistant import semantic_evidence as se
from routers import project_workspace
from tests.test_project_workspace import _query, model, study  # noqa: F401


class Reverse:
    closed = False

    def __init__(self, docs, **options):
        assert options["mode"] == "hybrid" and options["top_k"] == len(docs)
        assert 2 <= len(docs) <= 96
        assert all(len(k) == 3 and k[0] == "s" and 0 < len(v) <= 2000 for k, v in docs)
        self.candidate_ranking_ids = [key for key, _ in reversed(docs)]

    def candidate(self, question, score):
        assert score == "1"
        return self.candidate_ranking_ids[0]

    def close(self):
        type(self).closed = True


@pytest.fixture(autouse=True)
def cpu(monkeypatch):
    monkeypatch.setattr(se, "e5_available", lambda: True)
    monkeypatch.setattr(se, "RetrievalEngine", Reverse)


def group(n=24):
    return {"id": "private", "passages": [{"text": f"cost {i}%", "key": i} for i in range(n)]}


def test_scoped_order_preserves_exact_number_and_truncates_per_source():
    sources = [group(), group(2)]
    ranked, meta = se._rerank(sources, "cost 5%")
    assert meta == {"mode": "hybrid", "reason": "ok", "candidate_count": 24}
    assert [p["key"] for p in ranked[0]["passages"]] == [5, 23, 22, 21, 20, 19]
    assert [p["key"] for p in ranked[1]["passages"]] == [1, 0]
    assert len(sources[0]["passages"]) == 24
    assert Reverse.closed


@pytest.mark.parametrize("reason", ["too_long", "insufficient", "unavailable", "error", "busy"])
def test_limits_and_worker_fallback_are_visible_and_keep_original_order(monkeypatch, reason):
    if reason == "unavailable":
        monkeypatch.setattr(se, "e5_available", lambda: False)
    if reason == "error":
        def fail(*_):
            raise RuntimeError("private worker message")
        monkeypatch.setattr(Reverse, "candidate", fail)
    if reason == "busy":
        monkeypatch.setattr(se, "_slot", se.threading.BoundedSemaphore(0))
    query = {"too_long": "a" * 301, "insufficient": "!!!"}.get(reason, "cost")
    answer, meta = se._rerank([group()], query)
    assert meta == {"mode": "terms", "reason": reason, "candidate_count": 24}
    assert answer == [group(6)]


@pytest.mark.asyncio
async def test_opt_in_preserves_sources_and_opt_out_wire_format(client, auth_headers, study, model):  # noqa: F811
    plain = (await _query(client, auth_headers, study)).json()
    assert "search_info" not in plain
    result = await _query(client, auth_headers, study, semantic=True)
    assert result.status_code == 200
    data = result.json()
    assert data["search_info"]["mode"] == "hybrid"
    assert data["answers"] == []
    assert result.headers["cache-control"] == "private, no-store"
    for original, ranked in zip(plain["sources"], data["sources"], strict=True):
        assert original["id"] == ranked["id"]
        assert sorted(original["passages"], key=lambda p: p["key"]) == sorted(ranked["passages"], key=lambda p: p["key"])
    model.assert_not_awaited()
    assert (await _query(client, auth_headers, study, semantic=1)).status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["key", "link"])
async def test_rechecks_before_optional_answer(client, auth_headers, study, model, monkeypatch, change):  # noqa: F811
    if change == "key":
        monkeypatch.setattr(project_workspace, "resolve_cards", AsyncMock(return_value=[None]))
    else:
        previous = project_workspace._state
        reads = []
        def refresh(*args):
            state = previous(*args)
            if reads:
                state["links"].clear()
            reads.append(True)
            return state
        monkeypatch.setattr(project_workspace, "_state", refresh)
    result = await _query(client, auth_headers, study, semantic=True, synthesize=True)
    assert result.status_code == 409
    assert "PRIVATE" not in result.text
    model.assert_not_awaited()


@pytest.mark.asyncio
async def test_detached_document_is_rechecked_even_if_still_owned(client, auth_headers, study, model, monkeypatch):  # noqa: F811
    from tests.test_project_workspace import _body

    url, sources = study
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=_body(sources))).status_code == 200
    original = project_workspace.semantic_evidence

    async def detach_during_search(*args):
        found = await original(*args)
        update = await client.put(url + "?revision=1", headers=auth_headers, json=_body([]))
        assert update.status_code == 200
        return found

    monkeypatch.setattr(project_workspace, "semantic_evidence", detach_during_search)
    result = await _query(client, auth_headers, study, semantic=True, synthesize=True)
    assert result.status_code == 409
    model.assert_not_awaited()


@pytest.mark.asyncio
async def test_revocation_during_synthesis_blocks_late_response(client, auth_headers, study, monkeypatch):  # noqa: F811
    from tests.test_project_workspace import _body

    url, sources = study
    assert (await client.put(url + "?revision=0", headers=auth_headers, json=_body(sources))).status_code == 200

    async def answer(*_):
        assert (await client.put(url + "?revision=1", headers=auth_headers, json=_body([]))).status_code == 200
        return [{"text": "PRIVATE_ANSWER", "citations": ["1.1"]}]

    monkeypatch.setattr(project_workspace, "_summarize", answer)
    result = await _query(client, auth_headers, study, semantic=True, synthesize=True)
    assert result.status_code == 409
    assert "PRIVATE" not in result.text
