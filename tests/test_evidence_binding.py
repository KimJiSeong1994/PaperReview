"""The source is the published MultiHop-RAG transcription of arXiv:2502.11371v3 Tables 32–33."""

import pytest
from app.DeepAgent.tools.fact_verification import (
    Claim,
    ClaimType,
    Evidence,
    EvidenceLinker,
    VerificationStatus,
    claims_with_verification,
)

TABLE = """| Generator·방법 | MultiHop Overall | Temporal | Null |
| --- | ---: | ---: | ---: |
| 8B RAG | 67.02 | 30.70 | 96.01 |
| 8B RAG, token matched | 69.33 | 36.71 | 89.04 |
| 8B Community Local | 69.01 | 50.60 | 80.07 |
| 70B RAG | 65.77 | 25.73 | 91.36 |
| 70B RAG, token matched | 71.01 | 43.74 | 88.70 |
| 70B Community Local | 71.17 | 49.06 | 88.70 |"""


def verify(texts, source=TABLE, pid="paper", **extra):
    linker = EvidenceLinker()
    linker.client = None
    claims = [
        Claim(str(i), t, ClaimType.STATISTICAL, pid, "Results")
        for i, t in enumerate(texts)
    ]
    papers = [{"doc_id": "paper", "full_text": source, **extra}]
    results = linker.find_all_evidence_sync(claims, papers)
    return claims_with_verification(claims, results)


def test_all_18_cells_and_24_counterexamples():
    rows = [
        [v.strip() for v in line.strip("|").split("|")] for line in TABLE.splitlines()
    ]
    cells = rows[2:]
    positive, negative = [], []
    for i, (method, *scores) in enumerate(cells):
        for j, metric in enumerate(rows[0][1:]):
            positive.append(f"{method}의 {metric} 정확도는 {scores[j]}이다.")
            negative.append(f"{method}의 {metric} 정확도는 {scores[(j + 1) % 3]}이다.")
        negative.append(
            f"{method}의 MultiHop Overall 정확도는 {cells[(i + 1) % 6][1]}이다."
        )
    results = verify(positive + negative, "\fTable 32\n" + TABLE)
    assert len(positive) == 18 and len(negative) == 24
    assert all(row["verification_status"] == "verified" for row in results[:18])
    assert all(row["verification_status"] == "contradicted" for row in results[18:])
    last = results[17]
    assert "88.70" in last["evidence"]
    assert last["evidence_source"]["page"] == 2
    assert last["evidence_source"]["row"] == "70B Community Local"
    assert last["evidence_source"]["column"] == "Null"
    assert last["evidence_source"]["table"] == "Table 32"


def test_partial_matching_and_conflicting_tables_cannot_confirm():
    claim = "8B RAG의 MultiHop Overall 정확도는 67.02이다."
    assert verify([claim], pid="pape")[0]["verification_status"] == "unverified"
    assert (
        verify([claim], TABLE + "\n\n" + TABLE.replace("67.02", "65.00"))[0][
            "verification_status"
        ]
        == "unverified"
    )
    assert verify([claim], "", abstract=TABLE)[0]["verification_status"] != "verified"
    for row in verify(
        [
            "8B RAG의 MultiHop Overall 정확도는 67.02 ms이다.",
            "8B RAG의 Temporal 정확도는 30.70이 아니다.",
            "8B RAG의 Temporal 정확도는 30.70%이다.",
            "8B RAG의 Temporal 정확도는 -30.70이다.",
        ]
    ):
        assert row["verification_status"] != "verified"


def test_prose_needs_the_claim_not_just_numbers():
    text = "On set S, A achieved 69.01 and B achieved 67.02."
    rows = verify(
        [
            text,
            "On set S, B achieved 69.01 and A achieved 67.02.",
            "Latency was 69.01 ms.",
            "A achieved 69.01.",
        ],
        text,
    )
    assert rows[0]["verification_status"] == "verified"
    assert all(r["verification_status"] != "verified" for r in rows[1:])
    assert verify([text], "", abstract=text)[0]["verification_status"] != "verified"


@pytest.mark.asyncio
async def test_similarity_is_retrieval_only(monkeypatch):
    linker = EvidenceLinker()
    linker.client = None
    claim = Claim("c", "A scored 67.02.", ClaimType.STATISTICAL, "paper", "Results")

    async def search(*args, **kwargs):
        return [Evidence("e", "c", "paper", "B scored 67.02.", similarity_score=0.999)]

    monkeypatch.setattr(linker, "_semantic_search", search)
    evidence = await linker.find_evidence(claim, {"full_text": "B scored 67.02."})
    assert all(
        item.verification_status != VerificationStatus.VERIFIED for item in evidence
    )


def test_real_pdf_extraction_and_cell_location():
    fitz = pytest.importorskip("fitz")
    from app.assistant.tools import pdf_bytes_to_text

    with fitz.open() as doc:
        page = doc.new_page()
        for y in (50, 80, 110, 140):
            page.draw_line((50, y), (350, y))
        for x in (50, 150, 250, 350):
            page.draw_line((x, 50), (x, 140))
        rows = [
            ["Model", "Recall", "Latency"],
            ["Method A", "95.65%", "12.0 ms"],
            ["Method B", "97.32%", "14.0 ms"],
        ]
        for i, values in enumerate(rows):
            for j, value in enumerate(values):
                page.insert_text((55 + j * 100, 70 + i * 30), value)
        data = doc.tobytes()
    assert "\f" not in pdf_bytes_to_text(data)
    text = pdf_bytes_to_text(data, include_tables=True)
    result = verify(
        [
            "Method A Recall is 95.65%.",
            "Method B Recall is 95.65%.",
            "Method B Latency is 14.0 s.",
            "Method A Latency is 12.0 ms.",
        ],
        text,
    )
    assert [r["verification_status"] for r in result] == [
        "verified",
        "contradicted",
        "unverified",
        "verified",
    ]
    assert result[0]["evidence_source"]["page"] == 1
    assert result[3]["evidence_source"]["column"] == "Latency"


def test_repeated_paper_id_and_false_polarity():
    claim = Claim("c", "Model A scored 84%.", ClaimType.STATISTICAL, "dup", "Results")
    linker = EvidenceLinker()
    linker.client = None
    paper = {"doc_id": "dup", "full_text": claim.text}
    assert not linker.find_all_evidence_sync([claim], [paper, dict(paper)])[0].evidences
    assert (
        verify([claim.text], "Model A scored 84%?")[0]["verification_status"]
        != "verified"
    )


def test_plain_english_cell_claim_and_qualifiers():
    source = "|Method|Recall|\n|---|---|\n|A|94.1%|\n|B|89.0%|"
    out = verify(
        [
            "A achieved 94.1% Recall.",
            "B achieved 94.1% Recall.",
            "A never achieved 94.1% Recall.",
            "A achieved 94.1% Recall on other data.",
        ],
        source,
    )
    assert out[0]["verification_status"] == "verified"
    assert out[1]["verification_status"] == "contradicted"
    assert all(row["verification_status"] != "verified" for row in out[2:])


@pytest.mark.parametrize(
    ("table", "statement"),
    [
        ("|Method|Latency (ms)|\n|---|---|\n|A|5 s|", "A Latency (ms) is 5 s."),
        (
            "|Method|Loss Overall|\n|---|---|\n|A|67|",
            "A의 Loss Overall 정확도는 67이다.",
        ),
        (
            "|Method|Precision|\n|---|---|\n|A|61%|\n|A|81%|other|",
            "A Precision is 61%.",
        ),
        ("|Method|Precision|\n|---|---|\n|A|61%|\n||81%|", "A Precision is 61%."),
        ("|Method|Precision|\n|---|---|\n|A|61%*|", "A Precision is 61%."),
        ("|Method|Precision|\n|---|---|\n|A|61%|\n|A|60%|", "A Precision is 61%."),
        ("|Method|Recall|\n|---|---|\n|A|93%|", "A did not achieve 93% Recall."),
        ("|Method|Recall|\n|---|---|\n|A|93%|", "A achieved 93% Recall on set Z."),
    ],
)
def test_ambiguous_or_conflicting_context_cannot_certify_a_result(table, statement):
    assert verify([statement], table)[0]["verification_status"] != "verified"


def test_table_records_explicit_controls_and_never_infers_missing_ones():
    table = (
        "| Method | Dataset | Split | Model | Budget | Protocol | Recall (%) |\n"
        "| --- | --- | --- | --- | --- | --- | --- |\n"
        "| A | Local | Test | 8B | 8k | top 5 | **73.2** |"
    )
    row = verify(["A Recall (%) is 73.2%."], table)[0]
    assert row["verification_status"] == "verified"
    assert row["evidence_source"]["conditions"] == {
        "dataset": "Local",
        "split": "Test",
        "model": "8B",
        "budget": "8k",
        "protocol": "top 5",
    }
    assert (
        "conditions"
        not in verify(["A Recall is 72%."], "|Method|Recall|\n|---|---|\n|A|72%|")[0][
            "evidence_source"
        ]
    )


def test_excerpt_ending_with_question_or_negation_is_not_a_quote():
    assert (
        verify(["A achieved 80%."], "A achieved 80%? That was not established.")[0][
            "verification_status"
        ]
        != "verified"
    )


@pytest.mark.asyncio
async def test_model_agreement_is_not_an_independent_confirmation(monkeypatch):
    from types import SimpleNamespace
    from app.DeepAgent.tools import fact_verification

    async def positive(*args, **kwargs):
        answer = '{"match_type":"paraphrase","verification_status":"verified"}'
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=answer))]
        )

    monkeypatch.setattr(fact_verification, "async_create_chat_completion", positive)
    linker = EvidenceLinker()
    linker.client = object()
    claim = Claim(
        "c", "Every model uses memory.", ClaimType.METHODOLOGICAL, "paper", "Methods"
    )
    evidence = Evidence("e", "c", "paper", "The baseline uses memory.")
    result = await linker._llm_verify(claim, evidence)
    assert result.verification_method == "model"
    assert result.verification_status == VerificationStatus.PARTIALLY_VERIFIED
