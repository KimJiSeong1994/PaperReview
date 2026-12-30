"""Criteria reorder candidates; a non-English query keeps its lexical signal."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from routers import search as rs
from src.collector.paper.deduplicator import PaperDeduplicator
from src.graph_rag.hybrid_ranker import HybridRanker

PAPERS = [
    {
        "title": "Attention Is All You Need",
        "abstract": "We propose the Transformer, based solely on attention mechanisms.",
        "year": 2017,
        "citations": 150000,
        "doi": "10.1/attention",
    },
    {
        "title": "Informer: Efficient Transformer for Long Sequence Time-Series Forecasting",
        "abstract": "Long sequence time-series forecasting demands high prediction capacity.",
        "year": 2021,
        "citations": 4000,
        "doi": "10.1/informer",
    },
    {
        "title": "Deep Residual Learning for Image Recognition",
        "abstract": "We present a residual learning framework to ease the training of networks.",
        "year": 2016,
        "citations": 200000,
        "doi": "10.1/resnet",
    },
]
KOREAN_QUERY = "시계열 예측 장기 예측 모델"
ANALYSIS = {
    "confidence": 0.9,
    "keywords": ["시계열 예측"],
    "source_queries": {"default": "time-series forecasting long sequence"},
}


def _excluded(ranked):
    return ranked[0]["_score_breakdown"]["excluded_signals"]


def test_korean_query_loses_bm25_until_english_terms_are_supplied():
    ranker = HybridRanker()
    raw = ranker.rank_papers(query=KOREAN_QUERY, papers=PAPERS, fast_mode=True)
    assert _excluded(raw)["bm25"] == "constant"

    _, lexical = rs._ranking_queries(KOREAN_QUERY, [], ANALYSIS)
    fixed = ranker.rank_papers(
        query=KOREAN_QUERY, lexical_query=lexical, papers=PAPERS, fast_mode=True
    )
    assert "bm25" not in _excluded(fixed)
    assert max(fixed, key=lambda p: p["_score_breakdown"]["bm25"])["doi"] == "10.1/informer"


def test_english_query_is_not_expanded():
    assert rs._ranking_queries("state space model", [], ANALYSIS) == (
        "state space model",
        "state space model",
    )


@pytest.mark.parametrize(
    "change", [{"analysis_status": "low_confidence_original_query"}, {"confidence": 0.75}]
)
def test_untrusted_analysis_adds_nothing(change):
    assert rs._ranking_queries(KOREAN_QUERY, [], {**ANALYSIS, **change})[1] == KOREAN_QUERY


def test_criteria_join_both_ranking_queries():
    assert rs._ranking_queries("forecasting", ["long sequence", "efficient attention"], None) == (
        "forecasting (long sequence; efficient attention)",
        "forecasting long sequence efficient attention",
    )


@pytest.mark.parametrize("criteria", [[""], ["x" * 121], ["a"] * 9])
def test_invalid_criteria_are_rejected(criteria):
    with pytest.raises(ValidationError):
        rs.SearchRequest(query="research", criteria=criteria)


def test_criteria_are_normalised_and_deduplicated():
    request = rs.SearchRequest(query="x", criteria=[" long   sequence ", "long sequence"])
    assert request.criteria == ["long sequence"]


def test_cache_key_distinguishes_criteria():
    plain = rs._compute_cache_key("forecasting", ["arxiv"], {})
    assert plain == rs._compute_cache_key("forecasting", ["arxiv"], {"criteria": []})
    assert plain != rs._compute_cache_key("forecasting", ["arxiv"], {"criteria": ["long sequence"]})


@pytest.fixture
def handler(monkeypatch):
    seen = {}

    async def fake_search(query, filters):
        seen["query"] = query
        return {"openalex": [dict(paper) for paper in PAPERS]}

    monkeypatch.setattr(rs, "_router_shutdown", __import__("threading").Event())
    monkeypatch.setattr(rs, "_router_operation_owner", rs.SearchAgent.__new__(rs.SearchAgent))
    monkeypatch.setattr(
        rs,
        "search_agent",
        SimpleNamespace(deduplicator=PaperDeduplicator(), async_search_with_filters=fake_search),
    )
    monkeypatch.setattr(rs, "query_analyzer", None)
    monkeypatch.setattr(rs, "_get_cached_result", lambda *a, **k: None)
    monkeypatch.setattr(rs, "_set_cache", MagicMock())
    monkeypatch.setattr(rs, "_persist_last_search", MagicMock())
    monkeypatch.setattr(rs, "_hybrid_ranker", HybridRanker())
    monkeypatch.setattr(rs, "_RANKER_DEGRADATION_REASONS", [])
    return seen


async def _search(**fields):
    request = rs.SearchRequest(
        query="attention", sources=["openalex"], fast_mode=True, save_papers=False, **fields
    )
    response = await rs.search_papers(request, None)
    return response, [paper["doi"] for paper in response.results["openalex"]]


@pytest.mark.asyncio
async def test_criteria_reorder_results_but_not_the_provider_query(handler):
    _, plain = await _search()
    assert handler.pop("query") == "attention"
    assert plain[0] == "10.1/attention"

    response, ranked = await _search(criteria=["long sequence forecasting"])
    assert handler["query"] == "attention"
    assert ranked[0] == "10.1/informer"
    assert sorted(ranked) == sorted(plain)
    assert response.metadata["interpretation"] == {
        "criteria": ["long sequence forecasting"],
        "ranking_query": "attention (long sequence forecasting)",
        "lexical_query": "attention long sequence forecasting",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("author", "expected"),
    [("Hinton, G.|x:y", "raw_author_name.search:Hinton G. x y"), (None, None)],
)
async def test_author_filter_reaches_openalex_query(monkeypatch, author, expected):
    from src.collector.paper.openalex_searcher import OpenAlexSearcher

    agent = rs.SearchAgent.__new__(rs.SearchAgent)
    searcher = agent.openalex_searcher = OpenAlexSearcher()
    monkeypatch.setattr(searcher, "_rate_limit", lambda: None)
    searcher.session = MagicMock()
    searcher.session.get.return_value.json.return_value = {"results": [{"id": "w1"}]}
    paper = {"title": "Dynamic Routing Between Capsules", "authors": ["Geoffrey E. Hinton G. x y"]}
    monkeypatch.setattr(searcher, "_parse_paper", lambda work: dict(paper))

    filters = {"sources": ["openalex"], **({"author": author} if author else {})}
    result = await agent.async_search_with_filters("capsule networks", filters)

    params = searcher.session.get.call_args.kwargs["params"]
    assert params.get("filter") == expected
    assert params["search"] == "capsule networks"
    assert len(result["openalex"]) == 1


@pytest.mark.asyncio
async def test_quoted_title_puts_the_exact_paper_first(handler):
    request = rs.SearchRequest(
        query='"Deep Residual Learning for Image Recognition"',
        sources=["openalex"],
        fast_mode=True,
        save_papers=False,
    )
    exact = next(p for p in PAPERS if p["doi"] == "10.1/resnet")
    lookalike = {**exact, "title": f"Rethinking {exact['title']}", "doi": "10.1/x", "year": 2026}

    async def search(query, filters):
        return {"openalex": [dict(paper) for paper in (lookalike, *PAPERS)]}

    rs.search_agent.async_search_with_filters = search
    response = await rs.search_papers(request, None)

    assert response.metadata["routing"]["kind"] == "title"
    assert response.results["openalex"][0]["doi"] == "10.1/resnet"


@pytest.mark.asyncio
async def test_quoted_title_prefers_the_most_cited_paper_among_namesakes(handler):
    """Two papers can share a title; the newer one must not outrank the one people mean."""
    original = next(p for p in PAPERS if p["doi"] == "10.1/resnet")
    namesake = {**original, "doi": "10.1/namesake", "year": 2026, "citations": 34}
    unknown = {**original, "doi": "10.1/unknown", "year": 2026, "citations": None}

    async def search(query, filters):
        return {"openalex": [dict(paper) for paper in (unknown, namesake, *PAPERS)]}

    rs.search_agent.async_search_with_filters = search
    request = rs.SearchRequest(
        query=f'"{original["title"]}"', sources=["openalex"], fast_mode=True, save_papers=False
    )
    response = await rs.search_papers(request, None)

    assert [paper["doi"] for paper in response.results["openalex"][:3]] == [
        "10.1/resnet",
        "10.1/namesake",
        "10.1/unknown",
    ]


@pytest.mark.asyncio
async def test_interpretation_is_absent_when_criteria_did_not_shape_the_order(handler, monkeypatch):
    by_date, _ = await _search(criteria=["long sequence"], sort_by="submittedDate")
    assert by_date.metadata["interpretation"] is None

    monkeypatch.setattr(rs._hybrid_ranker, "rank_papers", MagicMock(side_effect=RuntimeError))
    failed, _ = await _search(criteria=["long sequence"])
    assert failed.stage_modes["ranking_mode"] == "fallback_RuntimeError"
    assert failed.metadata["interpretation"] is None
