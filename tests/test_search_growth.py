import datetime as dt
import json
import sqlite3
from contextlib import closing

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from routers import admin_analytics
from routers.deps.auth import get_admin_user
from src.analytics.ga4_bigquery_sync import ensure_analytics_db
from src.analytics.search_growth import PILOT, build_search_growth, catalog, parse_export, save_export

NOW = dt.datetime(2026, 2, 1, 16, tzinfo=dt.timezone.utc)
END = dt.date(2026, 2, 2)
TARGET = sorted(PILOT)[0]
POSTS = catalog([{"slug": slug, "published": slug != "hidden", "category": "paper-review",
                  "title": slug.upper(), "created_at": "2025-11-01"}
                 for slug in ("a", "b", "hidden", TARGET)])
CSV = ("\ufeff인기 페이지,클릭수,노출수,CTR,평균 게재순위\n"
       'https://jiphyeonjeon.kr/blog/a,1,"1,000",0.1%,9\n'
       "/blog/a?view=deep,5,200,2.5%,5\n/blog/b,150,200,75%,2\n"
       f"/blog/{TARGET},0,130,0%,17\n/blog/hidden,1,3,33%,1\n"
       "https://unrelated.invalid/blog/b,1,1,100%,1\n/blog/b?q=private,1,1,100%,1")


def test_snapshot_preview_save_replace_scope_zero_and_staleness(tmp_path):
    db = tmp_path / "db"
    records, skipped = parse_export(CSV, "google", POSTS)
    assert len(records) == 4 and skipped == 3
    assert not db.exists()
    assert not save_export(db, "google", 28, END, records, preview=True)["saved"]
    assert not db.exists()
    save_export(db, "google", 28, END, records, preview=False)
    assert save_export(db, "google", 28, END, records, preview=True)["replaces"]
    rows, _ = parse_export("page,citations\n/blog/a,0", "bing_ai", POSTS)
    save_export(db, "bing_ai", 28, END, rows, preview=False)
    report = build_search_growth(db, 28, POSTS, now=NOW)
    assert report["sources"]["google"]["impressions"] == 1530
    assert report["sources"]["google"]["clicks"] == 156
    assert report["sources"]["bing_ai"]["citations"] == 0
    assert report["sources"]["naver"] is None
    assert report["first_read"] is None
    assert {v["slug"] for v in report["opportunities"]} == {"a"}
    assert "private" not in json.dumps(report)
    assert all(v is None for v in build_search_growth(db, 7, POSTS, now=NOW)["sources"].values())
    stale = build_search_growth(db, 28, POSTS, now=NOW + dt.timedelta(days=9))
    assert stale["sources"]["google"]["stale"] and not stale["opportunities"]
    save_export(db, "google", 28, END, {"a": {"impressions": 100, "clicks": 0, "position": 4}}, preview=False)
    report = build_search_growth(db, 28, POSTS, now=NOW)
    assert report["sources"]["google"]["clicks"] == 0
    assert report["opportunities"][0]["reason"] == "near_top"


@pytest.mark.parametrize("bad", [
    "page,clicks,impressions,query\n/blog/a,1,3,secret",
    "page,clicks,impressions,position\n/blog/a,1,3,nan",
    "page,clicks,impressions\n/blog/a,4,3",
    "page,clicks,impressions\n/blog/a,-1,3",
    "page,clicks,impressions\n/blog/a,0,3\n/blog/a,1,4",
    "page,clicks,impressions\n/blog/hidden,1,3",
    "page,clicks,impressions\n/blog/a,1",
    "page,clicks,impressions\n/admin,1,2",
])
def test_reject_invalid_exports(bad):
    with pytest.raises(ValueError):
        parse_export(bad, "google", POSTS)


def test_article_sessions_cannot_cross_mode_page_or_sample(tmp_path):
    db = tmp_path / "db"
    ensure_analytics_db(db)
    with closing(sqlite3.connect(db)) as conn, conn:
        def event(session, event, slug="a", mode="easy", source="blog_cta"):
            payload = json.dumps({"blog_slug": slug, "reading_mode": mode, "source": source, "private": "raw"})
            conn.execute("""INSERT INTO app_analytics_events
              (client_id,session_id,event_name,page_path,payload,source,created_at,received_at)
              VALUES ('c',?,?, '/',?,'first_party','2026-02-01T15:00:00Z','2026-02-01T15:00:00Z')""",
                         (session, event, payload))
        event("one", "blog_read")
        event("one", "blog_read")
        event("one", "blog_question_click")
        event("one", "conversation_start", source="home")
        event("one", "conversation_start", mode="deep")
        event("one", "conversation_start", slug="b")
        event("two", "blog_read")
        event("two", "blog_question_click")
        event("two", "conversation_start")
        event("two", "conversation_start")
        for i in range(20):
            event(str(i), "blog_read", "b", "deep")
    report = build_search_growth(db, 7, POSTS, now=NOW)
    assert report["articles"][0]["reading"] == {"easy": {"reads": 2, "clicks": 2, "starts": 1}}
    assert report["opportunities"][0]["reason"] == "no_question"
    assert "raw" not in json.dumps(report)
    assert "session_id" not in json.dumps(report)


def test_admin_only_and_partial_source_support(tmp_path, monkeypatch):
    api = FastAPI()
    api.include_router(admin_analytics.router)
    monkeypatch.setenv("ANALYTICS_DB_PATH", str(tmp_path / "db"))
    monkeypatch.setattr(admin_analytics, "_published_reviews", lambda: POSTS)
    monkeypatch.setattr(admin_analytics, "build_crawler_report", lambda **_: {"available": False})
    client = TestClient(api)
    path = "/api/admin/analytics/search-growth"
    data = {"provider": "google", "csv_text": CSV, "days": 7, "end": END.isoformat()}
    assert client.get(path).status_code in (401, 403)
    assert client.post(path + "/import", json=data).status_code in (401, 403)
    api.dependency_overrides[get_admin_user] = lambda: "admin"
    assert client.get(path + "?days=9").status_code == 400
    assert client.post(path + "/import", json=data).json()["saved"] is False
    assert client.post(path + "/import", json={**data, "preview": False}).json()["saved"]
    result = client.get(path + "?days=7").json()
    assert result["logs"] is None
    assert result["sources"]["google"]["urls"] == 4
    assert client.post(path + "/import", json={**data, "csv_text": "bad"}).status_code == 400


def test_compare_only_adjacent_reports_with_matching_scope(tmp_path):
    db = tmp_path / "db"
    previous = END - dt.timedelta(days=7)
    save_export(db, "bing_ai", 7, previous, {"a": {"citations": 10}}, preview=False)
    save_export(db, "bing_ai", 7, END, {"a": {"citations": 9}}, preview=False)
    assert build_search_growth(db, 7, POSTS, now=NOW)["sources"]["bing_ai"]["delta"] == -1
    save_export(db, "bing_ai", 7, END, {"b": {"citations": 9}}, preview=False)
    assert build_search_growth(db, 7, POSTS, now=NOW)["sources"]["bing_ai"]["delta"] is None


def test_link_candidates_exclude_existing_links_and_pilot_both_ways():
    from src.analytics.search_growth import link_candidates
    titles = {"a": "A", "b": "B", TARGET: "Protected"}
    posts = {slug: {"title": title, "tags": ["PaperReview", "Agents", "memory"]} for slug, title in titles.items()}
    posts["b"]["deep_content"] = "[see A](/blog/a?view=deep)"
    assert link_candidates(posts) == [{"slug": "a", "target": "b",
                                       "tags": ["agents", "memory"], "reverse_link": True}]
