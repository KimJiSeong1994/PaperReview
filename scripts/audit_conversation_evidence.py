#!/usr/bin/env python3
"""Audit citation structure in approved conversation fixtures without an LLM.

This tool measures only relationships that are explicit in the saved data. It
does not decide whether a cited paper semantically supports an answer.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
from collections.abc import Iterable
from contextlib import closing
from pathlib import Path
from typing import Any


DEFAULT_INPUT = Path(__file__).resolve().parents[1] / "data/samples/conversations"
_FENCED_CODE = re.compile(r"```.*?```", re.S)
_INLINE_CODE = re.compile(r"`[^`\n]*`")
_PAPER_CITATION = re.compile(r"(?<![!\\])\[(\d{1,3})\](?!\s*\()")
_BOOKMARK_CITATION = re.compile(r"(?<![!\\])\[B(\d{1,3})\](?!\s*\()", re.I)
_REVIEW_CITATION = re.compile(r"(?<![!\\])\[R(\d{1,3})\](?!\s*\()")
_PAGE_CITATION = re.compile(r"(?<![!\\])\[P(\d{1,3})\](?!\s*\()")
_NUMBERED_PAPER = re.compile(r"(?<!\d)(\d{1,3})\s*번(?!째)")
_NUMBERED_RANGE = re.compile(r"(?<!\d)(\d{1,3})\s*번?\s*(?:부터|~|-|–|에서)\s*(\d{1,3})(?!\d)\s*번?(?:\s*까지)?")

_METRIC_DEFINITIONS = {
    "numeric_citation_identifier_in_range_count": "Numeric citation occurrences whose 1-based number exists in the latest successful search.",
    "bookmark_citation_identifier_valid_count": "Bookmark citation occurrences whose number exists in the same turn's bookmark_refs block.",
    "review_citation_identifier_valid_count": "R1 citations with a review reference in the same reply.",
    "page_citation_identifier_in_range_count": "Page citations in the reported PDF range, including its partial last page.",
    "mixed_comparison_with_all_sources_cited_count": "Mixed comparisons citing the saved source and every selected search rank.",
    "whole_result_answer_with_all_ranks_supplied_count": "Whole-result replies supplied all latest search ranks, even metadata-only records.",
    "answers_with_any_valid_citation_count": "Evidence-bearing answers with at least one valid source citation.",
    "valid_numeric_citation_with_abstract_or_summary_count": "Valid numeric citation occurrences whose paper record contains an abstract or summary.",
    "explicit_numbered_question_identifier_cited_count": "Valid N번 identifiers in evidence-bearing user questions that the answer cites.",
}


def _blank_metrics() -> dict[str, int]:
    return {
        "conversation_count": 0,
        "assistant_answer_count": 0,
        "numeric_citation_identifier_count": 0,
        "numeric_citation_identifier_in_range_count": 0,
        "bookmark_citation_identifier_count": 0,
        "bookmark_citation_identifier_valid_count": 0,
        "review_citation_identifier_count": 0,
        "review_citation_identifier_valid_count": 0,
        "page_citation_identifier_count": 0,
        "page_citation_identifier_in_range_count": 0,
        "mixed_comparison_count": 0,
        "mixed_comparison_with_all_sources_cited_count": 0,
        "whole_result_answer_count": 0,
        "whole_result_answer_with_all_ranks_supplied_count": 0,
        "answers_with_source_evidence_count": 0,
        "answers_with_any_valid_citation_count": 0,
        "valid_numeric_citation_identifier_count": 0,
        "valid_numeric_citation_with_abstract_or_summary_count": 0,
        "explicit_numbered_question_identifier_count": 0,
        "explicit_numbered_question_identifier_cited_count": 0,
    }


def _without_code(text: str) -> str:
    return _INLINE_CODE.sub("", _FENCED_CODE.sub("", text or ""))


def _citation_numbers(text: str, pattern: re.Pattern[str]) -> list[int]:
    return [int(match) for match in pattern.findall(_without_code(text))]


def _explicit_paper_numbers(text: str) -> list[int]:
    without_ranges = _NUMBERED_RANGE.sub(" ", text or "")
    numbers: list[int] = []
    for start_text, end_text in _NUMBERED_RANGE.findall(text or ""):
        start, end = int(start_text), int(end_text)
        low, high = sorted((start, end))
        # A large range is much more likely to be malformed input than a paper request.
        if high - low <= 100:
            numbers.extend(range(low, high + 1))
    numbers.extend(int(value) for value in _NUMBERED_PAPER.findall(without_ranges))
    return list(dict.fromkeys(numbers))


def _block(turn: dict[str, Any], block_type: str) -> dict[str, Any] | None:
    return next((block for block in turn.get("blocks") or [] if block.get("type") == block_type), None)


def _finished_assistant(turn: dict[str, Any]) -> bool:
    if turn.get("role") != "assistant" or turn.get("status", "done") != "done":
        return False
    content = str(turn.get("content") or "").strip()
    return bool(content) and content != "중단됨" and not turn.get("stopped")


def _has_abstract(paper: dict[str, Any]) -> bool:
    return bool(str(paper.get("abstract") or paper.get("summary") or "").strip())


def _rate(count: int, denominator: int) -> dict[str, int | float | None]:
    return {
        "count": count,
        "denominator": denominator,
        "ratio": round(count / denominator, 6) if denominator else None,
    }


def audit_conversations(conversations: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Return aggregate citation-structure counts without source text."""
    metrics = _blank_metrics()
    for conversation in conversations:
        metrics["conversation_count"] += 1
        latest_papers: list[dict[str, Any]] = []
        pending_user_numbers: list[int] = []

        for turn in conversation.get("turns") or []:
            if turn.get("role") == "user" and turn.get("status", "done") == "done":
                pending_user_numbers = _explicit_paper_numbers(str(turn.get("content") or ""))
                continue
            if not _finished_assistant(turn):
                continue

            search = _block(turn, "search_results")
            if search is not None:
                latest_papers = list(search.get("papers") or [])
            bookmarks = list((_block(turn, "bookmark_refs") or {}).get("bookmarks") or [])
            review = _block(turn, "review_ref")
            document = _block(turn, "document_ref") or {}
            scope = _block(turn, "evidence_scope") or {}
            ranks = set(scope.get("paper_indices") or [])
            text = str(turn.get("content") or "")
            numeric = _citation_numbers(text, _PAPER_CITATION)
            bookmark_numbers = _citation_numbers(text, _BOOKMARK_CITATION)
            review_numbers = _citation_numbers(text, _REVIEW_CITATION)
            page_numbers = _citation_numbers(text, _PAGE_CITATION) if document else []
            valid_reviews = [n for n in review_numbers if n == 1 and review]
            read = document.get("read_pages") or 0
            valid_pages = [n for n in page_numbers if 1 <= n <= read or n == document.get("partial_page")]
            valid_numeric = [number for number in numeric if 1 <= number <= len(latest_papers)]
            valid_bookmarks = [number for number in bookmark_numbers if 1 <= number <= len(bookmarks)]
            valid_requested = [number for number in pending_user_numbers if 1 <= number <= len(latest_papers)]

            metrics["assistant_answer_count"] += 1
            metrics["numeric_citation_identifier_count"] += len(numeric)
            metrics["numeric_citation_identifier_in_range_count"] += len(valid_numeric)
            metrics["bookmark_citation_identifier_count"] += len(bookmark_numbers)
            metrics["bookmark_citation_identifier_valid_count"] += len(valid_bookmarks)
            metrics["review_citation_identifier_count"] += len(review_numbers)
            metrics["review_citation_identifier_valid_count"] += len(valid_reviews)
            metrics["page_citation_identifier_count"] += len(page_numbers)
            metrics["page_citation_identifier_in_range_count"] += len(valid_pages)
            metrics["valid_numeric_citation_identifier_count"] += len(valid_numeric)
            metrics["valid_numeric_citation_with_abstract_or_summary_count"] += sum(
                _has_abstract(latest_papers[number - 1]) for number in valid_numeric
            )

            intent = turn.get("intent")
            saved_answer = {
                "answer_from_bookmarks": (bookmarks, valid_bookmarks),
                "answer_from_review": (review, valid_reviews),
                "answer_from_document": (document, valid_pages),
            }.get(intent)
            available, valid = [], []
            if saved_answer:
                available, valid = saved_answer
                if scope.get("scope") == "selection" and ranks:
                    metrics["mixed_comparison_count"] += 1
                    cited = ranks.intersection(valid_numeric)
                    metrics["mixed_comparison_with_all_sources_cited_count"] += int(bool(valid) and cited == ranks)
                    valid = valid or cited
            elif intent == "answer" or (intent == "search" and search):
                available, valid = latest_papers, valid_numeric
                if scope.get("scope") == "all":
                    metrics["whole_result_answer_count"] += 1
                    metrics["whole_result_answer_with_all_ranks_supplied_count"] += int(
                        bool(latest_papers) and ranks == set(range(1, len(latest_papers) + 1))
                    )
            if available:
                metrics["answers_with_source_evidence_count"] += 1
                metrics["answers_with_any_valid_citation_count"] += int(bool(valid))

            if intent == "answer":
                metrics["explicit_numbered_question_identifier_count"] += len(valid_requested)
                cited_numbers = set(valid_numeric)
                metrics["explicit_numbered_question_identifier_cited_count"] += sum(
                    number in cited_numbers for number in valid_requested
                )
            pending_user_numbers = []

    rates = {
        "numeric_citation_identifiers_in_range": _rate(
            metrics["numeric_citation_identifier_in_range_count"],
            metrics["numeric_citation_identifier_count"],
        ),
        "bookmark_citation_identifiers_valid": _rate(
            metrics["bookmark_citation_identifier_valid_count"],
            metrics["bookmark_citation_identifier_count"],
        ),
        "review_citation_identifiers_valid": _rate(
            metrics["review_citation_identifier_valid_count"], metrics["review_citation_identifier_count"],
        ),
        "page_citation_identifiers_in_range": _rate(
            metrics["page_citation_identifier_in_range_count"], metrics["page_citation_identifier_count"],
        ),
        "mixed_comparisons_with_all_sources_cited": _rate(
            metrics["mixed_comparison_with_all_sources_cited_count"], metrics["mixed_comparison_count"],
        ),
        "whole_result_answers_with_all_ranks_supplied": _rate(
            metrics["whole_result_answer_with_all_ranks_supplied_count"], metrics["whole_result_answer_count"],
        ),
        "evidence_answers_with_valid_citations": _rate(
            metrics["answers_with_any_valid_citation_count"],
            metrics["answers_with_source_evidence_count"],
        ),
        "valid_numeric_citations_with_abstract_or_summary": _rate(
            metrics["valid_numeric_citation_with_abstract_or_summary_count"],
            metrics["valid_numeric_citation_identifier_count"],
        ),
        "explicit_numbered_question_identifiers_cited": _rate(
            metrics["explicit_numbered_question_identifier_cited_count"],
            metrics["explicit_numbered_question_identifier_count"],
        ),
    }
    return {
        "scope": {
            "semantic_correctness_evaluated": False,
            "raw_conversation_data_included": False,
            "unit": "citation identifier occurrence",
        },
        "definitions": _METRIC_DEFINITIONS,
        "metrics": metrics,
        "rates": rates,
    }


def load_conversations(path: Path) -> list[dict[str, Any]]:
    """Load one conversation, a list, or every JSON fixture in a directory."""
    paths = sorted(path.glob("*.json")) if path.is_dir() else [path]
    if not paths:
        raise ValueError("No JSON conversation fixtures were found")
    conversations: list[dict[str, Any]] = []
    for fixture in paths:
        payload = json.loads(fixture.read_text(encoding="utf-8"))
        items = payload if isinstance(payload, list) else [payload]
        if not all(isinstance(item, dict) and isinstance(item.get("turns"), list) for item in items):
            raise ValueError("Each fixture must be a conversation object, or a list of them, with turns")
        conversations.extend(items)
    return conversations


def read_snapshot(path: Path) -> Iterable[dict[str, Any]]:
    """Aggregate an authorized local snapshot in memory. Never export rows or identities."""
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only = ON")
        for (key,) in db.execute("SELECT id FROM conversations WHERE archived = 0"):
            rows = db.execute(
                "SELECT role, intent, content, blocks_json FROM turns "
                "WHERE conversation_id = ? AND status = 'done' ORDER BY seq", (key,),
            )
            yield {"turns": [
                {"role": role, "intent": intent, "content": text, "blocks": json.loads(blocks or "[]")}
                for role, intent, text, blocks in rows
            ]}


def main() -> int:
    parser = argparse.ArgumentParser(description="Aggregate citation structure in approved conversation fixtures")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("path", nargs="?", type=Path)
    source.add_argument("--sqlite", type=Path, help="Read-only local conversation snapshot, aggregate output only")
    parser.add_argument("--pretty", action="store_true")
    args = parser.parse_args()
    result = audit_conversations(read_snapshot(args.sqlite) if args.sqlite else load_conversations(args.path or DEFAULT_INPUT))
    print(json.dumps(result, ensure_ascii=False, indent=2 if args.pretty else None, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
