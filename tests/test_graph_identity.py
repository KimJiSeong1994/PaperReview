"""Offline regression tests for LightRAG paper attribution and legacy snapshots."""

from types import SimpleNamespace

import networkx as nx
import pytest

from src.light_rag import EntityExtractor, KGStorage, KnowledgeGraphBuilder, LightContextBuilder
from src.light_rag.light_response_generator import LightResponseGenerator
from src.light_rag.paper_identity import PaperSourceIndex
from src.utils.paper_utils import generate_paper_id


PAPER = {
    "title": "Evidence in Search",
    "abstract": "A detailed description of the retrieval evaluation with known source passages. " * 3,
    "doi": "https://doi.org/10.1234/Example",
    "arxiv_id": "2401.12345v2",
    "year": 2024,
}
KEY = "doi:10.1234/example"
OLD = "evidence_in_search"


def _graph(**updates):
    graph = nx.MultiDiGraph()
    graph.add_node(KEY, **{**PAPER, **updates})
    return graph


def _legacy(text=None):
    if text is None:
        text = PAPER["title"] + "\n\n" + PAPER["abstract"]
    return {"legacy": {"paper_id": OLD, "text": text, "chunk_index": 0}}


@pytest.fixture
def builder(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    return KnowledgeGraphBuilder(storage=KGStorage(str(tmp_path)), storage_dir=str(tmp_path))


def test_new_index_uses_common_ids_and_persists_edition(builder):
    extractor = EntityExtractor.__new__(EntityExtractor)
    assert extractor._get_paper_id(PAPER) == generate_paper_id(PAPER) == KEY
    builder._create_chunks([PAPER])
    builder.storage.save()
    storage = KGStorage(builder.storage_dir)
    storage.load()
    assert storage.chunk_kv[KEY + "__chunk_0"]["paper_id"] == KEY
    assert PaperSourceIndex(_graph(), storage.chunk_kv).resolve(KEY).status == "matched"
    other = _graph(arxiv_id="2401.12345v1")
    assert PaperSourceIndex(other, storage.chunk_kv).resolve(KEY).status == "conflict"


def test_long_document_chunking_finishes_at_last_chunk(builder):
    paper = {**PAPER, "abstract": "a" * 2600}
    builder._create_chunks([paper])
    chunks = builder.storage.chunk_kv
    assert len(chunks) == 3
    assert sorted(row["chunk_index"] for row in chunks.values()) == [0, 1, 2]
    assert PaperSourceIndex(_graph(abstract=paper["abstract"]), chunks).resolve(KEY).status == "matched"


def test_legacy_exact_content_is_distinct_from_title_only_and_conflict():
    assert PaperSourceIndex(None, _legacy()).resolve(OLD).status == "unresolved"
    assert PaperSourceIndex(_graph(), {}).resolve(OLD).status == "candidate"
    assert PaperSourceIndex(_graph(), _legacy(PAPER["title"])).resolve(OLD).status == "candidate"
    match = PaperSourceIndex(_graph(), _legacy()).resolve(OLD)
    assert (match.status, match.node_id, match.basis) == ("matched", KEY, "chunk_text")
    assert PaperSourceIndex(_graph(), _legacy("Different text")).resolve(OLD).status == "conflict"
    assert PaperSourceIndex(_graph(), {}).resolve("missing").status == "unresolved"


def test_title_only_direct_key_cannot_bypass_ambiguity():
    graph = _graph()
    graph.add_node(OLD, **{**PAPER, "doi": "10.9999/other"})
    assert PaperSourceIndex(graph, _legacy()).resolve(OLD).status == "ambiguous"
    assert PaperSourceIndex(graph, {}).resolve(KEY).status == "matched"
    assert PaperSourceIndex(_graph(doi="10.9999/other"), {}).resolve(KEY).status == "conflict"


def test_duplicate_sources_do_not_overwrite_an_edition(builder):
    builder._create_chunks([PAPER, {**PAPER, "arxiv_id": "2401.12345v3"}])
    assert PaperSourceIndex(_graph(), builder.storage.chunk_kv).resolve(KEY).status == "conflict"


def test_truncated_and_stale_chunks_are_not_matched(builder):
    builder._create_chunks([PAPER])
    chunks = builder.storage.chunk_kv
    chunks["extra"] = {"paper_id": KEY, "chunk_index": 2, "text": "extra"}
    assert PaperSourceIndex(_graph(), chunks).resolve(KEY).status == "conflict"


def _generator(graph, chunks, result, prompts):
    generator = LightResponseGenerator.__new__(LightResponseGenerator)
    generator.paper_graph = graph
    generator.kg = nx.Graph()
    generator.source_index = PaperSourceIndex(graph, chunks)
    generator.context_builder = LightContextBuilder()
    generator.keyword_extractor = SimpleNamespace(
        extract_keywords=lambda query: {"low_level": [], "high_level": []}
    )
    generator.retriever = SimpleNamespace(retrieve=lambda *args, **kwargs: result)
    generator._generate_llm_response = lambda context, *_: prompts.append(context) or "ok [S1]"
    return generator


def test_context_and_result_share_sources_and_drop_mixed_unresolved_descriptions():
    prompts = []
    chunks = _legacy()
    result = {
        "paper_ids": [OLD, "unknown"],
        "chunks": [*chunks.values(), {"paper_id": "unknown", "text": "bad passage"}],
        "entities": [
            {"name": "good", "source_papers": [OLD]},
            {"name": "bad entity", "source_papers": [OLD, "unknown"]},
        ],
        "relationships": [{"source": "bad relation", "source_papers": ["unknown"]}],
    }
    response = _generator(_graph(), chunks, result, prompts).generate("q")
    assert response["answer"] == "ok [S1]"
    assert "good" in prompts[0] and PAPER["title"] in prompts[0] and "bad" not in prompts[0]
    assert response["retrieval"]["source_resolution"] == {"matched": 1, "unresolved": 1}
    assert response["retrieval"]["paper_count"] == len(response["source_papers"]) == 1
    assert response["source_papers"][0]["match_basis"] == "chunk_text"
    assert response["source_papers"][0]["paper_id"] == KEY
    assert result["paper_ids"] == [OLD, "unknown"]


def test_missing_source_abstains_without_synthesis():
    prompts = []
    result = {"paper_ids": [OLD], "entities": [{"name": "uncited", "source_papers": [OLD]}]}
    response = _generator(_graph(), {}, result, prompts).generate("q")
    assert not prompts
    assert response["source_papers"] == []
    assert response["retrieval"]["source_resolution"] == {"candidate": 1}
    assert response["retrieval"]["entities"] == []


def test_mixed_editions_are_rejected_even_when_identifier_field_agrees(builder):
    builder._create_chunks([PAPER])
    graph = _graph(pdf_url="https://arxiv.org/pdf/2401.12345v3.pdf")
    assert PaperSourceIndex(graph, builder.storage.chunk_kv).resolve(KEY).status == "conflict"


def test_mismatched_retrieved_chunk_cannot_borrow_a_known_source():
    raw = {"paper_ids": [OLD], "chunks": [{**_legacy()["legacy"], "text": "unrelated"}]}
    aligned = PaperSourceIndex(_graph(), _legacy()).align(raw)
    assert not aligned["chunks"] and not aligned["paper_ids"]


def test_contributor_markers_are_stable_and_bound_to_sources(builder):
    other = {**PAPER, "title": "Another paper", "doi": "10.1234/aaa", "arxiv_id": ""}
    other_key = generate_paper_id(other)
    graph = _graph()
    graph.add_node(other_key, **other)
    builder._create_chunks([PAPER, other])
    result = {
        "paper_ids": [KEY, other_key],
        "entities": [
            {"name": "retrieval", "source_papers": [KEY, other_key]},
        ],
    }
    prompts = []
    response = _generator(graph, builder.storage.chunk_kv, result, prompts).generate("q")
    assert response["retrieval"]["entities"][0]["source_refs"] == [1, 2]
    assert [row["ref"] for row in response["source_papers"]] == [1, 2]
    assert [row["paper_id"] for row in response["source_papers"]] == [other_key, KEY]
    assert "[S1]" in prompts[0] and "[S2]" in prompts[0]
    assert "source_refs" not in result["entities"][0]


@pytest.mark.parametrize("answer", ["Uncited.", "Claim [S999].", "Claim [S1] and [S2].", "Claim [S0].", ""])
def test_invalid_citations_are_not_returned_as_an_answer(answer):
    chunks = _legacy()
    raw = {"paper_ids": [OLD], "chunks": list(chunks.values())}
    generator = _generator(_graph(), chunks, raw, [])
    generator._generate_llm_response = lambda *_: answer
    result = generator.generate("q")
    assert result["answer_status"] == "unverifiable_citations"
    assert "보류" in result["answer"]


def test_unidentified_input_cannot_be_indexed_under_a_nondeterministic_id():
    with pytest.raises(ValueError):
        EntityExtractor._get_paper_id({"title": "  "})


def test_ambiguous_source_never_appears_in_direct_lookup():
    graph = _graph()
    graph.add_node(OLD, **{**PAPER, "doi": "10.1111/other"})
    generator = _generator(graph, _legacy(), {}, [])
    assert generator._get_source_papers([OLD]) == []
    assert generator._get_source_papers([KEY])[0]["doi"] == PAPER["doi"]


@pytest.mark.parametrize("mode", ["local", "global", "hybrid", "naive", "mix"])
def test_search_modes_keep_paper_joins_after_storage_reload(builder, monkeypatch, mode):
    from src.light_rag import LightRetriever

    builder._populate_graph(
        [
            {
                "paper_id": EntityExtractor._get_paper_id(PAPER),
                "entities": [{"name": "retrieval", "type": "Method", "description": "find documents"}],
                "relationships": [{"source": "retrieval", "target": "dataset", "relationship": "uses"}],
            }
        ]
    )
    builder._create_chunks([PAPER])
    builder.storage.save()
    storage = KGStorage(builder.storage_dir)
    storage.load()
    graph = _graph()
    retriever = LightRetriever(builder.kg, graph, storage)
    monkeypatch.setattr(retriever, "_search_entities_by_keywords", lambda *_: [("retrieval", 1.0)])
    monkeypatch.setattr(
        retriever, "_search_relations_by_keywords", lambda *_: [("retrieval||dataset", 1.0)]
    )
    monkeypatch.setattr(retriever, "_get_embedding", lambda *_: [])
    monkeypatch.setattr(storage, "search_chunks", lambda *_: [(KEY + "__chunk_0", 1.0)])
    prompts = []
    generator = _generator(graph, storage.chunk_kv, {}, prompts)
    generator.retriever = retriever
    response = generator.generate("find evidence", mode=mode)
    assert response["answer_status"] == "generated"
    assert response["retrieval"]["source_resolution"] == {"matched": 1}
    assert response["source_papers"][0]["match_basis"] == "identifier"
    assert KEY == response["source_papers"][0]["paper_id"]
    assert prompts[0].count("[S1]") >= 2


def test_model_outage_is_distinct_from_missing_or_invalid_evidence(monkeypatch):
    chunks = _legacy()
    raw = {"paper_ids": [OLD], "chunks": list(chunks.values())}
    generator = _generator(_graph(), chunks, raw, [])
    del generator._generate_llm_response
    generator.llm_client = object()
    generator.llm_model = "offline"

    def unavailable(*args, **kwargs):
        raise RuntimeError("private model error [S1]")

    monkeypatch.setattr("src.light_rag.light_response_generator.create_chat_completion", unavailable)
    result = generator.generate("q")
    assert result["answer_status"] == "unavailable"
    assert "private model error" not in result["answer"]


def test_identity_audit_only_prints_aggregates(tmp_path, capsys, monkeypatch):
    import json
    import pickle
    import sys
    from scripts.audit_graph_identity import main

    graph = tmp_path / "private-graph.pkl"
    chunks = tmp_path / "private-chunks.json"
    graph.write_bytes(pickle.dumps(_graph()))
    chunks.write_text(json.dumps(_legacy()))
    monkeypatch.setattr(sys, "argv", ["audit", "--graph", str(graph), "--chunks", str(chunks)])
    main()
    output = capsys.readouterr().out
    assert "private" not in output and PAPER["title"] not in output and KEY not in output
    assert json.loads(output)["resolution"]["chunk_text"] == 1
    graph.write_bytes(pickle.dumps(dict))
    with pytest.raises(SystemExit) as error:
        main()
    assert error.value.code == 2
    captured = capsys.readouterr()
    assert not captured.out and "private" not in captured.err
