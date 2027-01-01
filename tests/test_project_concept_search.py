"""Synthetic project excerpts. No model, new catalog cohort or network is involved."""
import copy
import unicodedata

import pytest

from app.assistant.project_evidence import _keyed, _ranked


def _document(text, page=1):
    return {"type": "document", "page": page, "key": f"doc-{page}", "text": text}


def _cell(row, column="Recall", value="82.5%", **conditions):
    return {
        "type": "table_cell", "verification_status": "verified", "paper_id": "P",
        "key": row + column, "text": f"{row} | {column} | {value}", "row": row,
        "column": column, "value": value, "conditions": conditions,
    }


# Target is always last, after six plausible but less relevant passages.
CASES = [
    ("검색에서의 지연시간을 줄이는 방법은?", "Retrieval latency fell after batching.", "Dataset accuracy"),
    ("응답시간과 처리량을 비교해 줘", "Latency and throughput were measured.", "Training price"),
    ("회수율과 정확도를 같이 제시했나요?", "Recall and accuracy on the test split.", "Accuracy only"),
    ("표본의 크기에 따른 검정력 차이", "Statistical power and sample size.", "General design"),
    ("인용그래프에서는 어떤 근거를 찾았나?", "Evidence from the citation graph.", "Evidence alone"),
    ("지식 그래프를 이용한 검색", "지식그래프에서 문서 후보를 추출했다.", "자료 구성"),
    ("검색후보군을 재정렬했을 때", "검색 후보군을 바꾸어 같은 문서를 정렬했다.", "토큰 수"),
    ("근거 문서의 누락률은 어떻게 보완했는가?", "근거문서 누락률을 기록해 실패를 분석했다.", "소요 시간"),
    ("문서 색인의 구축 비용", "The document indexing cost was measured.", "The price and cost"),
    ("retrieval recall", "문서 검색의 재현율을 측정했다.", "모델 구조"),
    ("attention", "어텐션에서 각 위치의 가중치를 계산했다.", "검증 방법"),
    ("reranking candidates", "검색 후보의 재정렬 절차를 고정했다.", "색인 조건"),
    ("모델 A-8B의 Recall@5", "A-8B reports Recall@5.", "A-8B reports Recall@50"),
    ("v2.1 latency", "Latency for v2.1.", "Latency for v2.10"),
    ("3.1% precision", "Precision was 3.1%.", "Precision was 13.1%"),
    ("quasar budget 8k", "Quasar budget 8k.", "Quasar budget 4k"),
    ("contrastive embeddings", "Contrastive embeddings trained on labels.", "Model memory"),
    ("failure analysis", "Failure analysis by question group.", "Cost and time"),
]


@pytest.mark.parametrize("query,target,noise", CASES, ids=[f"concept-{i}" for i in range(len(CASES))])
def test_project_passage_ranking(query, target, noise):
    items = [_document(f"{noise} ({n + 200}).", n) for n in range(6)]
    items.append(_document(target, 7))
    assert _ranked(iter(items), query)[0] == items[-1]


def test_composed_and_decomposed_text_preserves_exact_original():
    quote = unicodedata.normalize("NFD", "문헌의 인용에서 커뮤니티 구조를 추정한다.")
    items = [_document("실험 조건 91건"), _document(quote, 2)]
    assert _ranked(iter(items), "인용과 커뮤니티의 구조")[0]["text"] == quote


def test_direct_content_outranks_incidental_number_and_title_only_hits():
    target = _document("The graph index is built from citations.", 3)
    others = [_cell("Model", "F1", "5"), dict(_document("Training time 5 ms", 2), section="Graph index")]
    assert _ranked(iter([*others, target]), "graph index 5")[0] == target


def test_same_heading_does_not_consume_all_slots_or_mutate_retrievable_coordinates():
    pages = ["Retrieval latency and cost."] * 12 + ["Retrieval throughput is reported separately."]
    items = list(_keyed("document", "sample", {"pages": pages}, {}))
    original = copy.deepcopy(items)
    selected = _ranked(iter(items), "retrieval latency cost throughput")
    assert items == original
    assert [r["page"] for r in selected] == [1, 13]
    assert all(r in list(_keyed("document", "sample", {"pages": pages}, {})) for r in selected)


def test_distinct_checked_cells_and_source_boundaries_survive_duplicate_text():
    cell = _cell("Dense", budget="8k")
    changed = dict(cell, key="other-budget", conditions={"budget": "4k"})
    first = dict(_document("Recall metric."), paper_id="p")
    second = dict(first, paper_id="q", key="second")
    results = _ranked(iter([first, second, cell, changed]), "재현율 4k")
    assert results[0] == changed
    assert results[1] == cell
    assert len(results) == 4


def test_numeric_match_is_not_a_reward_when_the_question_has_no_numbers():
    plain = _document("The exact match score was reported.")
    numerical = _document("The exact match score was reported for 2026.", 2)
    assert _ranked(iter([plain, numerical]), "exact match")[0] == plain


def test_no_query_preserves_verified_first_and_top_six():
    rows = [_document(f"Paper {i}.", i) for i in range(10)]
    item = _cell("Complete")
    assert _ranked(iter([*rows, item]), "") == [item, *rows[:5]]


def test_an_internal_candidate_pool_is_bounded_and_preserves_objects():
    items = [_document(f"Methods {n}", n) for n in range(30)]
    results = _ranked(iter(items), "methods", limit=24)
    assert len(results) == 24 and all(x is y for x, y in zip(results, items[:24], strict=True))
    for invalid in (0, -1, 25, True):
        with pytest.raises(ValueError):
            _ranked(iter(items), "methods", limit=invalid)


@pytest.mark.asyncio
async def test_korean_planning_question_finds_and_reopens_exact_late_pdf_page(client, auth_headers):
    pages = [f"Training was evaluated on {n + 100} examples." for n in range(10)]
    pages.append("Latency and throughput were measured under the same workload.")
    response = await client.post("/api/documents", headers=auth_headers, json={
        "title": "측정 환경", "pages": pages, "page_count": len(pages),
    })
    assert response.status_code == 201
    doc = {"kind": "document", "id": response.json()["id"]}
    project = await client.post("/api/me/research-projects", headers=auth_headers, json={"name": "성능 검토"})
    assert project.status_code == 201
    url = "/api/me/research-projects/" + project.json()["id"] + "/workspace"
    saved = await client.put(url + "?revision=0", headers=auth_headers, json={
        "cards": [], "document_ids": [doc["id"]], "hypothesis": "", "baseline": "",
        "controls": "", "success_criteria": "",
    })
    assert saved.status_code == 200
    for query in ("응답시간과 처리량에서는 어떤 차이가 났나요?", "latency and throughput"):
        result = await client.post(url + "/query", headers=auth_headers, json={"sources": [doc], "question": query})
        assert result.status_code == 200
        first = result.json()["sources"][0]["passages"][0]
        assert first["text"] == pages[-1] and first["page"] == 11
        if query.startswith("응답"):
            ref = first
        else:
            assert first == ref
    saved = await client.put(url + "?revision=1", headers=auth_headers, json={
        "cards": [{**doc, "key": ref["key"]}], "document_ids": [doc["id"]], "hypothesis": "", "baseline": "",
        "controls": "", "success_criteria": "",
    })
    assert saved.status_code == 200
    assert (await client.get(url, headers=auth_headers)).json()["cards"][0]["passage"] == ref


@pytest.mark.parametrize("query, target", [
    ("응답 시간은 어떻게 측정했나요?", "The experiment measured response time."),
    ("응답 시간", "We checked latency under different workloads."),
    ("response time", "추론 지연시간을 점검했다."),
])
def test_multiword_latency_alias_does_not_require_exact_spacing(query, target):
    rows = [_document("Training time measured on 50 items."), _document(target, 2)]
    assert _ranked(iter(rows), query)[0] is rows[1]
