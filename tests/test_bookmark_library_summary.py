"""Saved-library summary fields stay small, opt-in and bibliography-only."""

import pytest


async def _bookmark(client, headers: dict, *, papers: list[dict]) -> str:
    response = await client.post(
        "/api/bookmarks",
        headers=headers,
        json={
            "session_id": "library-summary",
            "title": "Saved library item",
            "query": "private query",
            "papers": papers,
            "report_markdown": "private report body",
            "topic": "Library",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


@pytest.mark.asyncio
async def test_saved_library_summary_is_opt_in_and_normalizes_bibliography(
    client, auth_headers
):
    bookmark_id = await _bookmark(client, auth_headers, papers=[{
        "paper_title": "  Evidence Paper  ",
        "authors": [
            {"display_name": "Ada Lovelace"},
            {"author_name": "Grace Hopper"},
            "  Alan Turing  ",
            *[{"name": f"Author {index}"} for index in range(20)],
        ],
        "year": " 2026 ",
        "journal": "Journal of Evidence",
        "DOI": "https://doi.org/10.1234/EVIDENCE",
        "landing_page_url": "https://example.org/paper",
        "pdfUrl": "https://example.org/paper.pdf",
        "arxivId": "2601.12345",
        "abstract": "must not appear",
        "workspace_path": "/private/path",
    }])
    notes = await client.patch(
        f"/api/bookmarks/{bookmark_id}/notes",
        headers=auth_headers,
        json={"notes": "  personal memo  ", "highlights": [{"id": "h1"}, {"id": "h2"}]},
    )
    assert notes.status_code == 200, notes.text

    compact = await client.get("/api/bookmarks", headers=auth_headers)
    item = compact.json()["bookmarks"][0]
    for field in ("paper_summary", "has_memo", "highlight_count"):
        assert field not in item

    response = await client.get("/api/bookmarks?include_links=true", headers=auth_headers)
    item = response.json()["bookmarks"][0]
    assert item["paper_summary"] == {
        "title": "Evidence Paper",
        "authors": ["Ada Lovelace", "Grace Hopper", "Alan Turing", *[
            f"Author {index}" for index in range(7)
        ]],
        "year": "2026",
        "venue": "Journal of Evidence",
        "doi": "10.1234/EVIDENCE",
        "url": "https://example.org/paper",
        "pdf_url": "https://example.org/paper.pdf",
        "arxiv_id": "2601.12345",
    }
    assert item["has_memo"] is True
    assert item["highlight_count"] == 2
    encoded = str(item)
    assert "private report body" not in encoded
    assert "personal memo" not in encoded
    assert "must not appear" not in encoded
    assert "/private/path" not in encoded


@pytest.mark.asyncio
async def test_saved_library_summary_tolerates_imperfect_and_multi_paper_records(
    client, auth_headers
):
    weak_id = await _bookmark(client, auth_headers, papers=[{
        "title": 42,
        "author": {"name": "One Author"},
        "year": {"unexpected": True},
        "venue": ["invalid"],
    }])
    multi_id = await _bookmark(client, auth_headers, papers=[
        {"title": "One"}, {"title": "Two"},
    ])

    response = await client.get("/api/bookmarks?include_links=true", headers=auth_headers)
    by_id = {item["id"]: item for item in response.json()["bookmarks"]}
    assert by_id[weak_id]["paper_summary"] == {
        "title": "",
        "authors": ["One Author"],
        "year": "",
        "venue": "",
        "doi": "",
        "url": "",
        "pdf_url": "",
        "arxiv_id": "",
    }
    assert by_id[weak_id]["has_memo"] is False
    assert by_id[weak_id]["highlight_count"] == 0
    assert by_id[multi_id]["paper_summary"] is None
