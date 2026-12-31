from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.audit_conversation_evidence import audit_conversations, load_conversations


def paper(title: str, abstract: str = "") -> dict[str, object]:
    return {"title": title, "authors": [], "abstract": abstract}


def test_audit_counts_only_explicit_evidence_relationships() -> None:
    conversation = {
        "turns": [
            {"role": "user", "content": "두 논문을 찾아줘"},
            {
                "role": "assistant",
                "content": "근거 [1], 범위 밖 [3]. `코드 [2]`, [4](https://example.com), ![5](image), \\[2]는 제외합니다. [B1]",
                "intent": "search",
                "blocks": [
                    {"type": "search_results", "papers": [paper("A", "근거"), paper("B")]},
                    {"type": "bookmark_refs", "bookmarks": [{"id": "private-looking", "title": "숨김"}]},
                ],
            },
            {"role": "user", "content": "1번부터 2번까지 비교해줘"},
            {
                "role": "assistant",
                "content": "1번만 근거로 답합니다 [1]. [B2]",
                "intent": "answer",
                "blocks": [{"type": "bookmark_refs", "bookmarks": [{"id": "x"}]}],
            },
            {"role": "assistant", "content": "실패 답 [2]", "status": "error", "blocks": []},
            {"role": "assistant", "content": "중단됨", "status": "done", "blocks": []},
            {"role": "user", "content": "2번 논문을 딥리뷰해줘"},
            {"role": "assistant", "content": "2번 논문 리뷰를 시작합니다.", "intent": "review", "blocks": []},
        ]
    }

    result = audit_conversations([conversation])

    assert result["scope"] == {
        "semantic_correctness_evaluated": False,
        "raw_conversation_data_included": False,
        "unit": "citation identifier occurrence",
    }
    assert result["metrics"] == {
        "conversation_count": 1,
        "assistant_answer_count": 3,
        "numeric_citation_identifier_count": 3,
        "numeric_citation_identifier_in_range_count": 2,
        "bookmark_citation_identifier_count": 2,
        "bookmark_citation_identifier_valid_count": 1,
        "review_citation_identifier_count": 0,
        "review_citation_identifier_valid_count": 0,
        "page_citation_identifier_count": 0,
        "page_citation_identifier_in_range_count": 0,
        "mixed_comparison_count": 0,
        "mixed_comparison_with_all_sources_cited_count": 0,
        "whole_result_answer_count": 0,
        "whole_result_answer_with_all_ranks_supplied_count": 0,
        "answers_with_source_evidence_count": 2,
        "answers_with_any_valid_citation_count": 2,
        "valid_numeric_citation_identifier_count": 2,
        "valid_numeric_citation_with_abstract_or_summary_count": 2,
        "explicit_numbered_question_identifier_count": 2,
        "explicit_numbered_question_identifier_cited_count": 1,
    }
    assert result["rates"] == {
        "numeric_citation_identifiers_in_range": {"count": 2, "denominator": 3, "ratio": 0.666667},
        "bookmark_citation_identifiers_valid": {"count": 1, "denominator": 2, "ratio": 0.5},
        "review_citation_identifiers_valid": {"count": 0, "denominator": 0, "ratio": None},
        "page_citation_identifiers_in_range": {"count": 0, "denominator": 0, "ratio": None},
        "mixed_comparisons_with_all_sources_cited": {"count": 0, "denominator": 0, "ratio": None},
        "whole_result_answers_with_all_ranks_supplied": {"count": 0, "denominator": 0, "ratio": None},
        "evidence_answers_with_valid_citations": {"count": 2, "denominator": 2, "ratio": 1.0},
        "valid_numeric_citations_with_abstract_or_summary": {"count": 2, "denominator": 2, "ratio": 1.0},
        "explicit_numbered_question_identifiers_cited": {"count": 1, "denominator": 2, "ratio": 0.5},
    }


def test_bookmark_citations_are_valid_only_against_the_same_turn() -> None:
    conversation = {"turns": [
        {"role": "assistant", "content": "첫 답 [B1]", "blocks": [
            {"type": "bookmark_refs", "bookmarks": [{"id": "one"}]},
        ]},
        {"role": "assistant", "content": "다음 답 [B1]", "blocks": []},
    ]}
    metrics = audit_conversations([conversation])["metrics"]
    assert metrics["bookmark_citation_identifier_count"] == 2
    assert metrics["bookmark_citation_identifier_valid_count"] == 1


def test_mixed_and_whole_scope_metrics_grade_answer_inputs_and_citations_without_content():
    scope = {"type": "evidence_scope", "scope": "selection", "paper_indices": [2]}
    review = {"type": "review_ref", "session_id": "secret"}
    document = {"type": "document_ref", "id": "secret", "read_pages": 2, "partial_page": 3}
    turns = [
        {"role": "assistant", "intent": "search", "content": "검색", "blocks": [
            {"type": "search_results", "papers": [paper("A", "초록"), paper("B", "초록")]},
        ]},
        {"role": "assistant", "intent": "answer_from_review", "content": "근거 [R1] [2]", "blocks": [review, scope]},
        {"role": "assistant", "intent": "answer_from_review", "content": "틀림 [R2] [2]", "blocks": [review, scope]},
        {"role": "assistant", "intent": "answer_from_document", "content": "본문 [P3] [2]", "blocks": [document, scope]},
        {"role": "assistant", "intent": "answer_from_document", "content": "범위 밖 [P4] [2]", "blocks": [document, scope]},
        {"role": "assistant", "intent": "answer", "content": "일부", "blocks": [{**scope, "scope": "all"}]},
        {"role": "assistant", "intent": "answer", "content": "전체", "blocks": [
            {**scope, "scope": "all", "paper_indices": [1, 2]},
        ]},
    ]
    result = audit_conversations([{"turns": turns}])
    rates = result["rates"]
    assert rates["review_citation_identifiers_valid"]["ratio"] == .5
    assert rates["page_citation_identifiers_in_range"]["ratio"] == .5
    assert rates["mixed_comparisons_with_all_sources_cited"] == {"count": 2, "denominator": 4, "ratio": .5}
    assert rates["whole_result_answers_with_all_ranks_supplied"]["ratio"] == .5
    assert "secret" not in json.dumps(result)


def test_loads_a_single_object_or_list_and_rejects_raw_turn_lists(tmp_path: Path) -> None:
    one = tmp_path / "one.json"
    one.write_text(json.dumps({"turns": []}), encoding="utf-8")
    assert len(load_conversations(one)) == 1

    many = tmp_path / "many.json"
    many.write_text(json.dumps([{"turns": []}, {"turns": []}]), encoding="utf-8")
    assert len(load_conversations(many)) == 2

    invalid = tmp_path / "invalid.json"
    invalid.write_text(json.dumps([{"role": "user", "content": "raw"}]), encoding="utf-8")
    with pytest.raises(ValueError, match="conversation object"):
        load_conversations(invalid)


def test_cli_uses_public_samples_and_emits_aggregates_only() -> None:
    completed = subprocess.run(
        [sys.executable, "scripts/audit_conversation_evidence.py"],
        check=True,
        capture_output=True,
        text=True,
    )
    result = json.loads(completed.stdout)
    assert result["metrics"]["conversation_count"] >= 3
    assert result["scope"]["semantic_correctness_evaluated"] is False
    assert set(result) == {"scope", "definitions", "metrics", "rates"}
    assert "GraphRAG" not in completed.stdout
    assert "title" not in completed.stdout


def test_sqlite_snapshot_excludes_archived_failed_and_private_fields(tmp_path):
    from src.storage.conversation_db import ConversationDB
    from scripts.audit_conversation_evidence import read_snapshot

    path = tmp_path / "offline.db"
    db = ConversationDB(path)
    for archived in (False, True):
        conversation = db.create_conversation("private-account", "inc", "private-title")
        key = conversation["id"]
        db.append_turn(key, "user", "private query")
        db.append_turn(key, "assistant", "private answer [1]", intent="search", blocks=[
            {"type": "search_results", "papers": [paper("private paper", "private evidence")]}
        ])
        db.append_turn(key, "assistant", "interrupted [8]", status="error")
        if archived:
            db.archive(key, "private-account", "inc")
    before = path.read_bytes()
    result = audit_conversations(read_snapshot(path))
    assert path.read_bytes() == before
    assert result["metrics"]["conversation_count"] == 1
    assert result["metrics"]["numeric_citation_identifier_count"] == 1
    assert "private" not in json.dumps(result)
