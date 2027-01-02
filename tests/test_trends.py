"""연구 동향: collection, summary checks and the public route."""

import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routers import trends as route
from routers.deps.middleware import limiter
from src import trends


class Searcher:
    """arXiv stand-in: every second paper belongs to another primary field."""

    def __init__(self, short=(), abstract="We reach 93.1% on 1,200 tasks.", failures=0):
        self.short, self.abstract, self.failures, self.calls = short, abstract, failures, []

    def search(self, query, max_results, sort_by, deadline):
        field = query.removeprefix("cat:")
        assert sort_by == "submittedDate"
        if field in self.short:
            max_results = 4
        n = list(trends.FIELDS).index(field)
        self.calls.append(field)
        if self.calls.count(field) <= self.failures:
            raise ConnectionError
        return [
            {
                "arxiv_id": f"2612.{n}{i:04d}v2", "title": f"{field}\n paper {i}", "authors": ["Z", "A"],
                "abstract": self.abstract, "published_date": f"2026-12-{31 - i // 4}",
                "categories": [field, "cs.MA"] if i % 2 == 0 else ["cs.MA", field],
            }
            for i in range(max_results)
        ]


@pytest.fixture(autouse=True)
def no_wait(monkeypatch):
    monkeypatch.setattr(trends, "RETRY_WAIT", 0)


def model(text, calls, verdict="OK"):
    """Counts drafts; the second reading answers ``verdict``."""

    def create(**kwargs):
        checking = kwargs["messages"][0]["content"] == trends._CHECK
        if not checking:
            calls.append(kwargs)
        content = verdict if checking else text
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])

    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))


GOOD = "새 방법으로 1200개 과제에서 93.1%를 성공했다."


def test_build_takes_primary_fields_newest_first_and_reuses_summaries(tmp_path):
    calls = []
    items = trends.build(tmp_path, Searcher(), model(GOOD, calls))["items"]
    assert len(items) == 125 == len({p["arxiv_id"] for p in items})
    assert len(calls) == 50 == sum(bool(p["summary_ko"]) for p in items)  # ten per field
    assert [p["field"] for p in items[:5]] == list(trends.FIELDS)
    dates = [p["published_date"] for p in items]
    assert dates == sorted(dates, reverse=True)
    assert items[0]["arxiv_id"] == "2612.00000" and items[0]["title"] == "cs.AI paper 0"
    assert items[0]["authors"] == ["Z", "A"] and items[0]["summary_ko"] == GOOD
    trends.build(tmp_path, Searcher(), model(GOOD, calls))
    assert len(calls) == 50  # nothing new to describe
    revised = trends.build(tmp_path, Searcher(abstract="We reach 91% on 1,200 tasks."), model(GOOD, calls))
    assert len(calls) == 150 and not any(p["summary_ko"] for p in revised["items"])  # 93.1% is gone
    assert not list(tmp_path.glob(".latest*"))


def test_a_field_that_fails_once_is_asked_again(tmp_path):
    searcher = Searcher(failures=1)
    assert len(trends.build(tmp_path, searcher)["items"]) == 125
    assert len(searcher.calls) == 10


def test_a_line_the_second_reading_rejects_is_not_published(tmp_path):
    calls = []
    items = trends.build(tmp_path, Searcher(), model(GOOD, calls, verdict="NO"))["items"]
    assert len(calls) == 100 and not any(p["summary_ko"] for p in items)


def test_an_outage_stops_the_summaries_but_not_the_list(tmp_path, monkeypatch):
    monkeypatch.setattr(trends, "SUMMARY_SECONDS", -1)
    calls = []
    assert len(trends.build(tmp_path, Searcher(), model(GOOD, calls))["items"]) == 125 and not calls


def test_a_short_field_keeps_the_previous_list(tmp_path):
    trends.build(tmp_path, Searcher())
    before = (tmp_path / "latest.json").read_bytes()
    with pytest.raises(RuntimeError):
        trends.build(tmp_path, Searcher(short={"cs.RO"}))
    assert (tmp_path / "latest.json").read_bytes() == before


@pytest.mark.parametrize("text, kept", [
    (GOOD, True),
    ("새 방법으로 1200개 과제에서 95%를 성공했다.", False),  # not in the abstract
    ("We reach 93.1% on 1200 tasks in total.", False),
    ("첫 문장은 이렇게 길게 쓴다.\n둘째 문장도 있다.", False),
    ("자세한 내용은 www.example.com 에서 볼 수 있다.", False),  # text planted in an abstract
    ("자세한 내용은 example.com에서 볼 수 있다.", False),
    ("지금 바로 가입하고 할인 혜택을 받으세요!", False),
    ("새 방법으로 모델 여섯 개 중 5개에서 93.1%를 기록했다.", True),  # "five" in the abstract
    ("새 방법으로 1200만 개 과제에서 성공률을 높였다.", False),
    ("새 방법으로 성공률을 93.1배로 높였다.", False),
    ("새 방법으로 추론 속도를 3배로 높였다.", True),
    ("새 방법으로 모델 크기를 2.5배 줄였다.", True),
    ("새 방법을 제안했다. 그리고 성공률을 높였다.", False),
    ("새 방법으로 성공률을 93.1%까지 높였습니다.", False),
    ("새 방법으로 세 архив에서 성공률을 높였다.", False),
    ("", False), (None, False),
])
def test_summary_must_be_one_korean_line_with_known_numbers(text, kept):
    assert trends.usable_summary(text, "We reach 93.1% on 1,200 tasks, 3x faster on five models, $2.5\\times$ smaller.") == (text if kept else None)


def test_a_failed_summary_leaves_the_paper_listed(tmp_path):
    def fail(**_):
        raise TimeoutError

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=fail)))
    items = trends.build(tmp_path, Searcher(), client)["items"]
    assert len(items) == 125 and not any(p["summary_ko"] for p in items)


def test_route_is_public_empty_before_the_first_run_and_lists_known_picks(tmp_path, monkeypatch):
    monkeypatch.setattr(route, "TRENDS_DIR", tmp_path)
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(route.router)
    limiter.reset()
    client = TestClient(app)
    empty = {"generated_at": None, "fields": [], "items": []}
    assert client.get("/api/trends").json() == empty
    trends.build(tmp_path, Searcher())
    (tmp_path / "picks.json").write_text(json.dumps({"gone": "없는 논문", "2612.10000": "사람이 확인한 설명", "2612.20000": 3}))
    full = client.get("/api/trends").json()["items"]
    assert len(full) == 125 and [p["summary_ko"] for p in full if p["arxiv_id"] == "2612.10000"] == ["사람이 확인한 설명"]
    home = client.get("/api/trends?home=true").json()["items"]
    assert [(p["arxiv_id"], p["summary_ko"], p["abstract"]) for p in home] == [("2612.10000", "사람이 확인한 설명", "")]
    (tmp_path / "picks.json").unlink()
    trends.build(tmp_path, Searcher(), model(GOOD, []))
    home = client.get("/api/trends?home=true").json()["items"]
    assert len(home) == 3 and not any(p["summary_ko"] for p in home)  # nobody has read these
    # One damaged entry costs that entry, not the page or the next run.
    data = json.loads((tmp_path / "latest.json").read_text())
    del data["items"][0]["arxiv_id"]
    data["items"][1]["published_date"] = None
    (tmp_path / "latest.json").write_text(json.dumps(data))
    assert len(client.get("/api/trends").json()["items"]) == 123
    assert len(trends.build(tmp_path, Searcher())["items"]) == 125
    for broken in ("{broken", "[]", '{"items": []}', '{"generated_at": "soon", "fields": [], "items": []}'):
        (tmp_path / "latest.json").write_text(broken)
        assert client.get("/api/trends").json()["items"] == []
