"""The manuscript record through the authenticated routes: claims, anchored review rounds, responses."""
import json

import pytest

from routers.deps.middleware import limiter
from routers.deps.storage import _get_conversation_db
from src.storage import manuscripts
from tests import test_project_workspace as notebook
from tests.test_bookmark_user_scoped_access import _auth

pytestmark = pytest.mark.asyncio
study = notebook.study
model = notebook.model
CLAIM = "Routing by question type raises accuracy without losing unanswerable questions."
DRAFT = [
    "# Selective retrieval\n\n## Abstract\nWe route 24 questions by type. " + CLAIM
    + "\n\n## 1. Introduction\nGraph retrieval helps temporal questions. TODO cite the benchmark.",
    "## 4. Results\nAccuracy rose on the 24 held-out questions.\n\n## Limitations\nOne corpus only.\n\n## References\n[1] A.",
]
FINDING = {"role": "method", "check": "M10", "severity": "major", "basis": "verified",
           "quote": "Accuracy rose on the 24 held-out questions.", "comment": "No interval is reported.",
           "suggestion": "Report the paired interval."}


@pytest.fixture(autouse=True)
def limits():
    limiter.reset()
    yield
    limiter.reset()


async def _draft(client, headers, pages=DRAFT):
    saved = await client.post("/api/documents", headers=headers, json={"title": "Draft", "pages": pages, "page_count": len(pages)})
    assert saved.status_code == 201, saved.text
    return saved.json()["id"]


async def _call(client, headers, method, url, status=200, **options):
    result = await client.request(method, url, headers=headers, **options)
    assert result.status_code == status, (result.status_code, result.text[:300])
    assert result.headers["cache-control"] == "private, no-store"
    return result.json()


async def test_claims_anchored_rounds_responses_and_a_new_version(client, auth_headers, study, monkeypatch):
    book, sources = study
    url = book.removesuffix("/workspace") + "/manuscript"
    empty = await _call(client, auth_headers, "GET", url)
    assert empty["revision"] == 0 and empty["document"] is None
    assert [empty[k] for k in ("claims", "lint", "rounds")] == [[], [], []]
    refs = await notebook._references(client, auth_headers, study)
    cards = [{**ref, "note": ""} for ref in refs]
    assert (await client.put(book + "?revision=0", headers=auth_headers, json=notebook._body(sources, cards))).status_code == 200
    key = refs[0]["key"]
    draft = await _draft(client, auth_headers)
    claim = {"id": "c1", "text": "Selective routing helps.", "evidence": [key], "quote": CLAIM, "support": "표 2; runs/routing.tsv"}
    body = {"document_id": draft, "message": "Route by question type.", "claims": [claim]}
    saved = await _call(client, auth_headers, "PUT", url + "?revision=0", json=body)
    assert saved["revision"] == 1 and saved["document"]["available"] and saved["document"]["page_count"] == 2
    assert saved["claims"] == [{**claim, "page": 1}]
    assert [(f["check"], f["page"]) for f in saved["lint"]] == [("placeholder", 1)]
    assert (saved["blind"], saved["blind_review"]) == ("", False)
    await _call(client, auth_headers, "PUT", url + "?revision=0", 409, json=body)
    # Only what a save adds is verified: unknown evidence and a sentence the draft lacks are refused.
    for change in ({"evidence": ["0" * 64]}, {"quote": "A sentence the draft does not contain."}):
        await _call(client, auth_headers, "PUT", url + "?revision=1", 409, json={"claims": [{**claim, **change}]})

    review = {"revision": 1, "confirm": True, "team": "advisor", "label": "1차", "summary": "Scope the claim.",
              "findings": [FINDING, {**FINDING, "quote": "", "comment": "No baseline is named."}]}
    await _call(client, auth_headers, "POST", url + "/rounds", 422, json={**review, "confirm": False})
    await _call(client, auth_headers, "POST", url + "/rounds", 422, json={**review, "findings": [{**FINDING, "role": "chair"}]})
    invented = {**FINDING, "quote": "SECRET accuracy rose on every question."}
    refused = await _call(client, auth_headers, "POST", url + "/rounds", 422, json={**review, "findings": [FINDING, invented]})
    assert refused["detail"].startswith("2번 지적") and "SECRET" not in str(refused)
    malformed = await _call(client, auth_headers, "POST", url + "/rounds", 422, json={**review, "findings": [{**FINDING, "severity": "SECRET"}]})
    assert "SECRET" not in str(malformed)
    stored = await _call(client, auth_headers, "POST", url + "/rounds", json=review)
    item, = stored["rounds"]
    first, second = item["findings"]
    assert stored["revision"] == 2 and item["current"] and item["team"] == "advisor"
    assert (first["page"], first["present"], first["response"]) == (2, True, {"status": "open", "note": ""})
    assert (second["page"], second["present"]) == (None, None)
    # A lost response is retried with the same request. The round is not stored twice.
    assert await _call(client, auth_headers, "POST", url + "/rounds", json=review) == stored
    # Two copies of one request in flight: the one that read the record before the other saved is a retry too.
    read, late = manuscripts.read, []

    def before_the_save(db, project, owner):
        record = read(db, project, owner)
        if late:
            return record
        late.append(True)
        return {"revision": 1, "data": {**record["data"], "rounds": []}}
    monkeypatch.setattr(manuscripts, "read", before_the_save)
    assert await _call(client, auth_headers, "POST", url + "/rounds", json=review) == stored and late
    monkeypatch.setattr(manuscripts, "read", read)
    await _call(client, auth_headers, "POST", url + "/rounds", 409, json={**review, "label": "다른 검토"})
    # The same content sent from a later, stale revision is a new request, not a retry.
    await _call(client, auth_headers, "POST", url + "/rounds", 409, json={**review, "revision": 0})

    reply = {first["id"]: {"status": "fixed", "note": "Added the interval."}}
    answered = await _call(client, auth_headers, "PUT", url + "?revision=2", json={"responses": reply})
    assert answered["rounds"][0]["findings"][0]["response"] == reply[first["id"]]
    # The retry is still recognised after another save moved the record on.
    again = await _call(client, auth_headers, "POST", url + "/rounds", json=review)
    assert again["revision"] == 3 and len(again["rounds"]) == 1
    assert answered["claims"] == saved["claims"] and answered["message"] == "Route by question type."
    await _call(client, auth_headers, "PUT", url + "?revision=3", 409, json={"responses": {"unknown": reply[first["id"]]}})

    # A new version without the reviewed sentences: the record says so and refuses nothing.
    revised = await _draft(client, auth_headers, [DRAFT[0].replace(CLAIM, "Routing helps temporal questions."),
                                                  DRAFT[1].replace("rose", "rose by 8 points")])
    current = await _call(client, auth_headers, "PUT", url + "?revision=3", json={"document_id": revised})
    assert current["rounds"][0]["current"] is False
    assert [f["present"] for f in current["rounds"][0]["findings"]] == [False, None]
    assert current["claims"][0]["page"] is None
    assert ("claim", "major") in {(f["check"], f["severity"]) for f in current["lint"]}

    stranger = _auth("other-author")
    for method, path, options in (("GET", url, {}), ("PUT", url + "?revision=4", {"json": {"message": "x"}}),
                                  ("POST", url + "/rounds", {"json": {**review, "revision": 4}}),
                                  ("DELETE", url + "/rounds/" + item["id"] + "?revision=4", {})):
        await _call(client, stranger, method, path, 404, **options)
    raw = _get_conversation_db()._read("SELECT document FROM project_manuscripts", ())[0][0]
    assert "TODO cite the benchmark" not in raw and json.loads(raw)["document_id"] == revised
    removed = await _call(client, auth_headers, "DELETE", url + "/rounds/" + item["id"] + "?revision=4")
    assert removed["rounds"] == [] and removed["revision"] == 5
    await _call(client, auth_headers, "DELETE", url + "/rounds/" + item["id"] + "?revision=5", 404)
    project = url.removesuffix("/manuscript")
    assert (await client.delete(project + "?revision=1", headers=auth_headers)).status_code == 200
    assert _get_conversation_db()._read("SELECT project_id FROM project_manuscripts", ()) == []


async def test_review_without_a_draft_and_the_round_limit(client, auth_headers, study):
    url = study[0].removesuffix("/workspace") + "/manuscript"
    plan = {"revision": 0, "confirm": True, "team": "advisor",
            "findings": [{"role": "question", "severity": "critical", "basis": "inferred", "comment": "No refutable claim."}]}
    await _call(client, auth_headers, "POST", url + "/rounds", 409, json={**plan, "findings": [FINDING]})
    limiter.enabled = False  # the limit under test is the number of rounds, not requests per minute
    try:
        for revision in range(20):
            stored = await _call(client, auth_headers, "POST", url + "/rounds", json={**plan, "revision": revision, "label": str(revision)})
    finally:
        limiter.enabled = True
    assert len(stored["rounds"]) == 20 and stored["rounds"][0]["current"] is True  # still no draft
    assert [role["id"] for role in stored["roles"]["advisor"]][0] == "question" and stored["profiles"][0]["id"] == "general"
    full = await _call(client, auth_headers, "POST", url + "/rounds", 422, json={**plan, "revision": 20, "label": "21"})
    assert "20개" in full["detail"] and "내보낸 뒤" in full["detail"]
    rubric = await _call(client, auth_headers, "GET", url + "/rubric")
    roles = [role["id"] for role in rubric["teams"]["advisor"]]
    assert "question" in roles and all(role["checks"] for role in rubric["teams"]["advisor"])
    assert all(set(check["sources"]) <= set(rubric["sources"]) for team in rubric["teams"].values()
               for role in team for check in role["checks"])
    assert all(source["url"].startswith("https://") or source["url"].startswith("http://") for source in rubric["sources"].values())
    assert [role["id"] for role in rubric["teams"]["peer"]][-3:] == ["regression", "chair", "external"] and len(rubric["guards"]) > 8
    assert all(role["checks"] for role in rubric["teams"]["peer"])
    ids = [check["id"] for team in rubric["teams"].values() for role in team for check in role["checks"]]
    assert len(ids) == len(set(ids))
    # The checklist follows the submission type. An answer the current type hides survives later saves.
    general = {item["id"] for item in stored["checklist"]}
    assert "S6" in general and "S8" not in general  # not blind by default, so no anonymity items
    answer = {"checklist": {"S2": {"answer": "yes", "note": "DOI로 확인"}, "S6": {"answer": "no", "note": "keep me"}}}
    await _call(client, auth_headers, "PUT", url + "?revision=20", json=answer)
    korean = await _call(client, auth_headers, "PUT", url + "?revision=21", json={"profile": "kci"})
    shown = {item["id"]: item for item in korean["checklist"]}
    assert "S6K" in shown and "S6" not in shown and shown["S2"]["answer"] == "yes"
    assert korean["blind_review"] is True and "S8K" in shown and "S14K" in shown
    assert shown["S2"]["url"].startswith("https://") and shown["S2"]["source"]
    await _call(client, auth_headers, "PUT", url + "?revision=22", json={"checklist": {"S6K": {"answer": "yes"}}})
    # The author knows the venue better than the type does.
    open_review = await _call(client, auth_headers, "PUT", url + "?revision=23", json={"blind": "no"})
    assert open_review["blind_review"] is False and "S8K" not in {item["id"] for item in open_review["checklist"]}
    back = await _call(client, auth_headers, "PUT", url + "?revision=24", json={"profile": "general", "blind": "yes"})
    kept = {item["id"]: item for item in back["checklist"]}
    assert (kept["S6"]["answer"], kept["S6"]["note"]) == ("no", "keep me") and "S8" in kept
    await _call(client, auth_headers, "PUT", url + "?revision=25", 422, json={"checklist": {"NOPE": {"answer": "yes"}}})
    await _call(client, auth_headers, "PUT", url + "?revision=25", 422, json={"profile": "nope"})
    await _call(client, auth_headers, "PUT", url + "?revision=25", 422, json={"blind": "maybe"})
