"""Paired retrieval tests use no external services or model downloads."""
import csv
import io
import json
import time
from unittest.mock import Mock

import pytest

from app.assistant import research_retrieval as retrieval
from app.assistant.research_replay import MAX_FILE_BYTES
from app.assistant.research_retrieval import RetrievalEngine, model_version, prepare_inputs


DOCS = [("d2", "Paris is the capital of France."), ("d1", "Ice is the solid state of water.")]
QUERIES = [
    {"query_id": " q1 ", "query": "France capital", "expected_id": " d2 ", "route_score": "0.5"},
    {"query_id": "q2", "query": "Solid water", "expected_id": "d1", "route_score": 0},
]


def _docs():
    return [{"doc_id": key, "text": text} for key, text in DOCS]


def _csv(rows):
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    return "\ufeff" + stream.getvalue()


@pytest.mark.parametrize("corpus", [_csv, json.dumps])
@pytest.mark.parametrize("queries", [_csv, json.dumps])
def test_preserve_original_text_but_trim_evidence_ids_and_score(corpus, queries):
    docs = _docs()
    docs[0]["text"] = '  First "line",\n두 번째 줄  '
    docs[0]["doc_id"] = " d2 "
    assert prepare_inputs(corpus(docs), queries(QUERIES)) == (
        [("d2", 'First "line",\n두 번째 줄'), DOCS[1]],
        [("q1", "France capital", "d2", "0.5"), ("q2", "Solid water", "d1", "0")],
    )


@pytest.mark.parametrize("which, changes", [
    ("docs", {"doc_id": "  d1"}), ("docs", {"doc_id": ""}),
    ("docs", {"doc_id": 1}), ("docs", {"doc_id": "a" * 129}),
    ("docs", {"text": "  ICE  is the SOLID\nstate of water. "}),
    ("docs", {"text": " \t "}), ("docs", {"text": "x" * 2001}),
    ("docs", {"text": "!"}), ("docs", {"text": "private\x00secret"}),
    ("docs", {"text": "private\udfff"}), ("docs", {"text": 123}),
    ("docs", {"unexpected": "private"}), ("docs", {"text": "hidden\u202econtrol"}),
    ("queries", {"query_id": "q2 "}), ("queries", {"query_id": " "}),
    ("queries", {"query_id": 1}), ("queries", {"query": "Ｓｏｌｉｄ  water"}),
    ("queries", {"query": "x" * 301}), ("queries", {"query": " "}),
    ("queries", {"query": "private\ud800"}), ("queries", {"query": 123}),
    ("queries", {"query": "\ufeff\x00"}), ("queries", {"expected_id": "private-no-doc"}),
    ("queries", {"expected_id": 1}), ("queries", {"expected_id": ""}),
    ("queries", {"model": "https://private-server.example/"}),
])
def test_reject_unaddressable_or_ambiguous_inputs_without_echo(which, changes):
    docs, queries = _docs(), [dict(row) for row in QUERIES]
    rows = docs if which == "docs" else queries
    rows[0].update(changes)
    with pytest.raises(ValueError) as error:
        prepare_inputs(json.dumps(docs), json.dumps(queries))
    assert "private" not in str(error.value)


@pytest.mark.parametrize("value", [None, True, False, {}, [], -1, 2, "-0", "0.9999999999999", "0.5 ",
                                    "1.000000000001", "1e-2", "NaN", "inf", "1,000", ""])
def test_no_uncontrolled_route_choices(value):
    with pytest.raises(ValueError):
        prepare_inputs(json.dumps(_docs()), json.dumps([{**QUERIES[0], "route_score": value}, QUERIES[1]]))


@pytest.mark.parametrize("bad", [
    '["private"]', '{"private":"value"}', 'not,csv\nprivate',
    "doc_id,text,text\nx,private,private", '[{"text":"private","text":"x","doc_id":"x"}]',
    "doc_id,text\na,\"private", '\ud800', "private" + "한" * (MAX_FILE_BYTES // 3),
    "doc_id,text\nprivate,one", "", "[]",
])
def test_invalid_file_containers_reject_either_side(bad):
    for args in [(bad, json.dumps(QUERIES)), (json.dumps(_docs()), bad)]:
        with pytest.raises(ValueError) as error:
            prepare_inputs(*args)
        assert "private" not in str(error.value)


def test_file_and_row_caps_are_inclusive():
    queries = [{"query_id": str(i), "query": f"{i:03}" + "한" * 297, "expected_id": str(i),
                "route_score": "1.000000000000"} for i in range(101)]
    docs = [{"doc_id": str(i), "text": f"{i:03}" + "한" * 1997} for i in range(101)]
    corpus = _csv(docs[:100])
    captured = prepare_inputs(corpus, _csv(queries[:100]))
    assert len(captured[0]) == len(captured[1]) == 100
    with pytest.raises(ValueError, match="100"):
        prepare_inputs(_csv(docs), _csv(queries[:100]))
    with pytest.raises(ValueError, match="100"):
        prepare_inputs(corpus, _csv(queries))


@pytest.mark.parametrize("docs", [DOCS, DOCS[::-1]])
def test_character_reranker_recovers_incomplete_tokens_when_routed(docs):
    engine = RetrievalEngine(docs, mode="tfidf", top_k=2, threshold="0.5")
    assert engine.model_version == model_version("tfidf")
    assert engine.baseline("capital of France") == "d2"
    assert engine.baseline("solid water") == "d1"
    assert engine.baseline("pari") is None
    assert engine.candidate("pari", "0.499999999999") is None
    assert engine.candidate("pari", "0.5") == "d2"
    assert engine.candidate("zzz", "1") is None


def test_document_order_does_not_resolve_lexical_ties():
    docs = [("z", "차량 관리"), ("a", "차량 도로")]
    for ordering in (docs, docs[::-1]):
        engine = RetrievalEngine(ordering, mode="tfidf", top_k=2, threshold="1")
        assert engine.baseline("차량") == engine.candidate("차량", "0.2") == "a"


def test_remote_callback_receives_only_bm25_shortlist_and_query_at_boundary():
    callback = Mock(return_value=1)
    docs = [("z", "capital cities"), ("a", "food capital industry"), ("b", "mammals")]
    engine = RetrievalEngine(docs, mode="embedding", top_k=2, threshold="0.000000000001", rerank=callback)
    assert engine.model_version == model_version("embedding")
    assert engine.baseline("capital") == engine.candidate("capital", "0") == "z"
    callback.assert_not_called()
    assert engine.candidate("capital", "0.000000000001") == "a"
    callback.assert_called_once_with("capital", ["capital cities", "food capital industry"])


def test_remote_rerank_excludes_zero_overlaps():
    callback = Mock(return_value=0)
    engine = RetrievalEngine(DOCS, mode="embedding", top_k=2, threshold="0", rerank=callback)
    assert engine.candidate("unrelated", "1") is None
    callback.assert_not_called()
    assert engine.candidate("Paris", "1") == "d2"
    callback.assert_called_once_with("Paris", [DOCS[0][1]])
    engine.close()


@pytest.mark.parametrize("result", [-1, 2, None, True, False, "1", 1.0])
def test_invalid_provider_rank_is_not_a_score(result):
    engine = RetrievalEngine(DOCS, mode="embedding", top_k=2, threshold="0", rerank=Mock(return_value=result))
    with pytest.raises(ValueError, match="임베딩"):
        engine.candidate("Ice", "0")


@pytest.mark.parametrize("config", [
    {"mode": "https://private-model.example"}, {"mode": "embedding"},
    {"top_k": -1}, {"top_k": 0}, {"top_k": 101}, {"top_k": True},
    {"threshold": "1.1"}, {"threshold": "nan"}, {"threshold": "0.0000000000001"},
])
def test_engine_rejects_unapproved_configuration(config):
    with pytest.raises(ValueError) as error:
        RetrievalEngine(DOCS, **{"mode": "tfidf", "top_k": 2, "threshold": "0", **config})
    assert "private" not in str(error.value)


def test_missing_model_never_triggers_download(monkeypatch):
    monkeypatch.setattr(retrieval, "_snapshot", lambda: None)
    assert not retrieval.minilm_available()
    with pytest.raises(ValueError, match="준비"):
        RetrievalEngine(DOCS, mode="minilm", top_k=2, threshold="1")


def _worker(monkeypatch, tmp_path, body):
    script = tmp_path / "local_worker.py"
    script.write_text("import os, sys, time, json\n" + body)
    monkeypatch.setattr(retrieval, "_WORKER", script)
    monkeypatch.setattr(retrieval, "_snapshot", lambda: tmp_path / ("a" * 40))


def test_private_cpu_worker_reuses_one_process_and_never_receives_ids(monkeypatch, tmp_path):
    monkeypatch.setenv("PRIVATE_TEST_TOKEN", "secret")
    _worker(monkeypatch, tmp_path, """
assert 'PRIVATE_TEST_TOKEN' not in os.environ
assert sys.flags.isolated and os.environ['HF_HUB_OFFLINE']=='1' and os.environ['OMP_NUM_THREADS']=='1'
assert os.environ['TOKENIZERS_PARALLELISM']=='false' and os.environ['CUDA_VISIBLE_DEVICES']==''
print(json.dumps(sys.argv[-1]))
for i, line in enumerate(sys.stdin):
    question,texts=json.loads(line)
    assert question == 'Paris' and texts == ['Paris is the capital of France.', 'Ice is the solid state of water.']
    print(json.dumps(1-i))
""")
    engine = RetrievalEngine(DOCS, mode="minilm", top_k=2, threshold="0.5")
    proc = engine._model.process
    try:
        assert engine.model_version.endswith("@" + "a"*40)
        assert engine.candidate("Paris", "0.49") == "d2"
        assert engine.candidate("Paris", "1") == "d1"
        assert engine.candidate("Paris", "1") == "d2"
        assert proc.poll() is None
    finally:
        engine.close()
        engine.close()
    assert proc.poll() is not None and proc.stdout.closed and proc.stdin.closed


@pytest.mark.parametrize("code", [
    "os._exit(139)", "print('private-secret')", "print('42')", "print('false')",
    "print('1' * 512)", "print('null')",
])
def test_broken_worker_is_reaped_without_leaking_responses(monkeypatch, tmp_path, code):
    _worker(monkeypatch, tmp_path, "print(json.dumps(sys.argv[-1]))\nsys.stdin.readline()\n" + code)
    engine = RetrievalEngine(DOCS, mode="minilm", top_k=2, threshold="0")
    proc = engine._model.process
    with pytest.raises(RuntimeError) as error:
        engine.candidate("private-query", "1")
    assert "private" not in str(error.value)
    assert proc.poll() is not None and proc.stdout.closed and proc.stdin.closed
    engine.close()


def test_wrong_model_or_hung_startup_fails_before_scoring(monkeypatch, tmp_path):
    _worker(monkeypatch, tmp_path, "print(json.dumps('wrong revision'))")
    with pytest.raises(RuntimeError):
        RetrievalEngine(DOCS, mode="minilm", top_k=2, threshold="0")
    _worker(monkeypatch, tmp_path, "time.sleep(15)")
    with pytest.raises(RuntimeError):
        RetrievalEngine(DOCS, mode="minilm", top_k=2, threshold="0", deadline=time.time()+0.2)


def test_expired_inference_deadline_kills_unresponsive_worker(monkeypatch, tmp_path):
    _worker(monkeypatch, tmp_path, "print(json.dumps(sys.argv[-1]))\ntime.sleep(15)")
    engine = RetrievalEngine(DOCS, mode="minilm", top_k=2, threshold="0")
    proc = engine._model.process
    engine._model.deadline = time.time() + 0.1
    with pytest.raises(RuntimeError):
        engine.candidate("private", "1")
    assert proc.poll() is not None


def test_worker_rejects_untrusted_snapshot_paths(tmp_path):
    from app.assistant.minilm_worker import _checked_snapshot

    version = "a" * 40
    folder = tmp_path / "models--cross-encoder--ms-marco-MiniLM-L-6-v2" / "snapshots" / version
    folder.mkdir(parents=True)
    for name in ("config.json", "tokenizer.json", "tokenizer_config.json"):
        (folder / name).touch()
    asset = folder / "model.safetensors"
    elsewhere = tmp_path / "other-model"
    elsewhere.touch()
    asset.symlink_to(elsewhere)
    with pytest.raises(ValueError):
        _checked_snapshot(str(folder), version)
    asset.unlink()
    asset.touch()
    assert _checked_snapshot(str(folder), version) == folder.resolve()
    with pytest.raises(ValueError):
        _checked_snapshot(str(folder), "b" * 40)


def test_worker_validates_model_output_and_preserves_tie_order():
    from app.assistant.minilm_worker import _choose

    model = Mock()
    batch = ["Paris", [DOCS[0][1], DOCS[1][1]]]
    model.predict.return_value = [1.0, 1.0]
    assert _choose(model, batch) == 0
    for scores in ([float("nan"), 1.0], [], [1]):
        model.predict.return_value = scores
        with pytest.raises(ValueError):
            _choose(model, batch)
