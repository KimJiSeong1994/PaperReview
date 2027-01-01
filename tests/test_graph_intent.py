"""Public query phrasing must preserve requested citation direction and constraints."""

import pytest

from app.SearchAgent.adaptive_graph import _intent
from app.SearchAgent.graph_evidence import Focus


@pytest.mark.parametrize(
    ("intent", "queries"),
    [
        (
            "citing",
            [
                "GraphRAG 후속 연구",
                "GraphRAG 후속연구",
                "GraphRAG를 인용한 논문",
                "GraphRAG 피인용 논문",
                "GraphRAG 인용한 후속논문",
                "Papers citing GraphRAG",
                "Who cited GraphRAG?",
                "Who cites GraphRAG?",
            ],
        ),
        (
            "references",
            [
                "GraphRAG 선행 연구",
                "GraphRAG 선행연구",
                "GraphRAG가 인용한 논문",
                "GraphRAG 참고문헌",
                "GraphRAG의 참고 문헌",
                "References of GraphRAG",
                "Prior work on GraphRAG",
                "What papers does GraphRAG cite?",
            ],
        ),
        (
            "comparison",
            [
                "GraphRAG와 RAG 비교",
                "GraphRAG vs RAG",
                "GraphRAG와 RAG 차이",
                "GraphRAG가 RAG보다 성능이 좋을까?",
                "GraphRAG 대비 RAG",
                "GraphRAG compared with RAG",
                "Compare GraphRAG with RAG",
                "How does GraphRAG differ from RAG?",
            ],
        ),
        (
            "recent",
            [
                "최신 GraphRAG",
                "최근 GraphRAG",
                "올해 공개된 GraphRAG 연구",
                "GraphRAG 최신동향",
                "newest GraphRAG studies",
                "GraphRAG trends",
                "GraphRAG papers from the last 6 months",
                "recent GraphRAG",
            ],
        ),
    ],
)
def test_diagnostic_phrases(intent, queries):
    for query in queries:
        assert _intent(query, [{"title": "GraphRAG"}], Focus.parse(query)) == intent, (
            query
        )


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("연구를 인용하는 문헌", "citing"),
        ("이 논문이 인용한 연구를 요약해 줘", "references"),
        ("GraphRAG의 피인용수는?", "weak"),
        ('"후속연구"라는 표현이 들어간 논문', "weak"),
        ('"comparison of recent related studies"', "weak"),
        ("선행 및 후속 연구", "both"),
        ("후속연구와 선행연구", "both"),
        ("선행·후속연구 비교", "both"),
        ("Papers citing and cited by GraphRAG", "both"),
        ("GraphRAG 선행연구와 최신 연구 비교", "references"),
        ("GraphRAG 최신 동향 비교", "comparison"),
        ("GraphRAG 후속 연구 중 최신 비교 논문", "citing"),
        ("https://doi.org/10.1000/comparison", "exact"),
        ("https://doi.org/10.1000/1의 후속연구", "citing"),
        ("10.1000/1의후속연구", "citing"),
        ("이론적 차이를 추정하는 최신 연구", "recent"),
    ],
)
def test_quoted_cues_and_compound_intent(query, expected):
    assert _intent(query, [{"title": "Other"}], Focus.parse(query)) == expected
