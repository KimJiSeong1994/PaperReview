"""Private bookmark-to-conversation link contracts for the research library."""

import pytest

from tests.test_bookmark_user_scoped_access import _auth


async def _conversation(client, headers: dict, title: str = "Linked research") -> str:
    response = await client.post(
        "/api/conversations", headers=headers, json={"message": title}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _paper_bookmark(
    client, headers: dict, *, conversation_id: str | None = None, doi: str | None = None
) -> str:
    response = await client.post(
        "/api/bookmarks/from-paper",
        headers=headers,
        json={
            "title": "Linked paper",
            "authors": ["Researcher"],
            "doi": doi,
            "conversation_id": conversation_id,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


@pytest.mark.asyncio
async def test_link_fields_are_opt_in_and_use_only_strong_paper_identity(
    client, auth_headers
):
    conversation_id = await _conversation(client, auth_headers)
    linked_id = await _paper_bookmark(
        client,
        auth_headers,
        conversation_id=conversation_id,
        doi="10.1234/Linked.Key",
    )
    weak_id = await _paper_bookmark(client, auth_headers)

    default = await client.get("/api/bookmarks", headers=auth_headers)
    by_id = {item["id"]: item for item in default.json()["bookmarks"]}
    for field in ("source_conversation_ids", "manual_conversation_id", "paper_key"):
        assert field not in by_id[linked_id]

    linked = await client.get("/api/bookmarks?include_links=true", headers=auth_headers)
    by_id = {item["id"]: item for item in linked.json()["bookmarks"]}
    assert by_id[linked_id]["source_conversation_ids"] == [conversation_id]
    assert by_id[linked_id]["manual_conversation_id"] is None
    assert by_id[linked_id]["paper_key"] == "doi:10.1234/linked.key"
    assert by_id[weak_id]["paper_key"] is None


@pytest.mark.asyncio
async def test_manual_link_replaces_and_detaches_without_changing_save_sources(
    client, auth_headers
):
    first = await _conversation(client, auth_headers, "First")
    second = await _conversation(client, auth_headers, "Second")
    bookmark_id = await _paper_bookmark(client, auth_headers, conversation_id=first)

    attach = await client.patch(
        f"/api/bookmarks/{bookmark_id}/conversation",
        headers=auth_headers,
        json={"conversation_id": second},
    )
    assert attach.status_code == 200
    duplicate_save = await client.patch(
        f"/api/bookmarks/{bookmark_id}/conversation",
        headers=auth_headers,
        json={"conversation_id": first, "source": "save"},
    )
    assert duplicate_save.status_code == 200

    listing = await client.get(
        "/api/bookmarks?include_links=true", headers=auth_headers
    )
    item = next(b for b in listing.json()["bookmarks"] if b["id"] == bookmark_id)
    assert item["source_conversation_ids"] == [first]
    assert item["manual_conversation_id"] == second

    detach = await client.patch(
        f"/api/bookmarks/{bookmark_id}/conversation",
        headers=auth_headers,
        json={"conversation_id": None},
    )
    assert detach.status_code == 200
    listing = await client.get(
        "/api/bookmarks?include_links=true", headers=auth_headers
    )
    item = next(b for b in listing.json()["bookmarks"] if b["id"] == bookmark_id)
    assert item["source_conversation_ids"] == [first]
    assert item["manual_conversation_id"] is None

    cannot_clear_save = await client.patch(
        f"/api/bookmarks/{bookmark_id}/conversation",
        headers=auth_headers,
        json={"conversation_id": None, "source": "save"},
    )
    assert cannot_clear_save.status_code == 422


@pytest.mark.asyncio
async def test_link_target_must_be_owned_active_conversation(client):
    alice = _auth("bookmark-link-alice")
    bob = _auth("bookmark-link-bob")
    bob_conversation = await _conversation(client, bob, "Bob private conversation")
    alice_bookmark = await _paper_bookmark(client, alice)

    foreign = await client.patch(
        f"/api/bookmarks/{alice_bookmark}/conversation",
        headers=alice,
        json={"conversation_id": bob_conversation},
    )
    assert foreign.status_code == 404
    foreign_save = await client.post(
        "/api/bookmarks/from-paper",
        headers=alice,
        json={"title": "Foreign link", "conversation_id": bob_conversation},
    )
    assert foreign_save.status_code == 404

    alice_conversation = await _conversation(client, alice, "Alice archived")
    archived = await client.post(
        f"/api/conversations/{alice_conversation}/archive", headers=alice
    )
    assert archived.status_code == 200
    inactive = await client.patch(
        f"/api/bookmarks/{alice_bookmark}/conversation",
        headers=alice,
        json={"conversation_id": alice_conversation},
    )
    assert inactive.status_code == 404
    inactive_save = await client.post(
        "/api/bookmarks/from-paper",
        headers=alice,
        json={"title": "Archived link", "conversation_id": alice_conversation},
    )
    assert inactive_save.status_code == 404


@pytest.mark.asyncio
async def test_private_conversation_links_are_stripped_from_public_share(
    client, auth_headers
):
    conversation_id = await _conversation(client, auth_headers)
    bookmark_id = await _paper_bookmark(
        client, auth_headers, conversation_id=conversation_id, doi="10.1234/public"
    )
    manual = await _conversation(client, auth_headers, "Manual link")
    await client.patch(
        f"/api/bookmarks/{bookmark_id}/conversation",
        headers=auth_headers,
        json={"conversation_id": manual},
    )
    shared = await client.post(
        f"/api/bookmarks/{bookmark_id}/share",
        headers=auth_headers,
        json={"expires_in_days": 7},
    )
    assert shared.status_code == 200, shared.text

    public = await client.get(f"/api/shared/{shared.json()['token']}")
    assert public.status_code == 200
    assert "source_conversation_ids" not in public.json()
    assert "manual_conversation_id" not in public.json()
