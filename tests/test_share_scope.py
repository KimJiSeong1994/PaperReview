"""Consent is scoped to the selected fields and, by default, a point in time."""

from datetime import datetime, timedelta
import sqlite3

import pytest

from routers.deps.storage import _get_bookmark_db

pytestmark = pytest.mark.asyncio


async def _create(client, headers):
    result = await client.post("/api/bookmarks", json={
        "title": "논문 비교", "session_id": "session", "query": "private query",
        "report_markdown": "first report", "papers": [{"title": "Paper", "authors": ["Author"]}],
    }, headers=headers)
    assert result.status_code == 200
    key = result.json()["id"]
    db = _get_bookmark_db()
    row = db.get_by_id(key)
    row.update(notes="personal note", highlights=[
        {"id": "internal", "text": "finding", "memo": "personal memo", "extra": "private"},
    ], private_metadata="never share")
    row["papers"][0].update(internal_metadata="do not share", doc_id="secret")
    db.upsert(row)
    return key


async def test_snapshot_defaults_hide_private_data_and_survive_later_edits(client, auth_headers):
    key = await _create(client, auth_headers)
    path = f"/api/bookmarks/{key}/share"
    link = (await client.post(path, headers=auth_headers, json={})).json()
    assert link["mode"] == "snapshot"
    db = _get_bookmark_db()
    row = db.get_by_id(key)
    row.update(title="new title", report="second", report_markdown="second", notes="edited")
    db.upsert(row)
    public = (await client.get("/api/shared/" + link["token"])).json()
    assert public["title"] == "논문 비교" and public["report_markdown"] == "first report"
    assert public["papers"] == [{"title": "Paper", "authors": ["Author"]}]
    assert set(public) == {"title", "created_at", "report_markdown", "papers", "num_papers"}
    assert "first report" not in str(db.get_by_username(row["username"], include_reports=False))
    assert (await client.delete(path, headers=auth_headers)).status_code == 200
    assert (await client.get("/api/shared/" + link["token"])).status_code == 404
    with sqlite3.connect(db._db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM bookmark_share_snapshots WHERE bookmark_id=?", (key,)).fetchone()[0] == 0


async def test_live_sharing_and_notes_require_separate_consent(client, auth_headers):
    key = await _create(client, auth_headers)
    path = f"/api/bookmarks/{key}/share"
    settings = {"mode": "live", "include_highlights": True, "include_report": False, "expires_in_days": 7}
    preview = await client.post(path + "/preview", json=settings, headers=auth_headers)
    assert preview.status_code == 200
    assert "share" not in _get_bookmark_db().get_by_id(key)
    first = (await client.post(path, json=settings, headers=auth_headers)).json()
    url = "/api/shared/" + first["token"]
    public = (await client.get(url)).json()
    assert public == preview.json()["content"]
    assert "notes" not in public and "report_markdown" not in public
    assert public["highlights"][0]["text"] == "finding"
    assert "memo" not in public["highlights"][0] and "extra" not in public["highlights"][0]
    db = _get_bookmark_db()
    row = db.get_by_id(key)
    row["highlights"][0].update(text="second", memo="still private")
    db.upsert(row)
    changed = (await client.get(url)).json()
    assert changed["highlights"][0]["text"] == "second"
    assert "still private" not in str(changed)
    stale = await client.post(path, headers=auth_headers, json={**settings, "preview_revision": preview.json()["revision"]})
    assert stale.status_code == 409
    assert (await client.get(url)).status_code == 200
    second = (await client.post(path, headers=auth_headers, json={
        **settings, "include_highlight_memos": True, "include_notes": True, "include_papers": False,
    })).json()
    assert (await client.get(url)).status_code == 404
    new = (await client.get("/api/shared/" + second["token"])).json()
    assert new["notes"] == "personal note" and new["highlights"][0]["memo"] == "still private"
    assert new["papers"] == [] and new["num_papers"] == 0


async def test_legacy_shares_are_filtered_and_malformed_or_expired_links_fail_closed(client, auth_headers):
    key = await _create(client, auth_headers)
    db = _get_bookmark_db()
    row = db.get_by_id(key)
    for date, code in [((datetime.now() + timedelta(days=2)).isoformat(), 200),
                       ((datetime.now() - timedelta(days=2)).isoformat(), 410), ("invalid", 410)]:
        row["share"] = {"token": "sh_legacy", "expires_at": date}
        db.upsert(row)
        result = await client.get("/api/shared/sh_legacy")
        assert result.status_code == code
        assert "personal" not in result.text and "private" not in result.text


async def test_invalid_options_are_rejected(client, auth_headers):
    key = await _create(client, auth_headers)
    for invalid in [{"expires_in_days": 0}, {"include_highlight_memos": True}, {"include_notes": "yes"},
                    {"include_report": False, "include_papers": False}, {"mode": "anything"}]:
        result = await client.post(f"/api/bookmarks/{key}/share", json=invalid, headers=auth_headers)
        assert result.status_code == 422


async def test_deleting_bookmark_cleans_up_snapshot_and_public_link(client, auth_headers):
    key = await _create(client, auth_headers)
    path = f"/api/bookmarks/{key}"
    link = (await client.post(path + "/share", headers=auth_headers, json={})).json()
    public = await client.get("/api/shared/" + link["token"])
    assert public.headers["cache-control"] == "private, no-store"
    assert (await client.delete(path, headers=auth_headers)).status_code == 200
    assert (await client.get("/api/shared/" + link["token"])).status_code == 404
    with sqlite3.connect(_get_bookmark_db()._db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM bookmark_share_snapshots WHERE bookmark_id=?", (key,)).fetchone()[0] == 0


async def test_snapshot_does_not_fall_back_to_live_content_if_missing(client, auth_headers):
    key = await _create(client, auth_headers)
    link = (await client.post(f"/api/bookmarks/{key}/share", headers=auth_headers, json={})).json()
    with sqlite3.connect(_get_bookmark_db()._db_path) as conn:
        conn.execute("DELETE FROM bookmark_share_snapshots WHERE bookmark_id=?", (key,))
    assert (await client.get("/api/shared/" + link["token"])).status_code == 410
