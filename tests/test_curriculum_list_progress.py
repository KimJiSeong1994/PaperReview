"""GET /api/curricula reports the signed-in reader's per-course ``read_count``."""

from pathlib import Path

import pytest
from filelock import FileLock

import routers.curriculum as curriculum


def _stat(path: Path):
    return path.stat().st_mtime_ns if path.exists() else None


async def _listing(client, headers=None) -> dict:
    res = await client.get("/api/curricula", headers=headers)
    assert res.status_code == 200
    return {c["id"]: c for c in res.json()["curricula"]}


@pytest.mark.asyncio
async def test_list_includes_read_count_only_for_signed_in_user(
    client, auth_headers, tmp_path, monkeypatch
):
    real_file = curriculum.PROGRESS_FILE.resolve()
    real_before = _stat(real_file)
    progress_file = tmp_path / "curriculum_progress.json"
    monkeypatch.setattr(curriculum, "PROGRESS_FILE", progress_file)
    monkeypatch.setattr(curriculum, "_progress_lock", FileLock(str(progress_file) + ".lock"))

    async def mark(paper_id: str, read: bool):
        res = await client.patch(
            "/api/curricula/cs224w/progress",
            json={"paper_id": paper_id, "read": read},
            headers=auth_headers,
        )
        assert res.status_code == 200

    for paper_id in ("paper-a", "paper-b", "paper-a"):
        await mark(paper_id, True)
    courses = await _listing(client, auth_headers)
    assert courses["cs224w"]["read_count"] == 2
    assert courses["cs224n"]["read_count"] == 0

    await mark("paper-a", False)
    assert (await _listing(client, auth_headers))["cs224w"]["read_count"] == 1

    anonymous = await _listing(client)
    assert {"cs224w", "cs224n"} <= anonymous.keys()
    assert all("read_count" not in c for c in anonymous.values())

    assert progress_file.exists()
    assert _stat(real_file) == real_before


@pytest.mark.asyncio
async def test_list_survives_a_progress_file_of_the_wrong_shape(
    client, auth_headers, tmp_path, monkeypatch
):
    progress_file = tmp_path / "curriculum_progress.json"
    monkeypatch.setattr(curriculum, "PROGRESS_FILE", progress_file)
    monkeypatch.setattr(curriculum, "_progress_lock", FileLock(str(progress_file) + ".lock"))

    for text in ("null", "[]"):
        progress_file.write_text(text, encoding="utf-8")
        courses = await _listing(client, auth_headers)
        assert {"cs224w", "cs224n"} <= courses.keys()
        assert all("read_count" not in c for c in courses.values())
