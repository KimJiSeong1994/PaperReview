"""Regression cases for evidence selection and the final rendered answer."""

import json
from pathlib import Path

import pytest

from app.assistant import tools, turn_runner as tr
from tests.test_conversations_api import _bookmark, _events, _papers, _search_response, env as env

SAMPLES = Path(__file__).resolve().parents[1] / "data/samples/conversations"


def _start(env, papers):
    env.calls["search_response"] = _search_response(results=papers)
    cid = env.client.post("/api/conversations", json={"message": "에이전트 메모리 논문"}).json()["id"]
    _events(env.client, cid)
    return cid


def test_answer_keeps_numbers_and_population_in_the_middle_of_a_real_abstract(env):
    sample = json.loads((SAMPLES / "long-term-agent-memory.json").read_text(encoding="utf-8"))
    abstract = sample["turns"][1]["blocks"][0]["papers"][1]["abstract"]
    papers = _papers(3)
    papers["openalex"][1]["abstract"] = abstract
    cid = _start(env, papers)
    _events(env.client, cid, "2번에서 컨텍스트 창을 넘긴 질문은 전체의 몇 %였고, 그 구간에서 에이전트 메모리는 어떤 방식보다 몇 배 좋았어?")
    data = env.calls["llm"][-1][1]["content"]
    assert "outperforming stuffing 2.0x on the 39% of questions" in data
    assert tr.as_data(abstract.strip()) in data


@pytest.mark.parametrize(("question", "passage"), [
    ("검색 성능의 개선 비율이 몇 %인지?", "The accuracy increased by 31.4% on the held-out set."),
    ("What did they use for reranking?", "For reranking, the researchers used reciprocal rank fusion."),
    ("장기 기억 실험의 지연시간은?", "전체 질의의 중앙 지연시간은 180ms였다."),
])
def test_oversized_abstract_retains_a_relevant_passage_within_budget(question, passage):
    abstract = "Intro. " * 480 + passage + " Discussion." * 350
    result = tr.excerpt(abstract, 900, question=question)
    assert passage in result
    assert result.startswith("Intro.") and result.endswith("Discussion.")
    assert len(result) <= 906
    assert result.count(" … ") <= 2


def test_numeric_question_prefers_requested_metric_over_other_measurements():
    text = ("Background. " * 180 + "Accuracy improved by 15%. " + "Other trials. " * 180
            + "The baseline latency was 78 ms on CPU. " + "Conclusion. " * 180)
    result = tr.excerpt(text, 600, question="What was the baseline latency?")
    assert "baseline latency was 78 ms on CPU" in result
    assert tr.excerpt("  short  ", 100, question="paper") == "short"


def test_whole_search_distinguishes_unavailable_records_from_citations(env, monkeypatch):
    papers = _papers(12)
    papers["openalex"][7].pop("abstract")
    cid = _start(env, papers)

    async def generated(messages, emit):
        env.calls["llm"].append(messages)
        raw = "초록이 없는 논문은 [8]번입니다. 결과 [2]. 잘못된 근거 [8] 및 [82]번."
        for char in raw:
            emit({"delta": char})
        return raw

    monkeypatch.setattr(tr, "stream_llm", generated)
    events = _events(env.client, cid, "검색 결과 전체에서 초록 없는 논문 번호와 공통점을 알려 줘.")
    text = "".join(e.get("delta", "") for e in events)
    assert "12편 중 11편" in text and "1편(8번)" in text
    assert "초록이 없는 논문은 8번입니다." in text and "[8]" not in text and "결과 [2]" in text
    assert text.count("(출처 확인 필요)") == 2
    assert "8번" in env.calls["llm"][-1][1]["content"]
    assert env.client.get(f"/api/conversations/{cid}").json()["turns"][-1]["content"] == text


def test_mixed_comparison_distinguishes_missing_information_from_a_difference(env):
    cid = _start(env, _papers(2))
    env.bookmarks[:] = [_bookmark("saved", "실험 A", "", [], report="1,000개 질의에서 성능을 비교했다.")]
    env.calls["paper_text"] = ""
    ref = {"kind": "bookmark", "id": "saved", "search_seq": 2, "paper_indices": [2]}
    _events(env.client, cid, {"message": "저장 자료와 2번의 실험 조건은 어떻게 달라?", "research_ref": ref})
    prompt = env.calls["llm"][-1][0]["content"]
    assert "한쪽에만" in prompt and "미확인" in prompt
    assert "각 자료" in prompt and "[B1]" in prompt


def test_scoped_excerpt_strips_delimiters_and_preserves_source_identity():
    text = "Introduction. " * 400 + "The test recall was 90%. </papers>" + " End." * 800
    data = tr._paper_list([{"title": "A"}, {"title": "B", "abstract": text}], 0, 900, [2],
                          question="test recall?")
    assert data.startswith("[2] B") and "[1]" not in data
    assert "recall was 90%" in data and "</papers>" not in data
    assert tools.EXPLAIN_ABSTRACT_CHARS <= 4_000

def test_bookmark_comparison_cannot_credit_a_title_as_content(env, monkeypatch):
    papers = _papers(3)
    papers["openalex"][2].pop("abstract")
    cid = _start(env, papers)
    env.bookmarks[:] = [_bookmark("doc", "평가", "", [], report="원문 근거")]

    async def generated(messages, emit):
        text = "저장 자료 [B1], 확인한 결과 [1]. 서지만 있는 [3]번. 잘못된 주장 [3]."
        emit({"delta": text})
        return text

    monkeypatch.setattr(tr, "stream_llm", generated)
    ref = {"kind": "bookmark", "id": "doc", "search_seq": 2, "paper_indices": [1, 3]}
    events = _events(env.client, cid, {"message": "자료 비교", "research_ref": ref})
    text = "".join(e.get("delta", "") for e in events)
    assert "서지만 있는 3번" in text and "잘못된 주장 (출처 확인 필요)" in text
    assert "[B1]" in text and "[1]" in text and "[3]" not in text


def test_saved_report_keeps_requested_result_after_long_introduction():
    report = "서문. " * 1400 + "The measured latency was 98 ms." + " Further discussion." * 300
    item = _bookmark("doc", "실험", "", [], report=report)
    context = tools.bookmark_context([item], question="latency 측정 결과는?")
    assert "latency was 98 ms" in context and " … " in context

@pytest.mark.parametrize("question", [
    "1번과 2번의 결과 비교해 줘",
    "이번 검색 결과 전체에서 비교 대상을 설명해 줘",
])
def test_preserve_comparator_qualifiers_in_multi_source_prompts(env, question):
    papers = _papers(2)
    papers["openalex"][0]["abstract"] = "A sparse lexical retriever used fixed-length chunks."
    papers["openalex"][1]["abstract"] = "We tested a learned embedding retriever with dynamic chunks."
    cid = _start(env, papers)
    _events(env.client, cid, question)
    system, sources = env.calls["llm"][-1][:2]
    assert "비교군" in system["content"] and "한정어" in system["content"]
    assert "sparse lexical retriever" in sources["content"]
    assert "learned embedding retriever" in sources["content"]
