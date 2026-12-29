"""Admin operational summaries use configured stores and never export research text."""

import json
import sqlite3

import pytest

from routers.admin_costs import with_costs


def test_usage_rates_are_exact_per_model_and_do_not_guess_missing_prices(monkeypatch):
    result = {"by_stage": [
        dict(model="one", calls=2, prompt_tokens=100, completion_tokens=10, cached_tokens=40),
        dict(model="one", calls=1, prompt_tokens=20, completion_tokens=5),
    ], "metric_definitions": {}}
    key = "ADMIN_LLM_PRICES_USD_PER_MILLION"
    monkeypatch.delenv(key, raising=False)
    assert with_costs(result)["estimated_usd"] is None
    monkeypatch.setenv(key, '{"one":{"input":2,"cached":1,"output":4}}')
    assert with_costs(result)["estimated_usd"] == pytest.approx(0.00026)
    assert result["by_model"][0]["calls"] == 3
    result["by_stage"].append(dict(model="two", calls=1, prompt_tokens=90, completion_tokens=8))
    assert with_costs(result)["estimated_usd"] is None
    assert result["by_model"][1]["estimated_usd"] is None


@pytest.mark.asyncio
async def test_admin_diagnostics_uses_active_db_and_does_not_create_missing_stores(
    tmp_path, client, auth_headers, monkeypatch
):
    from routers.deps import storage

    monkeypatch.setattr(storage, "DATA_DIR", tmp_path)
    with sqlite3.connect(tmp_path / "conversations.db") as db:
        db.execute("CREATE TABLE research_projects(name TEXT)")
        db.execute("INSERT INTO research_projects VALUES ('private-project-name')")
    path = "/api/admin/diagnostics"
    assert (await client.get(path)).status_code == 401
    response = await client.get(path, headers=auth_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["counts"]["research_projects"] == 1
    assert body["counts"]["conversations"] == -2
    assert body["counts"]["papers"] == -1
    assert not (tmp_path / "papers.db").exists()
    assert "private-project-name" not in response.text
    assert "registered_users" not in body and "bookmark_usernames" not in body


@pytest.mark.asyncio
async def test_content_reports_damaged_files_without_returning_bodies(
    tmp_path, client, auth_headers, monkeypatch
):
    from routers import samples, blog, curriculum
    from src.analytics.ga4_bigquery_sync import ensure_analytics_db
    from src.analytics.ga4_bigquery_sync import utc_now_iso

    monkeypatch.setattr(samples, "SAMPLES_DIR", tmp_path / "samples")
    samples.SAMPLES_DIR.mkdir()
    (samples.SAMPLES_DIR / "broken.json").write_text("{")
    (samples.SAMPLES_DIR / "doc.json").write_text(json.dumps(
        dict(id="one", title="Sample", slug="doc", asof="2026-07-08", question="private-text", turns=[{}])
    ))
    monkeypatch.setattr(blog, "POSTS_FILE", tmp_path / "posts.json")
    blog.POSTS_FILE.write_text(json.dumps({"posts": [
        dict(slug="p1", title="Published", published=True, category="paper-review", content="private-text"),
        dict(slug="p2", title="Draft", published=False, content="private-text"),
    ]}))
    monkeypatch.setattr(curriculum, "CURRICULA_DIR", tmp_path / "courses")
    curriculum.CURRICULA_DIR.mkdir()
    (curriculum.CURRICULA_DIR / "index.json").write_text(json.dumps({"curricula": [
        dict(id="cs224n", name="Intro", total_papers=2), dict(id="mine", name="private-text", owner="alice"),
    ]}))
    (curriculum.CURRICULA_DIR / "cs224n.json").write_text('{"modules":[]}')
    path = "/api/admin/content"
    assert (await client.get(path)).status_code == 401
    assert (await client.get(path+"?days=1", headers=auth_headers)).status_code == 400
    analytics = tmp_path / "empty.db"
    monkeypatch.setenv("ANALYTICS_DB_PATH", str(analytics))
    response = await client.get(path, headers=auth_headers)
    assert response.status_code == 200, response.text
    assert "private-text" not in response.text and "alice" not in response.text
    data = response.json()
    assert data["issues"]["sample"] == 1
    assert {row["kind"] for row in data["items"]} == {"blog", "review", "sample", "course"}
    assert all(row["views"] is None for row in data["items"])
    assert not analytics.exists()
    ensure_analytics_db(analytics)
    now = utc_now_iso()
    with sqlite3.connect(analytics) as db:
        db.execute("""INSERT INTO app_analytics_events(client_id,session_id,event_name,page_path,created_at,received_at)
            VALUES('browser','session','page_view','/blog/p1',?,?)""", (now, now))
    rows = (await client.get(path, headers=auth_headers)).json()["items"]
    assert next(item for item in rows if item["slug"] == "p1")["views"] == 1
    assert next(item for item in rows if item["slug"] == "p2")["published"] is False


@pytest.mark.asyncio
async def test_admin_evaluations_exclude_self_checks_and_raw_text(client, auth_headers, tmp_path, monkeypatch):
    from routers.deps import storage

    monkeypatch.setattr(storage, "DATA_DIR", tmp_path)
    root = tmp_path / "evaluations"
    root.mkdir()
    path = "/api/admin/evaluations"
    assert (await client.get(path)).status_code == 401
    run = dict(mode="live", name="one", family="meaning", calls=3, models=["test-model"] * 3,
               turn_answers=["private-body"] * 3, output_score=0.25, attribution_score=0.5, context_score=1)
    for idx, row in enumerate([run, {**run, "mode": "offline-reference"}, {**run, "output_score": 2},
                               {**run, "models": ["m1", "m1", "m2"]}, {"calls": 1}]):
        (root / f"research-continuity-live-{idx}.jsonl").write_text(json.dumps(row))
    response = await client.get(path, headers=auth_headers)
    assert response.status_code == 200, response.text
    assert "private-body" not in response.text and "context_score" not in response.text
    body = response.json()
    assert len(body["runs"]) == 1 and body["excluded"] == 4
    assert body["runs"][0]["output_score"] == 0.25


@pytest.mark.asyncio
async def test_stale_member_action_cannot_target_a_reused_username(client, auth_headers):
    from routers.deps.storage import _get_user_db, _get_conversation_db

    db = _get_user_db()
    inc = db.create_account("reader", {"role": "user"})["account_incarnation"]
    _get_conversation_db().write_project("reader", inc, {"name": "private", "entries": []})
    path = "/api/admin/users"
    listing = (await client.get(path, headers=auth_headers)).json()
    target = next(u for u in listing["users"] if u["username"] == "reader")
    version = target["account_version"]
    assert version != inc and target["project_count"] == 1
    db.begin_delete("reader", inc)
    db.finish_delete("reader", inc, cleanup_succeeded=False)
    pending = (await client.get(path, headers=auth_headers)).json()["pending_cleanup"]
    assert pending == [{"username": "reader", "account_version": version}]
    db.finish_delete("reader", inc, cleanup_succeeded=True)
    db.create_account("reader", {"role": "user"})
    changed = await client.patch(path + "/reader/role", headers=auth_headers,
                                 json={"role": "admin", "expected_version": version})
    removed = await client.delete(path + "/reader", headers={**auth_headers, "X-Account-Version": version})
    assert changed.status_code == removed.status_code == 409
    assert db.get("reader")["role"] == "user"
