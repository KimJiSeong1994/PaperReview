"""Graph retrieval contracts against real ReAct scheduling, JSON and SSE handlers."""

import asyncio
import json
import sqlite3
import threading
import time
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import Mock

import networkx as nx
import pytest

import routers.search as router
from app.SearchAgent import graph_research as gr
from app.SearchAgent.search_agent import SearchAgent
from src.collector.paper import kci_citation_graph, kci_searcher

REQUEST = {
    "query": "retrieval",
    "graph_agentic": True,
    "save_papers": False,
    "max_results": 6,
}


def paper(i):
    return {
        "doi": f"10.1000/{i}",
        "title": f"Paper {i}",
        "year": 2020 + i,
        "url": f"https://doi.org/10.1000/{i}",
        "abstract": f"Evidence for paper {i}.",
        "searched_by": "never-return",
        "search_query": "sensitive",
        "full_text": "private",
        "source": "openalex",
        "authors": [],
    }


@pytest.fixture
def system(monkeypatch):
    monkeypatch.setenv("JH_GRAPH_AGENTIC_RAG", "1")
    monkeypatch.delenv("JH_GRAPH_FOLLOWUP", raising=False)
    graph = nx.MultiDiGraph()
    for i in range(1, 6):
        graph.add_node(f"doi:10.1000/{i}", **paper(i))
    for src, dst, kind in [
        (2, 1, "CITES"),
        (3, 2, "CITES"),
        (1, 4, "CITES"),
        (1, 5, "SIMILAR_TO"),
    ]:
        graph.add_edge(f"doi:10.1000/{src}", f"doi:10.1000/{dst}", edge_type=kind)
    owner = SearchAgent.__new__(SearchAgent)
    owner.arxiv_searcher = SimpleNamespace(search=lambda *a, **kw: [paper(1)])
    owner.openalex_searcher = SimpleNamespace(search=lambda *a, **kw: [paper(1)])
    owner.dblp_searcher = SimpleNamespace(search=lambda *a, **kw: [paper(5)])
    owner.deduplicator = SimpleNamespace(deduplicate=lambda ps: ps)
    model = SimpleNamespace(with_options=lambda **kw: object())
    load = Mock(return_value=graph)
    save = Mock(side_effect=AssertionError("read-only"))
    monkeypatch.setattr(router, "search_agent", owner)
    monkeypatch.setattr(router, "_hybrid_ranker", None)
    monkeypatch.setattr(router, "_load_graph_cached", load)
    monkeypatch.setattr(router, "_admit_save", save)
    monkeypatch.setattr(router, "get_openai_client", lambda: model)
    monkeypatch.setattr(router, "_router_shutdown", threading.Event())
    replies = []
    requests = []

    def generate(client, **kwargs):
        requests.append(kwargs)
        text = json.dumps(replies.pop(0))
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=text))]
        )

    monkeypatch.setattr(gr, "create_chat_completion", generate)
    yield SimpleNamespace(
        graph=graph,
        load=load,
        replies=replies,
        requests=requests,
        owner=owner,
        model=model,
    )
    save.assert_not_called()
    assert all(
        "never-return" not in str(r) and "private" not in str(r) for r in requests
    )


@pytest.mark.parametrize("stream", [False, True])
async def test_public_two_hop_extraction_json_and_stream(
    client, auth_headers, system, stream
):
    system.replies.extend(
        [
            {"action": "citing", "index": 0},
            {"action": "citing", "index": 0},
            {"selections": [{"index": 2, "quote": "Evidence for paper 3."}]},
        ]
    )
    response = await client.post(
        "/api/deep-search" + ("-stream" if stream else ""),
        json=REQUEST,
        headers=auth_headers,
    )
    assert response.status_code == 200
    if stream:
        events = [
            json.loads(line[6:])
            for line in response.text.splitlines()
            if line.startswith("data: ")
        ]
        assert events[1]["turns_used"] == 3
        result = events[-1]
    else:
        result = response.json()
    assert "private" not in response.text and "never-return" not in response.text
    assert len(system.requests) == 3 and system.load.call_count == 1
    assert [p["title"] for p in result["papers"]] == ["Paper 1", "Paper 2", "Paper 3"]
    meta = result["metadata"]
    assert meta["policy"] == "graph_agentic" and meta["save_status"] == "not_requested"
    assert len(meta["trace"]) == 3 and meta["stop_reason"] == "turn_limit"
    assert [p["action"] for p in meta["trace"]] == ["search", "citing", "citing"]
    assert meta["evidence"][2]["path"] == [
        {
            "from": f"doi:10.1000/{i}",
            "to": f"doi:10.1000/{i + 1}",
            "relation": "CITES",
            "direction": "citing",
            "basis": "index_candidate",
        }
        for i in [1, 2]
    ]
    assert result["answer"] == [
        {"paper_key": "doi:10.1000/3", "quote": "Evidence for paper 3."}
    ]
    assert meta["answer_status"] == "extractive"


@pytest.mark.parametrize(
    ("plan", "reason"),
    [
        ({"action": "search", "query": "  ReTRIeval "}, "repeat"),
        ({"action": "references", "index": -1}, "invalid_action"),
        ({"action": "citing", "index": True}, "invalid_action"),
        ({"action": "similar", "index": 99}, "invalid_action"),
        ({"action": "stop"}, "planner_stop"),
        ({"action": "save"}, "planner_unavailable"),
    ],
)
async def test_no_unobserved_action_and_no_fabricated_quote(system, plan, reason):
    system.replies.extend(
        [plan, {"selections": [{"index": 0, "quote": "This was invented."}]}]
    )
    result = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert result["metadata"]["stop_reason"] == reason
    assert result["answer"] == []
    system.load.assert_not_called()


@pytest.mark.parametrize(("action", "expected"), [("references", 4), ("similar", 5)])
async def test_direction_and_replanning(system, action, expected):
    system.replies.extend(
        [{"action": action, "index": 0}, {"action": "stop"}, {"selections": []}]
    )
    result = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert result["papers"][1]["title"] == f"Paper {expected}"
    assert (
        f"Evidence for paper {expected}" in system.requests[1]["messages"][1]["content"]
    )
    assert result["metadata"]["stop_reason"] == "planner_stop"


async def test_degraded_index_falls_back_to_planned_text(system):
    system.load.return_value = None
    system.replies.extend(
        [
            {"action": "similar", "index": 0},
            {"action": "search", "query": "retrieval baseline"},
            {"selections": []},
        ]
    )
    result = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert result["metadata"]["trace"][1]["status"] == "index_unavailable"
    assert result["papers"][-1]["title"] == "Paper 5"
    assert len(system.requests) == 3


async def test_no_progress_missing_abstract_no_final_model_call(system):
    system.owner.arxiv_searcher.search = system.owner.openalex_searcher.search = (
        lambda *a, **k: []
    )
    system.owner.dblp_searcher.search = lambda *a, **k: []
    system.replies.append({"action": "search", "query": "retrieval baseline"})
    result = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert result["metadata"]["stop_reason"] == "no_progress"
    assert not result["answer"] and len(system.requests) == 1
    assert result["metadata"]["answer_calls"] == 0


async def test_graph_limits_and_cancellation(system):
    for i in range(6, 40):
        system.graph.add_node(f"doi:10.1000/{i}", **paper(i))
        for origin in (1, 6):
            system.graph.add_edge(
                f"doi:10.1000/{i}", f"doi:10.1000/{origin}", edge_type="CITES"
            )
    agent = gr.GraphResearchAgent(system.owner, system.model, system.load)
    system.replies.extend(
        [{"action": "citing", "index": 0}, {"action": "citing", "index": 8}]
    )
    result = await agent.search("test")
    assert result["metadata"]["additional_candidates"] <= 15
    assert len(result["papers"]) == len({p["doi"] for p in result["papers"]})
    stop = threading.Event()
    stop.set()
    cancelled = await agent.search("test", stop_event=stop)
    assert (
        not cancelled["papers"] and cancelled["metadata"]["stop_reason"] == "cancelled"
    )
    expired = await agent.search("test", deadline=time.monotonic() - 1)
    assert not expired["papers"] and expired["metadata"]["stop_reason"] == "deadline"


async def test_access_flag_and_no_implicit_save(
    client, auth_headers, system, monkeypatch
):
    capabilities = (await client.get("/api/version")).json()["capabilities"]
    assert {"graph_agentic", "graph_followup"} <= set(capabilities)
    for path in ("/api/deep-search", "/api/deep-search-stream"):
        assert (await client.post(path, json=REQUEST)).status_code == 401
        for override in (
            {"save_papers": True},
            {"context": "my pdf"},
            {"query": " "},
            {"max_results": 21},
        ):
            assert (
                await client.post(
                    path, json={**REQUEST, **override}, headers=auth_headers
                )
            ).status_code == 422
    monkeypatch.delenv("JH_GRAPH_AGENTIC_RAG")
    assert (
        "graph_agentic" not in (await client.get("/api/version")).json()["capabilities"]
    )
    for path in ("/api/deep-search", "/api/deep-search-stream"):
        assert (
            await client.post(path, json=REQUEST, headers=auth_headers)
        ).status_code == 404
    assert not system.requests


async def test_kci_endpoint_directions_and_storage_failure(
    client, auth_headers, system
):
    url = "/api/search/kci-citations"
    payload = {"kci_id": "ART000000001"}
    assert (await client.post(url, json=payload)).status_code == 401
    for extra in ({"limit": 7}, {"max_hops": 3}, {"save": True}, {"doi_only": "false"}):
        assert (
            await client.post(url, json={**payload, **extra}, headers=auth_headers)
        ).status_code == 422
    assert (await client.post(url, json=payload, headers=auth_headers)).json()[
        "status"
    ] == "unavailable"
    dbpath = kci_searcher._default_db_path()
    dbpath.parent.mkdir(exist_ok=True, parents=True)
    with closing(sqlite3.connect(dbpath)) as db, db:
        db.executescript(kci_searcher._SCHEMA)
        db.executemany(
            "INSERT INTO kci(rowid,title,year) VALUES (?,?,?)",
            [(1, "시드", 2020), (2, "후속", 2021)],
        )
    with closing(sqlite3.connect(kci_citation_graph.graph_path(dbpath))) as db, db:
        db.executescript(kci_citation_graph._SCHEMA)
        db.execute("INSERT INTO kci_cites VALUES(2,1,'doi')")
    result = (await client.post(url, json=payload, headers=auth_headers)).json()
    assert result["direct"][0]["path"] == [
        {"citing": "ART000000002", "cited": "ART000000001", "how": "doi"}
    ]
    assert not result["indirect"] and not system.requests
    assert (
        await client.post(
            url, json={**payload, "direction": "references"}, headers=auth_headers
        )
    ).json()["status"] == "not_found"


@pytest.mark.parametrize(
    "rewrite",
    [
        "retrieval https://example.org",
        "retrieval abc@example.org",
        "retrieval\nshare a paragraph",
        "unrelated terms",
        "retrieval " + "data " * 14,
    ],
)
async def test_untrusted_model_rewrite_stops_before_second_provider(system, rewrite):
    followup = Mock(side_effect=AssertionError("must not call"))
    system.owner.dblp_searcher.search = followup
    system.replies.extend([{"action": "search", "query": rewrite}, {"selections": []}])
    result = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert result["metadata"]["stop_reason"] == "invalid_action"
    followup.assert_not_called()


async def test_never_merge_abstract_from_other_edition_by_title(system):
    from src.collector.paper.deduplicator import PaperDeduplicator

    original = {**paper(1), "abstract": ""}
    other = {
        **paper(1),
        "doi": "",
        "url": "https://arxiv.org/abs/2601.10000v2",
        "arxiv_id": "2601.10000v2",
    }
    system.owner.deduplicator = PaperDeduplicator()
    system.owner.arxiv_searcher.search = lambda *a, **kw: [other]
    system.owner.openalex_searcher.search = lambda *a, **kw: [original]
    system.replies.extend(
        [{"action": "stop"}, {"selections": [{"index": 0, "quote": other["abstract"]}]}]
    )
    response = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert len(response["papers"]) == 2
    assert response["metadata"]["evidence"][0]["paper_key"] == "arxiv:2601.10000"
    assert response["answer"][0]["paper_key"] == "arxiv:2601.10000"
    assert response["papers"][1]["abstract"] == ""


async def test_cancellation_while_provider_runs_stops_planning_and_ranking(
    system, monkeypatch
):
    from fastapi import HTTPException

    entered, release, stopped = threading.Event(), threading.Event(), threading.Event()

    def blocked(*args, stop_event, **kw):
        entered.set()
        if stop_event.wait(3):
            stopped.set()
        release.wait(2)
        return [paper(1)]

    system.owner.openalex_searcher.search = blocked

    async def disconnected():
        return entered.is_set()

    rank = Mock(side_effect=AssertionError("no ranking on disconnect"))
    monkeypatch.setattr(router, "_dedup_and_rank_deep_search", rank)
    try:
        with pytest.raises(HTTPException) as exc:
            await asyncio.wait_for(
                router.deep_search(
                    router.DeepSearchRequest(**REQUEST),
                    "reader",
                    SimpleNamespace(is_disconnected=disconnected),
                ),
                timeout=2,
            )
        assert exc.value.status_code == 504
        assert await asyncio.to_thread(stopped.wait, 1)
        assert not system.requests
        rank.assert_not_called()
    finally:
        release.set()


def test_both_providers_survive_cap():
    rows = [{"source": s} for s in ("a", "b") for _ in range(6)]
    calls = [{"output_count": 6}, {"output_count": 6}]
    assert [p["source"] for p in gr._interleave(rows, calls)[:10]] == ["a", "b"] * 5


def test_graph_seed_collision_does_not_expand(system):
    row = {**paper(1), "year": 1995}
    assert gr._anchor(system.graph, row) is None
    long_title = "long title " * 11
    a, b = {"title": long_title + "first"}, {"title": long_title + "second"}
    system.graph.add_node(gr.generate_paper_id(a), **a)
    assert gr._anchor(system.graph, b) is None


def test_legacy_seed_needs_corroboration_and_rejects_ambiguous_aliases():
    g = nx.MultiDiGraph()
    row = {**paper(1), "title": "First: Edition"}
    g.add_node("first: edition", **row)
    assert gr._anchor(g, row) == "first: edition"
    assert gr._anchor(g, {**row, "doi": ""}) is None
    assert gr._anchor(g, {**row, "doi": "10.1000/x"}) is None
    g.add_node("doi:10.1000/1", **row)
    assert gr._anchor(g, row) is None


def test_conflicting_arxiv_version_is_not_evidence():
    conflicting = {
        **paper(1),
        "arxiv_id": "2601.10000v1",
        "url": "https://arxiv.org/abs/2601.10000v2",
    }
    assert not gr.evidence_for([conflicting])


def test_partial_quote_cannot_drop_negation(system):
    text = "The authors did not report a positive effect."
    system.replies.append(
        {"selections": [{"index": 0, "quote": "report a positive effect."}]}
    )
    evidence = [{"paper_key": "doi:10.1000/1", "excerpt": text}]
    assert (
        gr.select_passages(
            system.model,
            "test",
            "effect",
            evidence,
            time.monotonic() + 10,
            threading.Event(),
        )
        == []
    )


def test_query_uses_the_actual_late_sentence_and_unicode_offsets():
    needle = "Accuracy rose by 3.25 points in the transfer study."
    text = "🔍 " + "Previous work explored a related task. " * 35 + needle
    result = gr.evidence_for(
        [{**paper(1), "abstract": text}], query='Find "transfer study"'
    )
    assert len(result) == 1
    row = result[0]
    assert row["start"] > 500 and row["signal"] == "unmarked"
    assert row["excerpt"] == text[row["start"] : row["end"]] == needle


@pytest.mark.parametrize(
    ("text", "signal"),
    [
        ("The results were not statistically significant.", "negative"),
        ("검증 결과 검색 정확도는 개선되지 않았다.", "negative"),
        ("Evidence for a beneficial effect remains inconclusive.", "uncertain"),
        ("효과의 유의성은 추가 검증이 필요하다.", "uncertain"),
        ("Not only did coverage improve, precision rose as well.", "unmarked"),
    ],
)
def test_conservative_extraction_keeps_caveats_visible(system, text, signal):
    evidence = gr.evidence_for([{**paper(1), "abstract": text}], query="검증")
    assert evidence[0]["excerpt"] == text and evidence[0]["signal"] == signal
    system.replies.append({"selections": [{"index": 0, "quote": text}]})
    chosen = gr.select_passages(
        system.model, "test", "검증", evidence, time.monotonic() + 10, threading.Event()
    )
    assert bool(chosen) == (signal == "unmarked")


async def test_recover_stop_for_missing_quoted_fact_within_existing_cap(system):
    system.graph.nodes["doi:10.1000/2"]["abstract"] = (
        "A larger transfer cohort was evaluated."
    )
    system.replies.extend(
        [
            {"action": "stop"},
            {
                "selections": [
                    {"index": 0, "quote": "A larger transfer cohort was evaluated."}
                ]
            },
        ]
    )
    request = router.DeepSearchRequest(**{**REQUEST, "query": 'Find "transfer cohort"'})
    result = await router.deep_search(request, "reader")
    meta = result["metadata"]
    assert meta["trace"][1]["recovery"] == "missing_phrase"
    assert meta["evidence_version"] == 2 and meta["planner_calls"] <= 2
    assert result["answer"][0]["paper_key"] == "doi:10.1000/2"
    assert len(meta["trace"]) <= 3


async def test_negative_evidence_is_retained_but_never_asserted(system):
    system.owner.arxiv_searcher.search = lambda *a, **k: [
        {**paper(2), "abstract": "Accuracy did not improve on this test."}
    ]
    system.owner.openalex_searcher.search = lambda *a, **k: [
        {**paper(1), "abstract": "Accuracy improved on this test."}
    ]
    system.replies.extend(
        [
            {"action": "stop"},
            {"selections": [{"index": 1, "quote": "Accuracy improved on this test."}]},
        ]
    )
    result = await router.deep_search(
        router.DeepSearchRequest(**{**REQUEST, "query": 'Find "Accuracy"'}), "reader"
    )
    assert not result["answer"]
    assert result["metadata"]["answer_status"] == "review_required"
    assert "mixed_evidence" in result["metadata"]["review_reasons"]
    assert {e["signal"] for e in result["metadata"]["evidence"]} == {
        "negative",
        "unmarked",
    }
    assert result["metadata"]["answer_calls"] == 0


async def test_explicit_relation_requires_a_matching_observed_path(system):
    system.replies.extend([{"action": "stop"}, {"action": "stop"}, {"selections": []}])
    request = router.DeepSearchRequest(
        **{**REQUEST, "query": "해당 논문의 선행 연구를 찾아줘"}
    )
    response = await router.deep_search(request, "reader")
    assert response["metadata"]["trace"][1]["action"] == "references"
    assert response["metadata"]["trace"][1]["recovery"] == "missing_direction"
    assert response["metadata"]["evidence"][0]["paper_key"] == "doi:10.1000/4"


def test_unrelated_negative_sentence_does_not_override_an_exact_positive(system):
    first = "No adverse events were recorded."
    text = "The search index improved retrieval accuracy."
    records = gr.evidence_for(
        [{**paper(1), "abstract": first + " " + text}], query='"retrieval accuracy"'
    )
    assert records[0]["excerpt"] == text and records[0]["signal"] == "unmarked"


def test_long_incomplete_match_cannot_become_a_quote(system):
    long = "Only the first half of the result " + "x" * 700 + " was significant."
    evidence = gr.evidence_for([{**paper(1), "abstract": long}], query="result")
    assert not evidence


@pytest.mark.parametrize("reverse", [False, True])
def test_opposing_adjacent_sentences_are_both_visible(reverse):
    sentences = [
        "XQBench improved recall in the first test.",
        "XQBench did not improve recall in the second test.",
    ]
    if reverse:
        sentences.reverse()
    abstract = " ".join(sentences)
    evidence = gr.evidence_for(
        [{**paper(1), "abstract": abstract}], query='Find "XQBench" recall'
    )
    assert evidence[0]["excerpt"] == abstract
    assert evidence[0]["signal"] == "negative"


async def test_short_page_does_not_hide_counterevidence(system):
    system.owner.arxiv_searcher.search = lambda *a, **kw: [
        {**paper(1), "abstract": "Ranking improved on TXQA."}
    ]
    system.owner.openalex_searcher.search = lambda *a, **kw: [
        {**paper(2), "abstract": "Ranking did not improve on TXQA."}
    ]
    system.replies.extend(
        [
            {"action": "stop"},
            {"selections": [{"index": 0, "quote": "Ranking improved on TXQA."}]},
        ]
    )
    result = await router.deep_search(
        router.DeepSearchRequest(
            **{**REQUEST, "query": '"TXQA" ranking', "max_results": 1}
        ),
        "reader",
    )
    assert result["total"] == 1 and result["metadata"]["answer_calls"] == 0
    assert result["metadata"]["answer_status"] == "review_required"
    assert result["metadata"]["evidence"][0]["signal"] == "negative"
    assert "mixed_evidence" in result["metadata"]["review_reasons"]
    assert not result["answer"]


def test_unrelated_paper_does_not_override_focused_result():
    rows = [
        {**paper(1), "abstract": "No sources were available for the unrelated task."},
        {**paper(2), "abstract": "Korean retrieval improved on a new dataset."},
    ]
    evidence = gr.evidence_for(rows, query="Korean retrieval")
    assert len(evidence) == 1 and evidence[0]["paper_key"] == "doi:10.1000/2"
    assert not gr.review_reasons("Korean retrieval", evidence)


def test_phrase_and_metric_boundaries():
    from app.SearchAgent.graph_evidence import Focus

    focus = Focus.parse("“R@5” 성능은?")
    assert focus.matches("R@5는 높았다.") == {"r@5"}
    assert not focus.matches("R@50, MR@5")


async def test_versions_of_a_single_result_key_cannot_be_combined(system):
    system.owner.arxiv_searcher.search = lambda *a, **kw: [
        {**paper(1), "arxiv_id": "2601.10000v1"}
    ]
    system.owner.openalex_searcher.search = lambda *a, **kw: [
        {**paper(1), "arxiv_id": "2601.10000v2"}
    ]
    system.replies.extend(
        [
            {"action": "stop"},
            {"selections": [{"index": 0, "quote": "Evidence for paper 1."}]},
        ]
    )
    result = await router.deep_search(router.DeepSearchRequest(**REQUEST), "reader")
    assert not result["answer"] and not result["metadata"]["evidence"]
    assert result["metadata"]["answer_calls"] == 0
    assert "edition_conflict" in result["metadata"]["review_reasons"]


async def test_missed_phrase_does_not_restart_planner_or_call_another_provider(system):
    followup = Mock(side_effect=AssertionError("no provider call after stopping"))
    system.owner.dblp_searcher.search = followup
    system.replies.extend(
        [{"action": "stop"}, {"action": "search", "query": "retrieval retry"}]
    )
    result = await router.deep_search(
        router.DeepSearchRequest(**{**REQUEST, "query": 'retrieval "missing metric"'}),
        "reader",
    )
    assert len(result["metadata"]["trace"]) == 2
    assert result["metadata"]["planner_calls"] == 1
    assert result["metadata"]["stop_reason"] == "recovery_complete"
    assert result["metadata"]["review_reasons"] == ["missing_phrase"]
    assert result["metadata"]["answer_status"] == "review_required"
    followup.assert_not_called()


def test_dense_neighborhood_ranks_exact_match_before_edge_weight(system):
    graph = system.graph
    graph.add_node(
        "doi:10.1000/6", **{**paper(6), "abstract": "Verified on the target benchmark."}
    )
    graph.add_edge("doi:10.1000/6", "doi:10.1000/1", edge_type="CITES", weight=0.01)
    found, _ = gr.neighbors(
        graph,
        paper(1),
        "citing",
        seen=set(),
        limit=1,
        deadline=time.monotonic() + 2,
        stop=threading.Event(),
        focus=gr.Focus.parse('Find "target benchmark"'),
    )
    assert found[0]["title"] == "Paper 6"


@pytest.mark.parametrize(
    ("query", "direction"),
    [
        ("Who is Alpha cited by?", "citing"),
        ("Alpha is cited by whom?", "citing"),
        ("Which papers are cited by Alpha?", "references"),
        ("List papers cited by Alpha", "references"),
        ("Which papers cite Alpha?", "citing"),
        ("citing and cited by Alpha", None),
        ("선행 연구와 후속 연구를 모두 알려줘", None),
    ],
)
def test_passive_direction_and_mixed_intent(query, direction):
    assert gr.Focus.parse(query).direction == direction


@pytest.mark.parametrize(
    "gap", ["We evaluated all baselines.", "A different experiment. " * 24]
)
def test_qualifications_are_not_lost_when_separated_by_background(gap):
    abstract = f"Graph retrieval increases accuracy. {gap} Graph retrieval did not increase accuracy."
    found = gr.evidence_for(
        [{**paper(1), "abstract": abstract}], query="Graph retrieval accuracy"
    )
    assert "did not" in found[0]["excerpt"] and found[0]["mixed"]
    assert len(found[0]["excerpt"]) <= 500
    assert "mixed_evidence" in gr.review_reasons("Graph retrieval accuracy", found)


async def test_already_retrieved_paper_gets_direct_path_without_replacing_abstract(
    system,
):
    original = {**paper(2), "abstract": "The provider abstract is kept unchanged."}
    system.owner.openalex_searcher.search = lambda *a, **kw: [original]
    system.replies.extend(
        [
            {"action": "stop"},
            {"selections": [{"index": 0, "quote": original["abstract"]}]},
        ]
    )
    result = await router.deep_search(
        router.DeepSearchRequest(**{**REQUEST, "query": "Which papers cite Paper 1?"}),
        "reader",
    )
    meta = result["metadata"]
    assert result["total"] == 2
    assert meta["trace"][-1]["new"] == 0 and meta["trace"][-1]["linked_existing"] == 1
    assert meta["additional_candidates"] == 0
    assert meta["evidence"][0]["path"][0]["from"] == "doi:10.1000/1"
    assert result["answer"] == [
        {"paper_key": "doi:10.1000/2", "quote": original["abstract"]}
    ]
    assert "graph_path" not in original
