"""A saved evidence key must never become an alternative route to private text."""

import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from app.assistant.project_evidence import collect_evidence, resolve_cards
from routers import bookmarks, conversations, reviews
from routers.deps.auth import AuthenticatedPrincipal
from src.storage.conversation_db import ConversationDB


ALICE = AuthenticatedPrincipal("alice", "first-account")
BOB = AuthenticatedPrincipal("bob", "other-account")
REVIEW = {"kind": "review", "id": "review-1"}
BOOKMARK = {"kind": "bookmark", "id": "item-1"}
CONTROLS = {"dataset": "D", "split": "test", "model": "M", "budget": "k=5", "protocol": "explicit"}


@pytest.fixture
def library(tmp_path, monkeypatch):
    db = ConversationDB(tmp_path / "conversations.db")
    monkeypatch.setattr(conversations, "_get_conversation_db", lambda: db)
    return db


def _document(db, pages):
    doc = db.add_document(ALICE.username, ALICE.account_incarnation, "Private data", pages,
                          len(pages), max_documents=20)
    return {"kind": "document", "id": doc["id"]}


@pytest.fixture
def review(monkeypatch):
    detail = {
        "session_id": REVIEW["id"],
        "claims": [{
            "id": "c1", "source_paper_id": "A", "text": "Control Recall is 82.5%.",
            "verification_method": "table_cell", "verification_status": "verified",
            "evidence": "Control | Recall | 82.5%",
            "evidence_source": {
                "paper_id": "A", "scope": "full_text", "table": "Table 4", "page": 3,
                "row": "Control", "column": "Recall", "value": "82.5%",
                "conditions": {**CONTROLS, "private": "hidden"},
            },
        }],
    }

    def owned(sid, principal):
        assert sid == REVIEW["id"]
        if principal != ALICE:
            raise HTTPException(404)
        return {"id": sid, "title": "Study", "report_markdown": "Background discussion."}

    async def verification(sid, principal):
        assert sid == REVIEW["id"] and principal == ALICE
        return detail

    monkeypatch.setattr(reviews, "resolve_owned_completed_review", owned)
    monkeypatch.setattr(reviews, "get_verification_detail", verification)
    return detail


@pytest.mark.asyncio
async def test_mixed_question_prefers_matched_evidence_and_redacts_missing(library, review, monkeypatch):
    pages = [f"Background {i}." for i in range(13)] + ["Measured latency is 2 ms."]
    doc = _document(library, pages)
    bookmark = {
        "title": "Introduction", "papers": [{"title": "Paper", "abstract": "Latency was measured."}],
        "notes": "never disclosed", "report_markdown": "# Introduction\n\n**Year**: 2026\n",
    }

    def owned(key, principal):
        if principal != ALICE or key != BOOKMARK["id"]:
            raise HTTPException(404)
        return bookmark

    monkeypatch.setattr(bookmarks, "_get_owned", owned)
    deleted = {"kind": "bookmark", "id": "gone"}
    refs = [doc, deleted, BOOKMARK, REVIEW]
    rows = await collect_evidence(ALICE, refs, "지연 시간은?")
    assert [row["id"] for row in rows] == [ref["id"] for ref in refs]
    assert rows[1] == {**deleted, "title": "", "status": "unavailable", "passages": []}
    assert len(rows[0]["passages"]) == 6
    late = rows[0]["passages"][0]
    assert late["page"] == 14 and late["text"] == pages[-1]
    assert rows[2]["passages"][0]["type"] == "abstract"
    assert "never disclosed" not in json.dumps(rows)
    assert rows[3]["passages"][0]["type"] == "table_cell"
    card = {**doc, "key": late["key"]}
    assert late not in (await collect_evidence(ALICE, [doc], ""))[0]["passages"]
    assert await resolve_cards(ALICE, [card, card, {**BOOKMARK, "key": late["key"]}]) == [late, late, None]

    for other in [BOB, AuthenticatedPrincipal("alice", "new-account")]:
        assert await collect_evidence(other, refs, "") == [
            {**ref, "title": "", "status": "unavailable", "passages": []} for ref in refs
        ]
        assert await resolve_cards(other, [card]) == [None]
    library.delete_document(doc["id"], ALICE.username, ALICE.account_incarnation)
    assert await resolve_cards(ALICE, [card]) == [None]


@pytest.mark.asyncio
async def test_expired_document_never_renews_and_cards_are_grouped(library, monkeypatch):
    doc = _document(library, ["first", "", "second " * 100])
    row, = await collect_evidence(ALICE, [doc], "")
    assert all(0 < len(p["text"]) <= 520 and p["page"] != 2 for p in row["passages"])
    refs = [{**doc, "key": p["key"]} for p in row["passages"]]
    assert len(refs) >= 2
    original = library.use_document
    reads = []

    def tracked(*args):
        reads.append(args)
        return original(*args)

    monkeypatch.setattr(library, "use_document", tracked)
    titles = {}
    assert await resolve_cards(ALICE, refs, titles=titles) == row["passages"]
    assert titles == {("document", doc["id"]): "Private data"}
    assert len(reads) == 1
    with library._connect() as conn:
        conn.execute("UPDATE documents SET last_used_at = ?", (
            (datetime.now(timezone.utc) - timedelta(days=31)).isoformat(),
        ))
    titles = {}
    assert await resolve_cards(ALICE, refs, titles=titles) == [None] * len(refs)
    assert titles == {}
    assert library.list_documents(ALICE.username, ALICE.account_incarnation) == []


@pytest.mark.asyncio
async def test_verified_cell_has_bounded_location_and_changed_data_invalidates_it(review):
    row, = await collect_evidence(ALICE, [REVIEW], "")
    found = row["passages"][0]
    assert found["type"] == "table_cell" and found["verification_status"] == "verified"
    assert found["text"] == "Control | Recall | 82.5%"
    assert found["conditions"] == CONTROLS and found["page"] == 3 and found["paper_id"] == "A"
    card = {**REVIEW, "key": found["key"]}
    assert await resolve_cards(ALICE, [card]) == [found]
    review["claims"][0]["evidence_source"]["conditions"]["budget"] = "k=10"
    assert await resolve_cards(ALICE, [card]) == [None]
    review["session_id"] = "wrong"
    assert (await collect_evidence(ALICE, [REVIEW], ""))[0]["status"] == "unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [
    "scope", "paper_id", "value", "unit", "evidence", "status", "method", "duplicate", "conflict", "page",
])
async def test_untrusted_evidence_never_enters_numeric_comparisons(review, change):
    claim = review["claims"][0]
    source = claim["evidence_source"]
    if change == "scope":
        source["scope"] = "abstract"
    elif change == "paper_id":
        source["paper_id"] = "different"
    elif change == "value":
        claim["text"] = "Control Recall is 73.4%."
    elif change == "unit":
        claim["text"] = "Control Recall is 82.5 ms."
    elif change == "evidence":
        claim["evidence"] = "Control | Recall | 92.5%"
    elif change == "status":
        claim["verification_status"] = "contradicted"
    elif change == "method":
        claim["verification_method"] = "model"
    elif change == "duplicate":
        review["claims"].append(dict(claim))
    elif change == "conflict":
        review["cross_references"] = [{"relation": "contradicts", "claim_b": {"id": "c1"}}]
    elif change == "page":
        source["page"] = -1
        source["table"] = ""
    row, = await collect_evidence(ALICE, [REVIEW], "")
    assert not any(p["type"] == "table_cell" or p.get("verification_status") == "verified"
                   for p in row["passages"])
    if change == "page":
        assert "page" not in row["passages"][0]


@pytest.mark.asyncio
async def test_review_verbatim_only_when_the_claim_and_quote_match(review):
    claim = review["claims"][0]
    claim.update(verification_method="verbatim", evidence=claim["text"])
    row, = await collect_evidence(ALICE, [REVIEW], "")
    assert row["passages"][0]["type"] == "verbatim"
    claim["evidence"] = "Different text"
    row, = await collect_evidence(ALICE, [REVIEW], "")
    assert all(p["type"] != "verbatim" for p in row["passages"])


@pytest.mark.asyncio
async def test_invalid_selection_no_authorization_bypass(monkeypatch):
    for invalid in ([], [REVIEW] * 5):
        with pytest.raises(HTTPException) as exc:
            await collect_evidence(ALICE, invalid, "")
        assert exc.value.status_code == 422
    bad = [{"kind": "other", "id": "x"}, {"kind": "bookmark", "id": " "}]
    assert all(row["status"] == "unavailable" for row in await collect_evidence(ALICE, bad, ""))
    assert await resolve_cards(ALICE, [{**BOOKMARK, "key": "invalid"}, {"key": "a" * 64}]) == [None, None]
    monkeypatch.setattr(bookmarks, "_get_owned", lambda *_: {
        "title": "title", "report_markdown": "# title\n\n**Authors**: A\n",
    })
    row, = await collect_evidence(ALICE, [BOOKMARK], "")
    assert row["status"] == "empty" and not row["passages"]

    def disabled(*_):
        raise HTTPException(401, "account disabled")

    monkeypatch.setattr(bookmarks, "_get_owned", disabled)
    with pytest.raises(HTTPException) as exc:
        await collect_evidence(ALICE, [BOOKMARK], "")
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_owned_review_workspace_and_bookmark_round_trip(client, auth_headers, monkeypatch, tmp_path):
    from routers.deps.storage import _get_user_db
    from tests.test_bookmark_user_scoped_access import _auth

    _auth("other-evidence-owner")

    def principal(username):
        return AuthenticatedPrincipal(username, _get_user_db().get(username)["account_incarnation"])

    owner = principal("test-admin")
    other = principal("other-evidence-owner")
    created = await client.post("/api/bookmarks/from-paper", headers=auth_headers, json={
        "title": "Saved paper", "context": "The retrieval budget was 150 tokens.",
    })
    assert created.status_code == 200
    saved = {"kind": "bookmark", "id": created.json()["id"]}
    (tmp_path / "reports").mkdir()
    (tmp_path / "verifications").mkdir()
    (tmp_path / "reports" / "report.md").write_text("A private review.")
    quote = "The budget was 150 tokens."
    claim = {
        "id": "claim-11", "source_paper_id": "p", "text": quote,
        "verification_status": "verified", "verification_method": "verbatim", "evidence": quote,
        "evidence_source": {"paper_id": "p", "scope": "full_text", "page": 4},
    }
    (tmp_path / "verifications" / "claims_1.json").write_text(json.dumps({"claims": [claim]}))
    monkeypatch.setitem(reviews.review_sessions, REVIEW["id"], {
        "username": owner.username, "account_incarnation": owner.account_incarnation,
        "workspace_path": str(tmp_path), "status": "completed", "report_available": True,
        "papers_data": [{"title": "Reviewed paper"}],
    })
    rows = await collect_evidence(owner, [saved, REVIEW], "budget")
    assert all(row["status"] == "ready" for row in rows)
    first = rows[1]["passages"][0]
    assert first["type"] == "verbatim" and first["text"] == quote and first["page"] == 4
    references = [{**ref, "key": row["passages"][0]["key"]} for ref, row in zip([saved, REVIEW], rows)]
    assert await resolve_cards(other, references) == [None, None]
    assert (await resolve_cards(owner, references))[1] == first


@pytest.mark.asyncio
async def test_multi_paper_title_tracks_the_verified_source_and_ambiguity_blocks_arithmetic(review, monkeypatch):
    papers = [{"title": "Unrelated first paper", "arxiv_id": "B"},
              {"title": "The actual source", "arxiv_id": "A", "doc_id": "secondary", "abstract": "Recall experiment."}]
    monkeypatch.setattr(reviews, "resolve_owned_completed_review",
                        lambda *_: {"title": papers[0]["title"], "papers": papers})
    result, = await collect_evidence(ALICE, [REVIEW], "Recall")
    assert result["title"] != papers[0]["title"]
    cell, abstract = result["passages"]
    assert cell["type"] == "table_cell" and cell["paper_title"] == papers[1]["title"]
    assert cell["paper_id"] == abstract["paper_id"] == "A"
    for identity in ["A", "unknown"]:
        papers[0]["arxiv_id"] = identity
        if identity == "unknown":
            papers[1]["arxiv_id"] = "unknown-2"
        row, = await collect_evidence(ALICE, [REVIEW], "Recall")
        assert not any(p["type"] == "table_cell" for p in row["passages"])
        assert await resolve_cards(ALICE, [{**REVIEW, "key": cell["key"]}]) == [None]
