"""A search that names a paper or an author finds it, even when the typed words would not."""

import json
import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import requests

from app.QueryAgent import expected_papers as reading
from app.QueryAgent import query_analyzer as qa
from routers import search as rs
from src.collector.paper.deduplicator import PaperDeduplicator
from src.collector.paper.openalex_searcher import OpenAlexSearcher
from src.collector.paper.rate_limiter import RateLimiter

RESNET = {
    "title": "Deep Residual Learning for Image Recognition",
    "abstract": "We present a residual learning framework.",
    "year": 2016,
    "citations": 200000,
    "doi": "10.1/resnet",
    "authors": ["Kaiming He"],
}
NAMESAKE = {**RESNET, "doi": "10.1/namesake", "year": 2026, "citations": 34}
SKIP = {**RESNET, "title": "Skip Connections Revisited", "doi": "10.1/skip", "year": 2025, "citations": 10}
ENSEMBLE = {**RESNET, "title": "Residual Networks Behave Like Ensembles", "doi": "10.1/ens", "year": 2026}
CAPSULES = {**RESNET, "title": "Dynamic Routing Between Capsules", "doi": "10.1/caps"}
USUAL = ["10.1/ens", "10.1/namesake", "10.1/skip"]  # what the search returns on its own


def _dois(papers):
    return [paper["doi"] for paper in papers]


# --- ordering ---------------------------------------------------------------


def test_named_title_leads_with_its_most_cited_match_only():
    ranked = [SKIP, NAMESAKE, ENSEMBLE, RESNET]
    rs._named_first(ranked, [RESNET["title"]], [])
    assert _dois(ranked) == ["10.1/resnet", "10.1/skip", "10.1/namesake", "10.1/ens"]


def test_named_author_papers_follow_named_titles_in_relevance_order():
    ranked = [SKIP, ENSEMBLE, NAMESAKE, CAPSULES, RESNET]
    rs._named_first(ranked, [RESNET["title"]], [CAPSULES, ENSEMBLE])
    assert _dois(ranked) == ["10.1/resnet", "10.1/ens", "10.1/caps", "10.1/skip", "10.1/namesake"]


# --- lookup -----------------------------------------------------------------


def _lookup(monkeypatch, expected, by_title, by_identifier=None, limit=10):
    searcher = MagicMock()
    searcher.search_by_title.side_effect = lambda title, *args, **kwargs: by_title(title)
    searcher.work_by_doi.return_value = by_identifier
    searcher.search.return_value = [CAPSULES]
    monkeypatch.setattr(rs, "search_agent", SimpleNamespace(openalex_searcher=searcher))
    return searcher, rs._named_papers(expected, limit, time.monotonic() + 30, threading.Event())


def test_proposed_title_is_kept_only_when_a_paper_carries_it(monkeypatch):
    searcher, found = _lookup(
        monkeypatch,
        {"titles": [RESNET["title"], "A Title Nobody Published", "?!?!?"], "author": "Hinton", "topic": None},
        by_title=lambda title: (
            [{**RESNET, "title": f"Rethinking {title}"}, NAMESAKE, RESNET]
            if title == RESNET["title"]
            else [SKIP]
        ),
    )

    assert _dois(found["titles"]) == ["10.1/resnet"]
    assert found["author"] == [] and found["failed"] is False
    searcher.search.assert_not_called()  # an author without a subject is not looked up
    searcher.work_by_doi.assert_not_called()  # no identifier was given
    assert searcher.search_by_title.call_count == 2  # punctuation alone is not a title


def test_identifier_lookup_spares_the_title_search(monkeypatch):
    expected = {"titles": [RESNET["title"]], "arxiv": {RESNET["title"]: "1512.03385"}}
    searcher, found = _lookup(monkeypatch, expected, by_title=lambda title: [], by_identifier=RESNET)

    assert _dois(found["titles"]) == ["10.1/resnet"]
    assert searcher.work_by_doi.call_args.args == ("10.48550/arXiv.1512.03385",)
    searcher.search_by_title.assert_not_called()


@pytest.mark.parametrize("wrong", [None, SKIP])  # unknown identifier, or another paper's
def test_wrong_identifier_falls_back_to_the_title(monkeypatch, wrong):
    expected = {"titles": [RESNET["title"]], "arxiv": {RESNET["title"]: "1512.99999"}}
    _, found = _lookup(monkeypatch, expected, by_title=lambda title: [RESNET], by_identifier=wrong)

    assert _dois(found["titles"]) == ["10.1/resnet"]


def test_named_titles_and_author_share_one_limit(monkeypatch):
    expected = {"titles": [RESNET["title"]], "author": "Hinton", "topic": "capsule networks"}
    searcher, _ = _lookup(monkeypatch, expected, by_title=lambda title: [RESNET], limit=2)
    assert searcher.search.call_args.args == ("capsule networks", 1)

    searcher, found = _lookup(monkeypatch, expected, by_title=lambda title: [RESNET], limit=1)
    searcher.search.assert_not_called()
    assert _dois(found["titles"]) == ["10.1/resnet"]


def test_refused_search_is_reported_not_mistaken_for_no_match(monkeypatch):
    searcher = MagicMock()

    def refused(title, limit, *, attempts, **budget):
        attempts.append({"query": title, "status": "error"})  # what a spent budget leaves
        return []

    searcher.search_by_title.side_effect = refused
    monkeypatch.setattr(rs, "search_agent", SimpleNamespace(openalex_searcher=searcher))
    found = rs._named_papers({"titles": [RESNET["title"]]}, 10, time.monotonic() + 30, threading.Event())

    assert found == {"titles": [], "author": [], "failed": True}


def _work_lookup(monkeypatch, reply=None, error=None):
    monkeypatch.setattr(OpenAlexSearcher, "_rate_limiter", RateLimiter(0))
    searcher = OpenAlexSearcher()
    searcher.session = MagicMock()
    searcher.session.get.side_effect = error
    searcher.session.get.return_value.json.return_value = reply
    return searcher


def test_work_by_doi_reads_one_work(monkeypatch):
    searcher = _work_lookup(monkeypatch, {"display_name": RESNET["title"]})

    assert searcher.work_by_doi("10.48550/arXiv.1512.03385")["title"] == RESNET["title"]
    assert searcher.session.get.call_args.args == (
        "https://api.openalex.org/works/https://doi.org/10.48550/arXiv.1512.03385",
    )


@pytest.mark.parametrize(
    ("reply", "error"),
    [
        (None, requests.ConnectionError),
        ({"error": "Rate limit exceeded"}, None),  # an error body is JSON too
        (["not", "a", "work"], None),
    ],
)
def test_work_by_doi_fails_soft(monkeypatch, reply, error):
    assert _work_lookup(monkeypatch, reply, error).work_by_doi("10.48550/arXiv.1512.03385") is None


def test_work_by_doi_does_not_call_out_past_the_deadline(monkeypatch):
    searcher = _work_lookup(monkeypatch, {"display_name": RESNET["title"]})

    assert searcher.work_by_doi("10.48550/arXiv.1512.03385", deadline=time.monotonic() - 1) is None
    searcher.session.get.assert_not_called()


def test_openalex_key_travels_in_a_header_not_the_url(monkeypatch):
    monkeypatch.delenv("OPENALEX_API_KEY", raising=False)
    assert "Authorization" not in OpenAlexSearcher().session.headers

    monkeypatch.setenv("OPENALEX_API_KEY", "secret-key")
    searcher = OpenAlexSearcher()
    monkeypatch.setattr(searcher, "_rate_limit", lambda: None)
    assert searcher.session.headers["Authorization"] == "Bearer secret-key"
    searcher.session.get = MagicMock()
    searcher.session.get.return_value.json.return_value = {"results": []}
    searcher.search("capsule networks", 5)
    assert "secret-key" not in str(searcher.session.get.call_args)


# --- the search handler -----------------------------------------------------


@pytest.fixture
def web(monkeypatch):
    """The standard path the web search box takes, with providers and models replaced."""
    state = SimpleNamespace(expected={}, source_queries=None, analysis_queries={})

    async def provider_search(query, filters):
        state.source_queries = filters.get("source_queries")
        return {"openalex": [dict(SKIP), dict(NAMESAKE), dict(ENSEMBLE)], "arxiv": []}

    async def no_rerank(query, papers, **kwargs):
        return papers, {"mode": "skipped_insufficient_evidence", "scored_count": 0}

    def read(analyzer, query):
        if isinstance(state.expected, Exception):
            raise state.expected
        return state.expected

    state.searcher = MagicMock()
    state.searcher.search_by_title.return_value = [dict(NAMESAKE), dict(RESNET)]
    state.searcher.search.return_value = [dict(CAPSULES)]
    analyzer = qa.QueryAnalyzer.__new__(qa.QueryAnalyzer)
    analyzer.analyze_and_prepare = lambda query, **kwargs: {
        "is_academic": True, "intent": "paper_search", "keywords": [], "improved_query": query,
        "search_filters": {}, "confidence": 0.9, "original_query": query,
        "source_queries": state.analysis_queries,
    }
    state.read = MagicMock(side_effect=read)
    ranker = MagicMock()
    # Reversed, so a fetched paper leads only if it is moved there after ranking.
    ranker.rank_papers.side_effect = lambda **kwargs: kwargs["papers"][::-1]

    monkeypatch.setattr(rs, "_router_shutdown", threading.Event())
    monkeypatch.setattr(rs, "_router_operation_owner", rs.SearchAgent.__new__(rs.SearchAgent))
    monkeypatch.setattr(
        rs,
        "search_agent",
        SimpleNamespace(
            deduplicator=PaperDeduplicator(),
            async_search_with_filters=provider_search,
            openalex_searcher=state.searcher,
        ),
    )
    monkeypatch.setattr(rs, "query_analyzer", analyzer)
    monkeypatch.setattr(rs, "expected_papers", state.read)
    monkeypatch.setattr(rs, "_hybrid_ranker", ranker)
    monkeypatch.setattr(rs, "_HYDE_EXECUTOR", MagicMock())
    monkeypatch.setattr(rs, "get_openai_client", lambda: None)
    monkeypatch.setattr(rs, "rerank_papers", no_rerank)
    monkeypatch.setattr(rs, "_get_cached_result", lambda *a, **k: None)
    state.set_cache = MagicMock()
    monkeypatch.setattr(rs, "_set_cache", state.set_cache)
    monkeypatch.setattr(rs, "_persist_last_search", MagicMock())
    monkeypatch.setattr(rs, "_RANKER_DEGRADATION_REASONS", [])
    return state


async def _search(query, **fields):
    request = rs.SearchRequest(
        query=query, **{"sources": ["openalex", "arxiv"], "max_results": 20, "save_papers": False, **fields}
    )
    response = await rs.search_papers(request, None)
    papers = [paper for group in response.results.values() for paper in group]
    return response, _dois(sorted(papers, key=lambda paper: paper["_rank"]))


@pytest.mark.asyncio
async def test_paper_named_by_the_request_is_fetched_and_leads(web):
    web.expected = {"titles": [RESNET["title"]], "author": None, "topic": "residual networks"}

    response, ranked = await _search("resnet paper")

    assert ranked == ["10.1/resnet", *USUAL]
    assert response.metadata["interpretation"]["expected"] == {**web.expected, "fetched": 1}
    assert web.source_queries == {}  # an English query is sent as before
    assert web.set_cache.call_args.kwargs["ttl_seconds"] == rs.CACHE_TTL_SECONDS


@pytest.mark.asyncio
async def test_non_english_query_reaches_openalex_in_english(web):
    web.expected = {"titles": [], "author": None, "topic": "residual networks"}
    typed = "잔차 연결 신경망"
    # What the production analyzer returns: OpenAlex falls back to the typed words.
    web.analysis_queries = {"default": typed, "arxiv": "ti:residual", "dblp": "residual nets"}

    await _search(typed)

    assert web.source_queries["openalex"] == "residual networks"
    assert web.source_queries["arxiv"] == "ti:residual"  # only OpenAlex changes
    assert web.source_queries["dblp"] == "residual nets"
    assert web.source_queries["default"] == typed
    web.searcher.search_by_title.assert_not_called()

    # An analysis that already wrote OpenAlex an English query keeps it.
    web.analysis_queries = {"default": typed, "openalex": "residual connections"}
    await _search(typed)
    assert web.source_queries == web.analysis_queries


@pytest.mark.asyncio
async def test_named_author_papers_are_fetched_and_lead(web):
    web.expected = {"titles": [], "author": "Hinton", "topic": "capsule networks"}

    _, ranked = await _search("Hinton capsule networks")

    assert ranked[0] == "10.1/caps"
    assert web.searcher.search.call_args.args == ("capsule networks", rs._NAMED_PAPERS)
    assert web.searcher.search.call_args.kwargs["author"] == "Hinton"

    # A short result list keeps at least half of its room for the topic's own hits.
    await _search("Hinton capsule networks", max_results=4)
    assert web.searcher.search.call_args.args == ("capsule networks", 2)

    web.searcher.search.reset_mock()
    await _search("Hinton capsule networks", author="He")  # the caller's own filter wins
    web.searcher.search.assert_not_called()


@pytest.mark.asyncio
async def test_fetched_paper_the_filters_drop_does_not_promote_its_namesake(web):
    web.expected = {"titles": [RESNET["title"]], "author": None, "topic": "residual networks"}

    _, ranked = await _search("resnet paper", year_start=2025)  # the 2016 paper is filtered out

    assert ranked == USUAL


@pytest.mark.asyncio
async def test_request_that_names_nothing_is_searched_as_before(web):
    web.expected = {"titles": [], "arxiv": {}, "author": None, "topic": "residual networks"}

    _, ranked = await _search("residual networks skip connections")

    assert ranked == USUAL
    assert web.source_queries == {}
    web.searcher.search_by_title.assert_not_called()
    web.searcher.search.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["search_expected", "search_named"])
@pytest.mark.parametrize(
    "error", [RuntimeError("crashed"), TimeoutError(), rs.SearchCapacityExceeded("busy")]
)
async def test_step_that_breaks_returns_the_usual_results_uncached(web, step, error):
    web.expected = {"titles": [RESNET["title"]], "author": None, "topic": "residual networks"}
    if step == "search_expected":
        web.expected = error
    else:
        web.searcher.search_by_title.side_effect = error

    response, ranked = await _search("resnet paper")

    assert ranked == USUAL
    assert f"{step}_mode:fallback_{type(error).__name__}" in response.degraded
    web.set_cache.assert_not_called()  # the next search gets another chance


@pytest.mark.asyncio
async def test_refused_lookup_is_visible_and_cached_only_briefly(web):
    web.expected = {"titles": [RESNET["title"]], "author": None, "topic": "residual networks"}

    def refused(title, limit, *, attempts, **budget):
        attempts.append({"query": title, "status": "error"})
        return []

    web.searcher.search_by_title.side_effect = refused

    response, ranked = await _search("resnet paper")

    assert ranked == USUAL
    assert "search_named_mode:provider_error" in response.degraded
    assert web.set_cache.call_args.kwargs["ttl_seconds"] == rs._PARTIAL_CACHE_TTL_SECONDS


@pytest.mark.asyncio
async def test_fast_mode_and_date_order_do_not_look_papers_up(web):
    web.expected = {"titles": [RESNET["title"]], "author": None, "topic": "residual networks"}

    await _search("resnet paper", fast_mode=True)
    web.read.assert_not_called()

    _, ranked = await _search("resnet paper", sort_by="submittedDate")
    web.searcher.search_by_title.assert_not_called()
    assert "10.1/resnet" not in ranked


@pytest.mark.asyncio
async def test_stand_in_analyzer_is_never_asked_to_read(web, monkeypatch):
    """Other tests replace the analyzer with a mock; that must not start a model call."""
    stand_in = MagicMock()
    stand_in.analyze_and_prepare.side_effect = rs.query_analyzer.analyze_and_prepare
    monkeypatch.setattr(rs, "query_analyzer", stand_in)

    _, ranked = await _search("resnet paper")

    assert ranked == USUAL
    web.read.assert_not_called()


# --- reading the request ----------------------------------------------------


def _read(monkeypatch, reply, query):
    analyzer = qa.QueryAnalyzer.__new__(qa.QueryAnalyzer)
    analyzer.client, analyzer.model = object(), "model"
    content = reply if isinstance(reply, str) else json.dumps(reply)
    message = SimpleNamespace(content=content)
    monkeypatch.setattr(qa, "_analysis_cache", {})
    monkeypatch.setattr(
        reading,
        "create_chat_completion",
        lambda client, **kwargs: SimpleNamespace(choices=[SimpleNamespace(message=message)]),
    )
    return reading.expected_papers(analyzer, query)


def test_reading_keeps_only_what_the_query_supports(monkeypatch):
    reply = {
        "papers": [
            {"title": "  A   Real Title ", "arxiv": "1706.03762"},
            {"title": "A Real Title", "arxiv": None},
            {"title": "x"},
            "B Title",
            {"title": "B Title", "arxiv": "../../admin"},
            {"title": "C Title"},
        ],
        "author": "Vaswani",
        "topic": "주제",
    }
    assert _read(monkeypatch, reply, "transformer paper") == {
        "titles": ["A Real Title", "B Title"],
        "arxiv": {"A Real Title": "1706.03762"},  # a malformed identifier is dropped
        "author": None,  # the query names nobody
        "topic": None,  # not English
    }


@pytest.mark.parametrize(
    ("author", "query", "kept"),
    [
        ("yann lecun", "papers by Yann  LeCun", "yann lecun"),
        ("He", "the helium paper", None),  # not a name inside another word
    ],
)
def test_reading_keeps_an_author_only_when_the_query_spells_the_name(monkeypatch, author, query, kept):
    reply = {"papers": [], "author": author, "topic": "vision"}
    assert _read(monkeypatch, reply, query)["author"] == kept


@pytest.mark.parametrize("reply", ["not json", "", "{}", "[]"])
def test_unusable_reading_raises_and_is_not_remembered(monkeypatch, reply):
    with pytest.raises(ValueError):
        _read(monkeypatch, reply, "resnet paper")
    assert qa._analysis_cache == {}


def test_reading_without_a_model_is_empty():
    analyzer = qa.QueryAnalyzer.__new__(qa.QueryAnalyzer)
    analyzer.client, analyzer.model = None, "model"
    assert reading.expected_papers(analyzer, "resnet paper") == {}
