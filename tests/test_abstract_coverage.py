"""Oracle and source-isolation checks for the offline KCI abstract audit."""

from contextlib import closing
import json
import socket
import sqlite3

import pytest

from scripts import audit_abstract_coverage as coverage


def _fixture(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE VIRTUAL TABLE kci USING fts5(title, title_en, abstract, abstract_en)")
        lead = "문단 앞에 다른 내용이 등장한다. " * 35
        intro = "The earlier work was inconclusive. " * 25
        db.executemany(
            "INSERT INTO kci(rowid,title,title_en,abstract,abstract_en) VALUES(?,?,?,?,?)",
            [
                (
                    1,
                    "문헌조사 연구",
                    "Retrieval methods",
                    lead + "문헌조사를 수행했다.",
                    intro + "We evaluated retrieval.",
                ),
                (2, "주제분석", "Graphitic", "주제분석과 비교하였다.", "We observed graphiticx only."),
                (3, "소리검사", "Isolated", "영문", None),
                (4, "자료집합", "Material", None, "A material property."),
            ],
        )


def test_title_query_selection_is_blind_and_ordered(tmp_path):
    path = tmp_path / "공개 #1?.db"
    _fixture(path)
    with closing(sqlite3.connect(path)) as db:
        reads = []
        db.set_trace_callback(reads.append)
        frame = coverage._sample(db, 4)
        assert frame[1] == {"ko": "문헌조사", "en": "retrieval"}
        assert len(frame) == 4
        title_reads = [q.lower() for q in reads if q.startswith("SELECT")]
        assert all("abstract" not in q and "offset" not in q and "count(" not in q for q in title_reads)
        article_reads = [q for q in title_reads if "from kci " in q]
        assert len(article_reads) == 6 and all("limit 1" in q for q in article_reads)
        db.execute("UPDATE kci SET abstract='unrelated',abstract_en='nothing'")
        assert coverage._sample(db, 4) == frame
        assert len(coverage._sample(db, 12)) == 4


def test_terms_are_unique_and_never_use_another_abstract():
    assert coverage._term("one retrieval retrieval METHODS studies", "en", {"studies"}) == "methods"
    assert coverage._term("초록자료 초록자료 장기기억 기계번역", "ko", set()) == "장기기억"
    assert coverage._term("초록자료 초록자료 장기기억 기계번역", "ko", {"장기기억"}) == "기계번역"
    assert coverage._term("연구 분석 효과", "ko", set()) is None


def test_audit_is_local_read_only_and_never_reveals_queries_or_article_ids(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("network access")

    monkeypatch.setattr(socket.socket, "connect", forbidden)
    path = tmp_path / "coverage.db"
    _fixture(path)
    before = path.read_bytes()
    report = coverage.audit(path, 4)
    assert path.read_bytes() == before
    assert report["locators_valid"] and report["sampled_articles"] == 4
    en, ko = [report["languages"][lang] for lang in ("en", "ko")]
    for group in (en, ko):
        counts = group["counts"]
        assert counts["full_hit"] + counts["full_miss"] == counts["evaluated"]
        assert counts["first_after_500"] == counts["v2_late_recovered"] == 1
        assert counts["prefix_hit"] + counts["wins"] - counts["losses"] == counts["v2_hit"]
        assert counts["v2_invalid_locator"] == counts["v2_nonmatching_excerpt"] == 0
        assert group["abstract"]["n"] == counts["evaluated"]
        assert group["first_sentence"]["p95_ms"] >= 0
    assert ko["counts"]["standalone_or_particle_hit"] == 2
    assert en["counts"]["full_miss"] == 1
    data = json.dumps(report, ensure_ascii=False).casefold()
    for value in ("문헌조사", "retrieval", "graphitic", "art000000", "material", "coverage.db"):
        assert value not in data


def test_cutoff_cannot_create_an_english_word_boundary():
    abstract = "x" * 490 + " " + "retrievalExtra"
    stats = coverage._score(abstract, "retrieval", "en", "ART000000001", [])
    assert stats["prefix_cut_false_hit"] == 1
    assert not stats["full_hit"] and not stats["prefix_hit"]
    abstract = "🧪" * 497 + " " + "retrieval."
    row = {
        "location": "abstract",
        "paper_key": "provider:kci:ART000000001",
        "start": 498,
        "end": 508,
        "excerpt": "retrieval.",
    }
    stats = coverage._score(abstract, "retrieval", "en", "ART000000001", [row])
    assert stats["first_crosses_cut"] == 1 and stats["wins"] == 1
    assert stats["v2_invalid_locator"] == 0
    assert (
        coverage._score(abstract, "retrieval", "en", "ART000000001", [{**row, "start": 499}])[
            "v2_invalid_locator"
        ]
        == 1
    )
    assert coverage._score(abstract, "retrieval", "en", "ART000000002", [row])["v2_invalid_locator"] == 1


def test_korean_substrings_and_particle_matches_remain_separate():
    assert coverage._score("고밀도검색기입니다.", "밀도검색", "ko", "id", [])["full_hit"] == 1
    assert coverage._score("고밀도검색기입니다.", "밀도검색", "ko", "id", [])["standalone_or_particle_hit"] == 0
    assert (
        coverage._score("밀도검색을 연구했다.", "밀도검색", "ko", "id", [])["standalone_or_particle_hit"] == 1
    )


def test_no_data_or_missing_index_do_not_report_a_success(tmp_path):
    with pytest.raises(sqlite3.Error):
        coverage.audit(tmp_path / "absent.db", 10)
    assert not (tmp_path / "absent.db").exists()
    with pytest.raises(ValueError):
        coverage.audit(tmp_path / "absent.db", 0)
    assert coverage._timing([]) == {"n": 0, "p95_ms": None}
    assert coverage._timing(list(range(1_000_000, 20_000_001, 1_000_000)))["p95_ms"] == 19
