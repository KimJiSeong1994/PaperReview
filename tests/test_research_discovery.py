"""Synthetic, label-blind checks for the optional paired discovery protocol."""
from __future__ import annotations

import json
import unicodedata
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

from app.assistant import research_retrieval as retrieval
from app.assistant.research_discovery import prepare_discovery, ranks
from routers.deps.storage import _get_conversation_db
from tests import test_research_benchmarks as bench

workspace = bench.workspace

_TEXTS = ("apple", "banana", "cherry", "date", "elderberry", "fig")
_CORPUS = "doc_id,text\n" + "".join(f"private-doc-{i},{word}\n" for i, word in enumerate(_TEXTS))


def _questions():
    return [
        {"query_id": f"private-id-{i}", "query": q, "expected_id": f"private-doc-{target}",
         "route_score": score, "relevant_ids": extra}
        for i, (q, target, score, extra) in enumerate([
            ("비공개 사과", 5, 1, ["private-doc-0", "private-doc-1"]),
            ("비공개 과일", 0, 0.6, []),
            ("banana", 1, 0, []),
            ("fig", 5, 1, []),
        ])
    ]


def _input(**options):
    return {**bench._input("hybrid", **{"top_k": 6, **options}), "corpus": _CORPUS, "queries": json.dumps(_questions())}


@pytest.fixture
def local(monkeypatch):
    monkeypatch.setattr(retrieval, "_snapshot", lambda name=None: Path("f" * 40))
    model = Mock()
    model.score_all.return_value = [.95, .8, .65, .5, .35, .2]
    monkeypatch.setattr(retrieval, "_LocalReranker", lambda *_: model)
    return model


def test_labels_are_optional_and_preserve_old_inputs_and_unicode():
    rows = _questions()
    csv = "query_id,query,expected_id,route_score,relevant_ids\n" + "".join(
        f"{r['query_id']},{r['query']},{r['expected_id']},{r['route_score']},{'|'.join(r['relevant_ids'])}\n"
        for r in rows
    )
    full = prepare_discovery(_CORPUS, csv)
    assert full == prepare_discovery(_CORPUS, json.dumps(rows))
    assert full[2] == [{"private-doc-0", "private-doc-1"}, set(), set(), set()]
    for row in rows:
        del row["relevant_ids"]
    legacy = json.dumps(rows)
    assert prepare_discovery(_CORPUS, legacy) == (*retrieval.prepare_inputs(_CORPUS, legacy), [set()] * 4)
    assert full[:2] == retrieval.prepare_inputs(_CORPUS, legacy)
    corpus = _CORPUS.replace("private-doc-2", "문헌")
    rows = _questions()
    rows[0]["relevant_ids"] = [unicodedata.normalize("NFD", "문헌")]
    assert prepare_discovery(corpus, json.dumps(rows))[2][0] == {"문헌"}
    rows[0]["relevant_ids"].append("문헌")
    with pytest.raises(ValueError):
        prepare_discovery(corpus, json.dumps(rows))


@pytest.mark.parametrize("extra", [
    ["private-doc-0\n"], ["\tprivate-doc-0"], ["private-doc-0\u2028"], "\t",
    ["private-doc-5"], ["unknown"], ["private-doc-0", " private-doc-0 "],
    [f"private-doc-{i}" for i in range(5)], [0], [None], True, None, ["x" * 129], [" "], "private-doc-0|",
])
def test_invalid_or_trivial_judgments_are_rejected(extra):
    rows = _questions()
    rows[0]["relevant_ids"] = extra
    with pytest.raises(ValueError):
        prepare_discovery(_CORPUS, json.dumps(rows))


@pytest.mark.parametrize(("field", "value"), [
    ("query_id", 11), ("query", 123), ("expected_id", 0), ("route_score", 1.001),
    ("route_score", False), ("route_score", "0.1234567890123"), ("other", "unexpected"),
])
def test_json_conversion_cannot_relax_existing_schema(field, value):
    rows = _questions()
    for r in rows:
        r[field] = value
    with pytest.raises(ValueError):
        prepare_discovery(_CORPUS, json.dumps(rows))


def test_all_rows_share_columns_and_judgments_are_bounded():
    rows = _questions()
    del rows[-1]["relevant_ids"]
    with pytest.raises(ValueError):
        prepare_discovery(_CORPUS, json.dumps(rows))
    corpus = _CORPUS + "".join(f"d{i},word{i}\n" for i in range(10))
    rows = _questions()
    rows[0]["relevant_ids"] = [f"d{i}" for i in range(9)]
    assert len(prepare_discovery(corpus, json.dumps(rows))[2][0]) == 9
    rows[0]["relevant_ids"].append("d9")
    with pytest.raises(ValueError):
        prepare_discovery(corpus, json.dumps(rows))


@pytest.mark.parametrize("change", [{"candidate_ranking_ids": ("b", "b")}, {"rerank_only_top5_ids": tuple("abcdef")}])
def test_discard_ambiguous_or_oversized_rankings(change):
    engine = SimpleNamespace(lexical_ids=(), rerank_only_ranking_ids=(), **{
        "rerank_only_top5_ids": (), "candidate_ranking_ids": (), **change,
    })
    with pytest.raises(ValueError):
        ranks(engine, "b", set(), 6)


@pytest.mark.asyncio
async def test_quote_binds_labels_candidate_depth_and_snapshot_before_spending(client, auth_headers, workspace, local, monkeypatch):
    body = _input()
    for depth in (4, 7, 11):
        await bench._post(client, auth_headers, workspace, "/quote", _input(top_k=depth), 422)
    for mode in ("tfidf", "e5"):
        old = {**body, "program": {**body["program"], "mode": mode}}
        await bench._post(client, auth_headers, workspace, "/quote", old, 422)
    legacy = await bench._post(client, auth_headers, workspace, "/quote", bench._input("e5"))
    assert legacy["protocol"] == "paired-top1-v2" and "judged_multiple" not in legacy
    quote = await bench._post(client, auth_headers, workspace, "/quote", body)
    assert quote["protocol"] == "paired-top1-v3" and quote["judged_multiple"] == 1
    assert quote["routed"] == 3 and quote["budget"]["max_calls"] == 0
    approval = {**body, "quote_id": quote["quote_id"], "confirm": True}
    changed = _questions()
    changed[0]["relevant_ids"] = ["private-doc-2"]
    for change in [{"queries": json.dumps(changed)}, {"program": _input(top_k=5)["program"]},
                   {"program": _input(case_review=True)["program"]}]:
        await bench._post(client, auth_headers, workspace, "/start", {**approval, **change}, 409)
    monkeypatch.setattr(retrieval, "_snapshot", lambda name=None: Path("a" * 40))
    await bench._post(client, auth_headers, workspace, "/start", approval, 409)
    monkeypatch.setattr(retrieval, "_snapshot", lambda name=None: None)
    await bench._post(client, auth_headers, workspace, "/quote", body, 422)
    resp = await client.get(workspace + bench.PATH, headers=auth_headers)
    assert resp.json()["providers"]["hybrid"] is False
    assert not resp.json()["benchmarks"]
    assert not _get_conversation_db()._read("SELECT * FROM research_sample_usage")
    local.index.assert_not_called()
    local.score_all.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("consent", [True, False])
async def test_primary_hits_are_not_replaced_by_alternatives_and_case_privacy_is_opt_in(
    client, auth_headers, workspace, local, consent,
):
    body = _input(case_review=consent)
    quote = await bench._post(client, auth_headers, workspace, "/quote", body)
    approval = {**body, "quote_id": quote["quote_id"], "confirm": True}
    item = await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    same = await bench._post(client, auth_headers, workspace, "/start", approval)
    assert same["id"] == item["id"] and same["status"] == "completed"
    local.index.assert_called_once_with(_TEXTS)
    assert local.score_all.call_args_list == [call("비공개 사과", 6), call("비공개 과일", 6), call("fig", 6)]
    local.close.assert_called_once()
    current, = await bench._list(client, auth_headers, workspace)
    result = current["details"]["result"]
    assert current["details"]["usage"]["calls"] == 0
    assert (result["baseline_correct"], result["candidate_correct"]) == (2, 2)
    assert result["audit"]["retrieved"] == 4 and result["audit"]["reranked"] == 3
    d = result["discovery"]
    assert (d["k"], d["judged_multiple"]) == (6, 1)
    assert (d["paired"]["wins"], d["paired"]["losses"], d["paired"]["delta_pp"], d["paired"]["p_value"]) == (1, 1, 0, 1)
    assert d["paths"]["hybrid"] == {
        "depth": 6, "top1": 2, "top5": 2, "topk": 4, "any1": 3, "any5": 3, "anyk": 4,
        "mrr": pytest.approx((1 + 1 + 1 / 6 + 1 / 6) / 4),
    }
    for path in ("lexical", "incumbent5", "incumbent"):
        assert d["paths"][path]["top1"] == d["paths"][path]["topk"] == 2
        assert d["paths"][path]["depth"] == (5 if path == "incumbent5" else 6)
    assert "ranking" not in json.dumps(current)
    link = f"{workspace}{bench.PATH}/{item['id']}/cases"
    response = await client.get(link, headers=auth_headers)
    assert (await client.get(link, headers=bench._auth("discovery-guest"))).status_code == 404
    db = _get_conversation_db()
    for table in ("retrieval_case_reviews", "retrieval_benchmarks", "research_sample_usage"):
        stored = json.dumps([dict(row) for row in db._read(f"SELECT * FROM {table}")], ensure_ascii=False)
        assert not any(s in stored for s in ("private-", "비공개", "banana", "elderberry"))
    if not consent:
        assert response.status_code == 404
        assert not db._read("SELECT * FROM retrieval_case_reviews")
        return
    assert response.status_code == 200 and response.headers["cache-control"] == "private, no-store"
    assert "private-" not in response.text and "비공개" not in response.text
    rows = response.json()["cases"]
    assert rows[0]["ranking"]["hybrid"] == {"rank": 6, "relevant_rank": 1}
    assert rows[0]["ranking"]["incumbent5"] == {"rank": None, "relevant_rank": None}
    assert rows[2]["eligible"] is False and rows[2]["ranking"]["hybrid"]["rank"] == 1
    assert all(set(rank) == {"rank", "relevant_rank"} for r in rows for rank in r["ranking"].values())


@pytest.mark.asyncio
async def test_inconsistent_observed_winner_aborts_without_publishing_cases(client, auth_headers, workspace, local, monkeypatch):
    original = retrieval.RetrievalEngine.candidate

    def inconsistent(self, query, score):
        original(self, query, score)
        return self.candidate_ranking_ids[-1]

    monkeypatch.setattr(retrieval.RetrievalEngine, "candidate", inconsistent)
    approval = await bench._approve(client, auth_headers, workspace, _input(case_review=True))
    await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    bad, = await bench._list(client, auth_headers, workspace)
    assert bad["status"] == "failed" and bad["details"]["result"] is None
    assert not _get_conversation_db()._read("SELECT * FROM retrieval_case_reviews")
    local.close.assert_called_once()


@pytest.mark.asyncio
async def test_changing_only_judgments_cannot_reuse_test_questions(client, auth_headers, workspace, local):
    approval = await bench._approve(client, auth_headers, workspace, _input(top_k=5))
    await bench._post(client, auth_headers, workspace, "/start", approval)
    await bench._finish()
    result, = await bench._list(client, auth_headers, workspace)
    assert result["details"]["result"]["discovery"]["paths"]["hybrid"]["topk"] == 2
    new = _questions()
    new[0]["relevant_ids"] = []
    changed = {**_input(top_k=5), "queries": json.dumps(new)}
    retry = await bench._approve(client, auth_headers, workspace, changed)
    assert retry["quote_id"] != approval["quote_id"]
    await bench._post(client, auth_headers, workspace, "/start", retry, 409)
    assert len(await bench._list(client, auth_headers, workspace)) == 1
    local.index.assert_called_once()


def test_threshold_keeps_only_the_returned_baseline_but_reports_all_raw_lexical_matches(local):
    engine = retrieval.RetrievalEngine([(str(i), value) for i, value in enumerate(_TEXTS)],
                                       mode="hybrid", top_k=6, threshold="0.6")
    try:
        assert engine.candidate("비공개 과일", "0.6") == "0"
        assert engine.candidate("apple banana", "0.599999999999") == "0"
        observed = ranks(engine, "1", {"0"}, 6)
        assert observed["lexical"] == {"rank": 2, "relevant_rank": 1}
        for path in ("incumbent5", "incumbent", "hybrid"):
            assert observed[path] == {"rank": None, "relevant_rank": 1}
        assert not engine.reranked
        assert engine.candidate("근거없음", "0") is None
        assert all(v == {"rank": None, "relevant_rank": None} for v in ranks(engine, "1", {"0"}, 6).values())
        local.score_all.assert_called_once_with("비공개 과일", 6)
    finally:
        engine.close()


def test_hybrid_followup_can_actually_change_full_corpus_first_place():
    from app.assistant.research_audit import summarize_cases

    cases = [{"outcome": "neither", "shortlist_hit": False, "eligible": True, "reranked": True,
              "lexical_hit": False, "baseline_abstained": False, "candidate_abstained": False,
              "ranking": {}}] * 2
    result = {"candidate_correct": 0, "verdict": "missed", "hypothesis": {}}
    summarize_cases(cases, [(1, "", "A", ""), (2, "", "B", "")], result)
    assert "후보 수만" not in result["hypothesis"]["change"]
    assert "가중치" in result["hypothesis"]["change"]


def test_constant_scores_need_independent_routing_before_changing_thresholds():
    from app.assistant.research_audit import summarize_cases
    from app.assistant.research_inference import analyze_pairs

    cases = [{"outcome": "win", "shortlist_hit": True, "eligible": True, "reranked": True,
              "lexical_hit": False, "baseline_abstained": True, "candidate_abstained": False,
              "ranking": {}}] * 2
    result = analyze_pairs([(False, True)] * 2, minimum_gain="1", baseline_ms=[1, 1], candidate_ms=[10, 10])
    summarize_cases(cases, [(1, "", "A", "1"), (2, "", "B", "1.0")], result, max_latency_increase="10")
    assert "정답과 독립" in result["hypothesis"]["change"]
    assert "임계값만 높여" not in result["hypothesis"]["change"]
