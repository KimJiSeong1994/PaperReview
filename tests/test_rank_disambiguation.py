"""Keep paper ranks distinct from the evaluation numbers in the same question."""
import pytest

from app.assistant import turn_runner as tr


A03 = "7번에서 두 방식의 Hit@5와 충실도가 각각 몇 퍼센트에서 몇 퍼센트로 바뀌었어? 각각 몇 %p 개선됐는지도 계산해 줘."


@pytest.mark.parametrize(("message", "expected"), [
    (A03, [7]),
    ("7번과 8번의 Recall@10과 F1을 비교해 줘", [7, 8]),
    ("2번에서 Hits@ 3 및 MRR@10과 nDCG@20 차이", [2]),
    ("4번의 top-5와 Top 10, F1과 F-2 비교", [4]),
    ("paper 2 and paper 3: MRR@3,5,10과 top-5", [2, 3]),
    ("6번의 k=5와 recall＠20 및 P@1/5/10 비교", [6]),
    ("9번에서 20~30%의 차이와 2.5%p 개선을 설명해 줘", [9]),
    ("3번에서 20%와 30% 중 무엇이 맞아?", [3]),
    ("2021-2024년, 0.95와 1.25의 차이로 본 2번", [2]),
    ("Hit@5, 2번과 3번의 지표 비교", [2, 3]),
    ("Recall@5, 1, 2, 3번 비교", [1, 2, 3]),
    ("MRR@3, 5, 10과 Hit@1을 7번에서 확인", [7]),
    ("Recall@10, 1~3번 논문에서 어떻게 달라?", [1, 2, 3]),
    ("1, 2, 3번의 F1과 MRR 비교", [1, 2, 3]),
    ("2랑 5번의 순위 차이", [2, 5]),
    ("첫 번째와 두 번째의 Hit@5를 비교해 줘", [1, 2]),
    ("3번에서 5번까지 순서대로", [3, 4, 5]),
    ("Compare #3 and paper #7 on recall@5", [3, 7]),
    ("7번과 5번의 Hit@5와 정확도 비교", [7, 5]),
    ("같은 두 논문의 Hit@5와 F1 차이는?", []),
])
def test_rank_and_measurement_boundaries(message, expected):
    assert tr.paper_numbers(message) == expected


def test_metric_does_not_expand_selected_evidence():
    papers = [{"title": f"Research {n}"} for n in range(1, 9)]
    assert tr.answer_refs(A03, [], papers) == [7]
    assert tr.precheck_route("2번의 Recall@100과 MRR 차이는?", [], papers)["action"] == "answer"
