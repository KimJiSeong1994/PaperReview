"""Contract tests for local dense expansion. No downloads, credentials, query IDs or gold labels."""
from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import Mock

import pytest

from app.assistant import research_retrieval as retrieval
from app.assistant.research_retrieval import RetrievalEngine


DOCS = [
    ("a", "geometric classification schemes"),
    ("b", "dynamic word embedding"),
    ("c", "clinical notes on language"),
    ("d", "sensor prediction over time"),
    ("e", "language models trained on text"),
    ("f", "sentiment classification over time"),
    ("g", "human evaluation of language"),
    ("h", "공간 정보를 활용한 새로운 예측 방식"),
]


@pytest.fixture
def fake(monkeypatch):
    monkeypatch.setattr(retrieval, "_snapshot", lambda name=None: Path("f" * 40))
    model = Mock()
    model.score_all.return_value = [0.73, 0.69, 0.71, 0.63, 0.75, 0.80, 0.68, 0.99]
    monkeypatch.setattr(retrieval, "_LocalReranker", lambda *_: model)
    return model


def test_hybrid_recovers_a_semantic_hit_outside_shortlist_with_one_inference(fake):
    engine = RetrievalEngine(DOCS[::-1], mode="hybrid", top_k=3, threshold="0.5")
    fake.index.assert_called_once_with(tuple(text for _, text in DOCS))
    assert engine.candidate("language classification", "0.5") == "h"
    fake.score_all.assert_called_once_with("language classification", len(DOCS))
    assert "h" not in engine.rerank_only_ranking_ids
    assert "h" not in engine.rerank_only_top5_ids
    assert len(engine.rerank_only_ranking_ids) == 3
    assert len(engine.rerank_only_top5_ids) == 5
    assert engine.candidate_ranking_ids == engine.shortlist_ids
    assert len(set(engine.candidate_ranking_ids)) == 3
    assert engine.reranked
    assert "h" not in engine.lexical_ids
    engine.close()
    fake.close.assert_called_once()


def test_recomputes_prior_ranking_for_each_requested_scope(fake):
    engines = [RetrievalEngine(DOCS, mode=m, top_k=k, threshold="0")
               for m, k in [("e5", 5), ("e5", 8), ("hybrid", 8)]]
    q = "time classification language prediction notes dynamic"
    for engine in engines:
        assert engine.candidate(q, "0") == engine.candidate_ranking_ids[0]
    assert engines[2].rerank_only_top5_ids == engines[0].candidate_ranking_ids
    assert engines[2].rerank_only_ranking_ids == engines[1].candidate_ranking_ids
    assert fake.score_all.call_count == 3


def test_routing_off_uses_only_the_first_lexical_result_and_clears_history(fake):
    engine = RetrievalEngine(DOCS, mode="hybrid", top_k=8, threshold="1")
    assert engine.candidate("의미 기반 질문", "1") == "h"
    assert engine.candidate("language", "0") == engine.baseline("language")
    assert len(engine.lexical_ids) > 1
    assert engine.candidate_ranking_ids == engine.shortlist_ids == engine.lexical_ids[:1]
    assert engine.rerank_only_top5_ids == engine.rerank_only_ranking_ids == engine.shortlist_ids
    assert engine.candidate("없는질문", "0") is None
    assert engine.shortlist_ids == engine.candidate_ranking_ids == engine.rerank_only_top5_ids == ()
    assert not engine.reranked
    assert fake.score_all.call_count == 1


def test_flat_or_nonpositive_semantic_scores_alone_do_not_fabricate_candidates(fake):
    engine = RetrievalEngine(DOCS, mode="hybrid", top_k=3, threshold="0")
    for values in ([0.0] * 8, [0.8] * 8, [-0.05 * i for i in range(8)]):
        fake.score_all.return_value = values
        assert engine.candidate("쌍둥이별", "1") is None
        assert engine.candidate_ranking_ids == ()
        assert not engine.reranked


def test_exact_research_identifier_beats_a_small_semantic_margin(fake):
    docs = [("a", "Graph-X2: Multi-hop routing"), ("b", "Graph-X20: Multi-hop routing"),
            ("c", "Lightweight graph retrieval")]
    fake.score_all.return_value = [0.86, 0.88, 0.874]
    for order in (docs, docs[::-1]):
        e = RetrievalEngine(order, mode="hybrid", threshold="0", top_k=3)
        assert e.candidate("Graph-X2에서 멀티 홉을 처리하는 연구", "1") == "a"
        assert e.candidate("Graph-X20의 연구", "1") == "b"


@pytest.mark.parametrize("mode", ["e5", "hybrid", "tfidf"])
def test_ranking_uses_deterministic_order_and_existing_top_one(mode, fake):
    fake.score_all.return_value = [0.8, 0.8, 0.8]
    docs = [("z", "차량 관리"), ("a", "차량 도로"), ("m", "city routing")]
    observed = []
    for ordering in (docs, docs[::-1]):
        engine = RetrievalEngine(ordering, mode=mode, top_k=2, threshold="0")
        assert engine.candidate("차량", "0") == engine.candidate_ranking_ids[0]
        assert set(engine.candidate_ranking_ids) == set(engine.shortlist_ids)
        observed.append(engine.candidate_ranking_ids)
    assert observed[0] == observed[1]
    if mode == "tfidf":
        fake.score_all.assert_not_called()


def test_external_callback_never_receives_unmatched_extra_documents():
    rerank = Mock(return_value=0)
    engine = RetrievalEngine(DOCS, mode="embedding", top_k=4, threshold="0", rerank=rerank)
    engine.candidate("geometric", "0")
    rerank.assert_called_once_with("geometric", [DOCS[0][1]])
    assert engine.candidate_ranking_ids is None


@pytest.mark.parametrize("response", [
    "[0.7]", "[0.9, 0.9, 0.9]", "[0.7, true]", "[0.7, null]", "[0.5, 1.2]",
    "[-2.0, 0.7]", "[0.5, NaN]", "[0.5, Infinity]", "123", '"private-output"',
])
def test_invalid_dense_responses_close_the_worker_without_echoing_data(monkeypatch, response):
    model = retrieval._LocalReranker.__new__(retrieval._LocalReranker)
    monkeypatch.setattr(model, "_exchange", Mock(return_value=json.loads(response)))
    close = Mock()
    monkeypatch.setattr(model, "close", close)
    with pytest.raises(RuntimeError) as exc:
        model.score_all("private-question", 2)
    close.assert_called_once()
    assert "private" not in str(exc.value)


def test_isolated_full_matrix_exchange_is_bounded_and_does_not_repeat_texts(monkeypatch, tmp_path):
    worker = tmp_path / 'scores.py'
    worker.write_text("""import json, sys
print(json.dumps(sys.argv[-1]))
op, docs = json.loads(sys.stdin.readline())
assert op is None and docs == ['document ' + str(i) for i in range(100)]
print(len(docs))
query, args = json.loads(sys.stdin.readline())
assert query == 'related query' and args is None
print(json.dumps([0.6000000000001 + i * .003 for i in range(100)]))
""")
    monkeypatch.setattr(retrieval, "_snapshot", lambda name: tmp_path / ("a" * 40))
    monkeypatch.setattr(retrieval, "_WORKER", worker)
    docs = [(f"private-{i:03d}", f"document {i}") for i in range(100)]
    engine = RetrievalEngine(docs[::-1], mode="hybrid", top_k=10, threshold="0")
    try:
        assert engine.candidate("related query", "1") == "private-099"
        assert len(engine.candidate_ranking_ids) == 10
    finally:
        engine.close()


def test_dense_matrix_is_reused_without_text_or_document_id_cache(monkeypatch):
    import sys
    from types import SimpleNamespace

    import numpy as np

    from app.assistant.minilm_worker import _Multilingual

    # The backend test process must not load the native model stack.
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(
        cat=lambda parts, dim: np.concatenate(parts, axis=dim),
    ))

    model = _Multilingual.__new__(_Multilingual)
    model.matrix = None
    encode = Mock(side_effect=[np.eye(2), np.array([[0., 1.]]), np.array([[1., 0.]])])
    monkeypatch.setattr(model, "_encode", encode)
    assert model.index(["첫 논문", "둘째 논문"]) == 2
    assert model.score_all("관련 연구") == [0.0, 1.0]
    assert model.score_all("다른 연구") == [1.0, 0.0]
    assert [entry.args[0] for entry in encode.call_args_list] == [
        ["passage: 첫 논문", "passage: 둘째 논문"], ["query: 관련 연구"], ["query: 다른 연구"],
    ]
    assert not hasattr(model, "vectors")
