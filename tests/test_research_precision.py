"""An opt-in tie break may move only a close second with additional Korean evidence."""
import pytest

from app.assistant.research_precision import precision_order


def test_promotes_a_close_runner_up_with_contrastive_evidence_without_mutation():
    texts = ["프로젝트 색인", "정부 예산 집행", "색인 추출", "예산 검토"]
    scores = {1: 0.898, 0: 0.9, 2: 0.897, 3: 0.896}
    original = scores.copy()
    assert precision_order("예산 집행은?", texts, scores) == [1, 0, 2, 3]
    assert scores == original


@pytest.mark.parametrize("query", ["", "keywords only", "한 글", "300ms 30%", "a.b 100"])
def test_no_korean_evidence_preserves_id_ties_and_sparse_membership(query):
    assert precision_order(query, ["가", "나", "다"], {2: 0.8, 0: 0.8}) == [0, 2]


def test_never_promotes_third_or_changes_a_clear_margin():
    texts = ["문헌 조사", "음성 인식", "희소 검색"]
    assert precision_order("희소 검색", texts, {0: 1, 1: .999, 2: .998}) == [0, 1, 2]
    assert precision_order("음성 인식", texts, {0: .9, 1: .89, 2: .8}) == [0, 1, 2]
    assert precision_order("희소 검색", texts, {}) == []
    assert precision_order("희소 검색", texts, {1: .9}) == [1]


def test_shared_overlap_without_unique_support_and_repetitions_do_not_break_ties():
    texts = ["문헌", "음성 인식 음성 인식", "음성 인식"]
    assert precision_order("음성 인식", texts, {0: .9, 1: .899, 2: .8}) == [0, 1, 2]
    # Two shared fragments for the incumbent outweigh repeated mentions of one rare fragment.
    assert precision_order("음성 인식 문헌", texts, {0: .899, 1: .9, 2: .8}) == [1, 0, 2]


def test_evidence_uses_only_first_ten_and_normalizes_decomposed_hangul():
    import unicodedata

    texts = ["기준"] + ["파도"] + ["옆"] * 8 + ["파도"]
    scores = {i: 0.9 - i / 1000 for i in range(len(texts))}
    result = precision_order(unicodedata.normalize("NFD", "파도"), texts, scores)
    assert result == [1, 0, *range(2, 11)]


def test_exploratory_counts_keep_incumbent_adoption_independent():
    from app.assistant.research_discovery import discovery_summary

    rows = [{"near_tie_swap": swap,
             "ranking": {p: {"rank": rank, "relevant_rank": rank}
                         for p in ("lexical", "incumbent5", "incumbent", "hybrid")}}
            for rank, swap in [(2, True), (1, True), (None, True), (2, False), (2, True)]]
    out = discovery_summary(rows, 5, 0)
    assert out["paths"]["hybrid"]["top1"] == 1
    assert out["near_ties"] == {"version": "ko-bigram-v1", "swaps": 4, "wins": 2, "losses": 1, "top1": 2}
    assert out["paired"]["delta_pp"] == 0
