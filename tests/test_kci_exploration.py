"""Direction, provenance and retrieval budgets for the local KCI controller."""

import sqlite3
import threading
import time
from contextlib import closing

import pytest

from src.collector.paper import kci_citation_graph, kci_exploration, kci_searcher
from src.collector.paper.kci_exploration import explore_kci


def _id(number):
    return f"ART{number:09d}"


def _index(tmp_path, papers, edges):
    path = tmp_path / "논문 #1?.db"
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript(kci_searcher._SCHEMA)
        db.executemany(
            "INSERT INTO kci(rowid,title,year,abstract,title_en,doi,url) VALUES (?,?,?,?,?,?,?)",
            [(key, title, year, abstract, f"Test {key}", f"10.1000/{key}", "https://example.org")
             for key, title, year, abstract in papers],
        )
    with closing(sqlite3.connect(kci_citation_graph.graph_path(path))) as db, db:
        db.executescript(kci_citation_graph._SCHEMA)
        db.executemany("INSERT INTO kci_cites VALUES (?,?,?)", edges)
    return path


@pytest.fixture
def corpus(tmp_path, monkeypatch):
    path = _index(
        tmp_path,
        [(1, "시작 논문", 2021, ""),
         (2, "그래프 신경망", 2022, "예시"),
         (3, "선행 연구", 2020, ""),
         (4, "두 번째 논문", 2023, "도입 " * 200 + "추천 시스템의 재검토"),
         (5, "제목 일치", 2023, ""),
         (6, "발행 연도 역전", 2019, ""),
         (7, "고립 논문", 2022, ""),
         (8, "관련 연구", 2019, ""),
         (9, "두 경로의 공통 이웃", 2022, "")],
        [(2, 1, "doi"), (1, 3, "doi"), (4, 2, "doi"), (5, 1, "title"),
         (6, 1, "doi"), (3, 8, "doi"), (9, 1, "doi"), (9, 2, "doi"),
         (2, 2, "doi"), (1, 1, "doi"), (4, 9, "doi")],
    )
    monkeypatch.setenv("KCI_DB_PATH", str(path))
    return path


def test_adaptive_finds_direct_evidence_and_stops_after_one_hop(corpus):
    result = explore_kci(kci_id=_id(1), query="신경망을", limit=1)
    assert result["status"] == "ok" and result["stop_reason"] == "sufficient"
    assert result["seed"]["kci_id"] == _id(1)
    assert len(result["trace"]) == 1
    assert result["trace"][0]["action"] == "expand_citing"
    assert result["year_conflicts"] == 1
    assert result["indirect"] == []
    paper, = result["direct"]
    assert paper["kci_id"] == _id(2)
    assert paper["path"] == [{"citing": _id(2), "cited": _id(1), "how": "doi"}]
    assert paper["matched_terms"] == ["신경망"]
    assert paper["evidence"] == {"field": "title", "excerpt": "그래프 신경망"}
    assert paper["url"].endswith(_id(2)) and paper["url"].startswith("https://www.kci.go.kr/")


def test_fixed_and_adaptive_share_data_and_differ_only_in_expansion(corpus):
    fixed = explore_kci(kci_id=_id(1), query="신경망", limit=1, policy="fixed")
    adaptive = explore_kci(kci_id=_id(1), query="신경망", limit=1)
    assert fixed["direct"] == adaptive["direct"]
    assert len(fixed["trace"]) == 2 and fixed["candidates_examined"] > adaptive["candidates_examined"]


def test_indirect_matches_keep_intermediate_even_when_it_does_not_match(corpus):
    result = explore_kci(kci_id=_id(1), query="추천 시스템")
    assert result["status"] == "ok"
    assert not result["direct"]
    paper, = result["indirect"]
    assert paper["hop"] == 2 and paper["kci_id"] == _id(4)
    assert paper["path"] == [
        {"citing": _id(2), "cited": _id(1), "how": "doi"},
        {"citing": _id(4), "cited": _id(2), "how": "doi"},
    ]
    assert paper["evidence"]["field"] == "abstract"
    assert "추천 시스템" in paper["evidence"]["excerpt"] and len(paper["evidence"]["excerpt"]) <= 320
    assert result["trace"][0]["matches"] == 0 and result["trace"][1]["matches"] == 1
    assert result["candidates_examined"] == 4
    assert not explore_kci(kci_id=_id(1), query="추천 잠재변수")["indirect"]


def test_direction_doi_matching_cycles_and_shortest_paths(corpus):
    reference = explore_kci(kci_id=_id(1), direction="references")
    assert [item["kci_id"] for item in reference["direct"]] == [_id(3)]
    assert reference["indirect"][0]["path"] == [
        {"citing": _id(1), "cited": _id(3), "how": "doi"},
        {"citing": _id(3), "cited": _id(8), "how": "doi"},
    ]
    default = explore_kci(kci_id=_id(1))
    assert {p["kci_id"] for p in default["direct"]} == {_id(2), _id(9)}
    assert [p["kci_id"] for p in default["indirect"]] == [_id(4)]
    relaxed = explore_kci(kci_id=_id(1), doi_only=False)
    titled = next(p for p in relaxed["direct"] if p["kci_id"] == _id(5))
    assert titled["path"][0]["how"] == "title"
    one = explore_kci(kci_id=_id(1), max_hops=1, query="추천")
    assert one["status"] == "not_found" and one["stop_reason"] == "hop_limit"
    assert one["indirect"] == []
    assert explore_kci(kci_id=_id(1), query="TEST 2", limit=1)["direct"][0]["evidence"]["field"] == "title_en"


@pytest.mark.parametrize("bad", [
    {"kci_id": "ART1"}, {"kci_id": _id(0)}, {"kci_id": _id(1) + " "},
    {"kci_id": "ART００００００００１"}, {"kci_id": "KCI:ART000000001"},
    {"limit": 0}, {"limit": 7}, {"limit": True}, {"max_hops": 3}, {"max_hops": 1.0},
    {"direction": "both"}, {"policy": "other"}, {"doi_only": 1},
    {"query": "국" * 201}, {"query": "?!?!"}, {"query": None},
])
def test_invalid_parameters_fail_before_reading_index(bad):
    with pytest.raises(ValueError):
        explore_kci(**{"kci_id": _id(1), **bad})


def test_budget_and_determinism(tmp_path):
    path = _index(tmp_path, [(i, f"논문 {i}", 2023, "") for i in range(1, 54)],
                  [(i, 1, "doi") for i in range(2, 54)])
    first = explore_kci(kci_id=_id(1), limit=6, db_path=path, policy="fixed")
    assert first["stop_reason"] == "candidate_limit"
    assert first["candidates_examined"] == 15
    assert len(first["direct"]) == 6 and first["indirect"] == []
    assert first == explore_kci(kci_id=_id(1), limit=6, db_path=path, policy="fixed")


def test_no_file_no_result_and_corrupt_storage_are_distinct(corpus, tmp_path):
    missing = tmp_path / "nothing.db"
    assert explore_kci(kci_id=_id(1), db_path=missing)["status"] == "unavailable"
    assert not missing.exists()
    assert explore_kci(kci_id=_id(99))["stop_reason"] == "seed_not_found"
    empty = explore_kci(kci_id=_id(7))
    assert (empty["status"], empty["stop_reason"]) == ("not_found", "exhausted")
    graph = kci_citation_graph.graph_path(corpus)
    graph.write_bytes(b"not a database")
    failure = explore_kci(kci_id=_id(1))
    assert (failure["status"], failure["stop_reason"]) == ("unavailable", "index_unavailable")
    assert failure["direct"] == failure["indirect"] == []


def test_cancellation_and_timeout_do_not_return_partial_results(corpus, monkeypatch):
    cancelled = threading.Event()
    assert explore_kci(kci_id=_id(1), deadline=time.monotonic() - 1)["status"] == "timeout"
    original = kci_exploration._evidence

    def cancel(*args):
        cancelled.set()
        return original(*args)

    monkeypatch.setattr(kci_exploration, "_evidence", cancel)
    stopped = explore_kci(kci_id=_id(1), stop_event=cancelled)
    assert stopped["status"] == "cancelled" and stopped["direct"] == stopped["indirect"] == []
    assert explore_kci(kci_id=_id(1), stop_event=cancelled)["stop_reason"] == "cancelled"


@pytest.mark.parametrize(("text", "query"), [
    ("GraphRAG", "graphRAG RAG"),
    ("first evaluation", "first fir"),
    ("ABCD", "ABC BCD"),
    ("RAG " + "다" * 450 + " GraphRAG", "RAG GraphRAG"),
])
def test_overlapping_term_excerpts(tmp_path, text, query):
    path = _index(tmp_path, [(1, "기준", 2020, ""), (2, "후속", 2021, text)], [(2, 1, "doi")])
    result = explore_kci(kci_id=_id(1), query=query, db_path=path)
    item, = result["direct"]
    assert all(term in item["evidence"]["excerpt"].casefold() for term in query.casefold().split())


def test_inconsistent_graph_is_not_a_negative_result(tmp_path):
    path = _index(tmp_path, [(1, "기준", 2020, "")], [(2, 1, "doi")])
    assert explore_kci(kci_id=_id(1), db_path=path)["status"] == "unavailable"


def test_offline_audit_checks_the_same_inputs_without_publishing_records(corpus):
    import json
    from scripts.evaluate_kci_exploration import evaluate

    report = evaluate(corpus, samples=4)
    assert report["passed"] and not report["violations"]
    assert len(report["arms"]) == 4
    for arm in report["arms"].values():
        assert arm["cases"] == 4 and arm["citing"] == arm["keyword"] == 2
    encoded = json.dumps(report, ensure_ascii=False)
    assert "ART" not in encoded and "논문" not in encoded and "10.1000/" not in encoded
    with pytest.raises(ValueError):
        evaluate(corpus, samples=3)


def test_timing_keeps_inputs_and_verdict_identical(corpus):
    from scripts.evaluate_kci_exploration import evaluate

    report = evaluate(corpus, samples=4, timing=True)
    timing = report.pop("local_retrieval_ms")
    assert report == evaluate(corpus, samples=4)
    assert timing.keys() == report["arms"].keys()
    for stats in timing.values():
        assert stats["p95"] >= stats["p50"] >= 0


def test_offline_audit_detects_wrong_citation_and_fabricated_evidence(corpus, monkeypatch):
    from scripts import evaluate_kci_exploration as audit

    def tamper(**kwargs):
        result = explore_kci(**kwargs)
        if result["direct"]:
            paper = result["direct"][0]
            edge = paper["path"][0]
            edge["citing"], edge["cited"] = edge["cited"], edge["citing"]
            paper["evidence"]["excerpt"] = "fabricated excerpt"
            result["direct"].append(paper)
        return result

    monkeypatch.setattr(audit, "explore_kci", tamper)
    report = audit.evaluate(corpus, samples=4)
    assert not report["passed"]
    assert {"direction_or_cycle", "evidence", "duplicates"} <= report["violations"].keys()


def test_missing_graph_is_not_created_and_reads_do_not_mutate_sources(tmp_path):
    path = tmp_path / "metadata.db"
    graph = kci_citation_graph.graph_path(path)
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript(kci_searcher._SCHEMA)
        db.execute("INSERT INTO kci(rowid,title) VALUES(1,'시작점')")
    before = path.read_bytes()
    result = explore_kci(kci_id=_id(1), db_path=path)
    assert result["status"] == "unavailable" and not graph.exists()
    with closing(sqlite3.connect(graph)) as db, db:
        db.executescript(kci_citation_graph._SCHEMA)
    graph_before = graph.read_bytes()
    assert explore_kci(kci_id=_id(1), db_path=path)["status"] == "not_found"
    assert path.read_bytes() == before and graph.read_bytes() == graph_before


@pytest.mark.parametrize("direction", ["citing", "references"])
def test_dense_first_hop_finds_late_matching_title_or_abstract_before_cutoff(tmp_path, direction, monkeypatch):
    rows = [(1, "기준 논문", 2020, "")] + [
        (i, "지식 그래프" if i == 61 else f"자료 {i}", 2020,
         "지식 기반의 그래프" if i == 40 else "") for i in range(2, 80)
    ]
    edges = [(i, 1, "doi") if direction == "citing" else (1, i, "doi") for i in range(2, 80)]
    path = _index(tmp_path, rows, edges)
    calls = []
    original = kci_exploration._paper

    def observe(db, key):
        calls.append(key)
        return original(db, key)

    monkeypatch.setattr(kci_exploration, "_paper", observe)
    result = explore_kci(kci_id=_id(1), db_path=path, direction=direction, query="그래프 지식")
    assert {p["kci_id"] for p in result["direct"]} == {_id(40), _id(61)}
    assert not result["indirect"] and len(result["trace"]) == 1
    assert result["screened_direct"] == 64 and result["direct_pool_truncated"]
    assert result["candidates_examined"] == 15 and len(calls) == 16
    assert len(set(calls)) == len(calls)


def test_dense_screening_respects_doi_scope_and_korean_and_english_fields(tmp_path):
    path = _index(
        tmp_path,
        [(i, f"자료 {i}", 2020, "overlap GraphRAG") for i in range(1, 20)],
        [(i, 1, "doi" if i != 19 else "title") for i in range(2, 20)],
    )
    args = {"kci_id": _id(1), "db_path": path, "query": "TEST 19"}
    assert explore_kci(**args)["status"] == "not_found"
    relaxed = explore_kci(**args, doi_only=False)
    assert relaxed["direct"][0]["kci_id"] == _id(19)
    assert relaxed["direct"][0]["path"][0]["how"] == "title"
    assert relaxed["screened_direct"] == 18 and not relaxed["direct_pool_truncated"]
    assert explore_kci(**{**args, "query": ""})["screened_direct"] == 0


def test_dense_screening_keeps_only_one_exact_field_for_all_terms(tmp_path):
    path = _index(tmp_path, [
        (i, "그래프", 2020, "검색" if i != 21 else "그래프 검색") for i in range(1, 22)
    ], [(i, 1, "doi") for i in range(2, 22)])
    result = explore_kci(kci_id=_id(1), query="그래프 검색", db_path=path)
    assert [p["kci_id"] for p in result["direct"]] == [_id(21)]
    assert result["direct"][0]["evidence"]["field"] == "abstract"


def test_direct_pool_cap_cannot_present_a_truncated_query_as_exhausted(tmp_path):
    path = _index(tmp_path, [
        (i, "정답" if i == 72 else "자료", 2020, "") for i in range(1, 74)
    ], [(i, 1, "doi") for i in range(2, 74)])
    result = explore_kci(kci_id=_id(1), query="정답", db_path=path)
    assert result["status"] == "not_found" and result["stop_reason"] == "candidate_limit"
    assert result["direct_pool_truncated"] and result["screened_direct"] == 64
    assert result["candidates_examined"] == 15 and not result["indirect"]


def test_dense_audit_uses_seed_only_and_compares_against_all_direct_neighbors(tmp_path):
    from scripts.evaluate_kci_exploration import evaluate
    # Each side has 18 neighbors. The match is the last in ID order on both sides.
    path = _index(tmp_path,
                  [(1, "밀집후속", 2021, ""), (2, "밀집선행", 2021, "")] +
                  [(i, "기타", 2021, "밀집후속 밀집선행" if i == 20 else "") for i in range(3, 21)],
                  [(i, 1, "doi") for i in range(3, 21)] + [(2, i, "doi") for i in range(3, 21)])
    report = evaluate(path, samples=4, dense_samples=2, timing=True)
    assert report["passed"]
    dense = report["dense_direct"]
    assert dense["samples"] == dense["answerable"] == dense["wins"] == 2
    assert dense["losses"] == 0 and dense["legacy"]["missed_questions"] == 2
    assert dense["prioritized"]["missed_questions"] == 0
    assert dense["prioritized"]["verified_candidates"] == 30
    assert dense["prioritized"]["screened_keys"] == 36
    assert dense["local_retrieval_ms"]["prioritized"]["p95"] >= 0
    assert "밀집" not in str(report)
    with pytest.raises(ValueError):
        evaluate(path, samples=4, dense_samples=3)


def test_dense_screening_cannot_spend_excessive_metadata_or_return_invalid_year(tmp_path):
    path = _index(
        tmp_path, [(1, "시작", 2021, "")] +
        [(i, "원문", 2019 if i == 3 else 2023, "검색" if i in (3, 55) else "") for i in range(2, 110)],
        [(i, 1, "doi") for i in range(2, 110)],
    )
    args = {"kci_id": _id(1), "query": "검색", "db_path": path, "max_hops": 1}
    previous = explore_kci(**args, prioritize_direct=False)
    assert not previous["direct"] and not previous["screened_direct"]
    updated = explore_kci(**args)
    assert updated["candidates_examined"] == 15 and updated["year_conflicts"] == 1
    assert [p["kci_id"] for p in updated["direct"]] == [_id(55)]
    assert updated["screened_direct"] == 64
