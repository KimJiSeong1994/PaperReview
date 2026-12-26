import pytest

from app.assistant.evidence import CitationStream


def render(chunks, allowed=("1", "3"), required=()):
    output = []
    stream = CitationStream(output.append, allowed, required)
    for chunk in chunks:
        stream.feed(chunk)
    stream.finish()
    return "".join(output)


@pytest.mark.parametrize("text", [
    "근거 [1][3] [2] 그리고 [B1].",
    "표 `[5]` 및 [7](https://example.org) [1].",
    "설명\n```python\nvalues[2]\n```\n근거 [3]",
    r"이미지 ![7](image) 텍스트 \[8] [1]",
    "중간에 끝난 [3",
])
def test_streamed_citations_are_invariant_to_chunking(text):
    expected = render([text])
    assert render(list(text)) == expected
    for split in range(len(text) + 1):
        assert render([text[:split], text[split:]]) == expected


def test_bookmark_ids_are_turn_local_and_distinct_from_paper_ranks():
    assert render(["[B1]", "[1][B2]"], ["B1"]) == "[B1](출처 확인 필요)(출처 확인 필요)"


def test_missing_sources_are_not_manufactured_for_a_long_list():
    out = render(["근거 [1][2][3]"], [str(i) for i in range(1, 9)], range(1, 9))
    assert "4번, 5번, 6번, 7번, 8번" in out
    assert "[4]" not in out


def test_only_potential_markers_are_buffered():
    output = []
    stream = CitationStream(output.append, ["1"])
    stream.feed("먼저 답변부터 [")
    assert output == ["먼저 답변부터 "]
    stream.feed("99]")
    assert "[99]" not in "".join(output)
    stream.finish()
    assert "".join(output) == "먼저 답변부터 (출처 확인 필요)"
