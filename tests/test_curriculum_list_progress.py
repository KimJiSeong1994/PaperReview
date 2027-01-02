"""GET /api/curricula reports each course's weeks and the signed-in reader's ``read_count``."""

import json
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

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


@pytest.mark.asyncio
async def test_list_names_the_weeks_and_survives_unreadable_courses(client, tmp_path, monkeypatch):
    titles = (await _listing(client))["cs224n"]["module_titles"]
    assert len(titles) == 7
    assert titles[0] == "Word Vectors and Word Senses"
    assert titles[-1] == "Instruction Tuning and RLHF"

    def write(name: str, data) -> None:
        (tmp_path / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")

    monkeypatch.setattr(curriculum, "CURRICULA_DIR", tmp_path)
    monkeypatch.setattr(curriculum, "USER_INDEX_FILE", tmp_path / "user_index.json")
    ids = ("good", "missing", "broken", "shapeless")
    write("index", {"curricula": [{"id": name, "is_preset": True} for name in ids]})
    write("good", {"modules": [{"week": 1, "title": "first"}, {"week": 2, "title": "second"}]})
    (tmp_path / "broken.json").write_text("{", encoding="utf-8")
    write("shapeless", {"modules": None})

    courses = await _listing(client)
    assert courses["good"]["module_titles"] == ["first", "second"]
    assert all("module_titles" not in courses[name] for name in ids[1:])


@pytest.mark.asyncio
async def test_list_keeps_other_users_weeks_private_and_names_untitled_weeks(
    client, tmp_path, monkeypatch
):
    def write(name: str, data) -> None:
        (tmp_path / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")

    monkeypatch.setattr(curriculum, "CURRICULA_DIR", tmp_path)
    monkeypatch.setattr(curriculum, "USER_INDEX_FILE", tmp_path / "user_index.json")
    write(
        "index",
        {"curricula": [{"id": "preset", "is_preset": True}, {"id": "theirs", "owner": "other"}]},
    )
    write("preset", {"modules": [{"title": "first"}, {}, {"title": ""}]})
    write("theirs", {"modules": [{"title": "private"}]})

    res = await client.get("/api/curricula", params={"owner": "other"})
    assert res.status_code == 200
    courses = {c["id"]: c for c in res.json()["curricula"]}
    assert "module_titles" not in courses["theirs"]
    assert courses["preset"]["module_titles"] == ["first", "2주차", "3주차"]


def _paper(paper_id: str, category: str = "required", **extra) -> dict:
    return {"id": paper_id, "title": paper_id, "category": category, **extra}


def _course(*papers, **extra) -> dict:
    return {"name": "n", "modules": [{"title": "w", "topics": [{"papers": list(papers)}]}], **extra}


@pytest.fixture
def store(tmp_path, monkeypatch):
    """Temporary course store; call it to write one JSON file."""
    root = tmp_path / "curricula"
    root.mkdir()
    progress_file = tmp_path / "curriculum_progress.json"
    monkeypatch.setattr(curriculum, "CURRICULA_DIR", root)
    monkeypatch.setattr(curriculum, "USER_INDEX_FILE", root / "user_index.json")
    monkeypatch.setattr(curriculum, "_index_lock", FileLock(str(root / "user_index.json.lock")))
    monkeypatch.setattr(curriculum, "PROGRESS_FILE", progress_file)
    monkeypatch.setattr(curriculum, "_progress_lock", FileLock(str(progress_file) + ".lock"))

    def write(name: str, data) -> None:
        path = progress_file if name == "progress" else root / f"{name}.json"
        path.write_text(json.dumps(data), encoding="utf-8")

    return write


def test_preset_index_is_consistent():
    path = Path(__file__).parents[1] / "data" / "curricula" / "index.json"
    presets = json.loads(path.read_text(encoding="utf-8"))["curricula"]
    ids = {c["id"] for c in presets}
    assert ids == curriculum.PRESET_COURSE_IDS
    for course in presets:
        assert course["track"] in {"foundation", "field", "topic"}
        assert course["field"]
        assert set(course.get("after", [])) <= ids


@pytest.mark.asyncio
async def test_list_facts_for_presets_and_own_courses_only(client, auth_headers, store):
    placed = {"track": "field", "field": "그래프", "after": ["base"]}
    store("index", {"curricula": [{"id": "preset", "is_preset": True, **placed}]})
    user_entry = {"created_at": "2027-01-01T00:00:00", "share": {"expires_at": "2999-01-01T00:00:00"}}
    store(
        "user_index",
        {
            "curricula": [
                {"id": "mine", "owner": "test-admin", **user_entry},
                {"id": "theirs", "owner": "other", **user_entry},
            ]
        },
    )
    papers = (_paper("a", year=2019), _paper("b", "optional", year=2014), _paper("c", year=None))
    refs = [{"university": "MIT", "course_code": "6.S898"}, {"university": "KAIST"}, {}]
    store("preset", _course(*papers, reference_courses=refs))
    store("mine", _course(_paper("a")))
    store("theirs", _course(*papers, reference_courses=refs))

    courses = await _listing(client, auth_headers)
    preset = courses["preset"]
    assert preset["required_papers"] == 2
    assert preset["years"] == [2014, 2019]
    assert preset["references"] == ["MIT 6.S898", "KAIST"]
    assert {key: preset[key] for key in placed} == placed
    assert courses["mine"]["required_papers"] == 1
    created_at = datetime.fromisoformat(courses["mine"]["created_at"])
    assert created_at.utcoffset() is not None
    assert created_at.replace(tzinfo=None).isoformat() == user_entry["created_at"]
    assert not {"years", "references"} & courses["mine"].keys()

    res = await client.get("/api/curricula", params={"owner": "other"}, headers=auth_headers)
    theirs = next(c for c in res.json()["curricula"] if c["id"] == "theirs")
    assert theirs["has_share"] is True
    assert not theirs.keys() & {
        "module_titles", "required_papers", "years", "references", "created_at",
        "share_expires_at", "share_expired", "required_read", "read_elsewhere",
    }


@pytest.mark.asyncio
async def test_list_reports_share_expiry_without_the_token(client, auth_headers, store):
    shares = {"live": "2999-01-01T00:00:00", "expired": "2020-01-01T00:00:00"}
    store("index", {"curricula": []})
    store(
        "user_index",
        {
            "curricula": [
                {"id": i, "owner": "test-admin", "share": {"token": f"sc_{i}", "expires_at": at}}
                for i, at in shares.items()
            ]
        },
    )
    res = await client.get("/api/curricula", headers=auth_headers)
    assert "sc_" not in res.text
    courses = {c["id"]: c for c in res.json()["curricula"]}
    assert all(c["has_share"] is True for c in courses.values())
    for course_id, stored in shares.items():
        shown = datetime.fromisoformat(courses[course_id]["share_expires_at"])
        assert shown.utcoffset() is not None
        assert shown.replace(tzinfo=None).isoformat() == stored
    assert {i: c["share_expired"] for i, c in courses.items()} == {"live": False, "expired": True}


@pytest.mark.asyncio
async def test_list_and_progress_connect_the_same_paper_across_courses(client, auth_headers, store):
    store("index", {"curricula": [{"id": name, "is_preset": True} for name in ("one", "two")]})
    store("user_index", {"curricula": [{"id": "mine", "owner": "test-admin"}]})
    store(
        "one",
        _course(
            _paper("1a", title="Transformer", arxiv_id="1706.03762v5"),
            _paper("1b", title="Attention, Is All!"),
            _paper("1c", "optional", title="", arxiv_id="2001.00001v2"),
        ),
    )
    store(
        "two",
        _course(
            _paper("2a", title="transformer", doi="10.48550/arxiv.1706.03762"),
            _paper("2b", title="attention is all"),
            _paper("2c", title=None, arxiv_id="2001.00001"),
            _paper("2d"),
        ),
    )
    store("mine", _course(_paper("ma", title="Transformer")))
    store(
        "progress",
        {
            "test-admin": {
                "one": {"read_papers": ["1a", "1b", "1c"]},
                "two": {"read_papers": ["2c", "2d"]},
            },
            "other": {"mine": {"read_papers": ["ma"]}},
        },
    )

    courses = await _listing(client, auth_headers)
    assert {i: c["required_read"] for i, c in courses.items()} == {"one": 2, "two": 2, "mine": 0}
    assert {i: c["read_elsewhere"] for i, c in courses.items()} == {"one": 0, "two": 2, "mine": 1}
    assert courses["one"]["shared_with_mine"] == courses["two"]["shared_with_mine"] == 1
    assert "shared_with_mine" not in courses["mine"]

    progress = (await client.get("/api/curricula/two/progress", headers=auth_headers)).json()
    assert progress["read_elsewhere"] == ["2a", "2b"]
    assert progress["read_papers"] == ["2c", "2d"]

    for course in (await _listing(client)).values():
        assert not course.keys() & {"required_read", "read_elsewhere", "shared_with_mine"}


@pytest.mark.asyncio
async def test_owner_renames_a_course(client, auth_headers, store):
    store("index", {"curricula": [{"id": "cs229", "is_preset": True}]})
    store(
        "user_index",
        {"curricula": [{"id": "mine", "name": "old", "owner": "test-admin"}, {"id": "theirs", "owner": "other"}]},
    )
    store("mine", _course(_paper("a")))
    store("theirs", _course(_paper("a")))

    async def patch(course_id: str, body: dict):
        return await client.patch(f"/api/curricula/{course_id}", json=body, headers=auth_headers)

    res = await patch("mine", {"name": "  새 이름 ", "description": "설명"})
    assert res.json() == {"success": True, "name": "새 이름", "description": "설명"}
    assert (await patch("mine", {"description": ""})).json()["name"] == "새 이름"
    for shown in (
        (await _listing(client, auth_headers))["mine"],
        (await client.get("/api/curricula/mine")).json(),
    ):
        assert (shown["name"], shown["description"]) == ("새 이름", "")

    for course_id, status in (("theirs", 403), ("cs229", 403), ("unknown", 404)):
        assert (await patch(course_id, {"name": "x"})).status_code == status
    for body in ({"name": "   "}, {"name": "x" * 121}, {"description": "x" * 1001}, {}):
        assert (await patch("mine", body)).status_code == 422
    assert (await client.patch("/api/curricula/mine", json={"name": "x"})).status_code == 401


@pytest.mark.asyncio
async def test_fork_is_named_dated_and_keeps_read_marks(client, auth_headers, store, monkeypatch):
    store("index", {"curricula": [{"id": "src", "is_preset": True}]})
    store("src", _course(_paper("a"), _paper("b"), _paper("c"), name="원본"))
    store("progress", {"test-admin": {"src": {"read_papers": ["a", "c", "gone"]}}})

    async def fork() -> str:
        res = await client.post("/api/curricula/src/fork", headers=auth_headers)
        assert res.status_code == 200
        return res.json()["course_id"]

    copy_id = await fork()
    listed = (await _listing(client, auth_headers))[copy_id]
    detail = (await client.get(f"/api/curricula/{copy_id}")).json()
    assert listed["name"] == detail["name"] == "원본 (복사본)"
    assert listed["created_at"]
    progress = (await client.get(f"/api/curricula/{copy_id}/progress", headers=auth_headers)).json()
    titles = {p["id"]: p["title"] for p in detail["modules"][0]["topics"][0]["papers"]}
    assert [titles[pid] for pid in progress["read_papers"]] == ["a", "c"]
    assert progress["updated_at"]

    def fail(_updater):
        raise OSError("disk full")

    monkeypatch.setattr(curriculum, "_update_progress_atomic", fail)
    assert await fork() in await _listing(client, auth_headers)


@pytest.mark.asyncio
async def test_generated_courses_are_dated(client, auth_headers, store, monkeypatch):
    import src.collector.paper.openalex_searcher as openalex

    class Pipeline:
        def __init__(self, _client):
            pass

        async def generate(self, **_kwargs):
            yield {"done": True, "curriculum": _course(_paper("a"))}

    reply = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(_course())))]
    )
    monkeypatch.setattr(curriculum, "get_openai_client", lambda: None)
    monkeypatch.setattr(curriculum, "create_chat_completion", lambda *_a, **_k: reply)
    monkeypatch.setattr(openalex, "OpenAlexSearcher", lambda: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr("routers.curriculum_pipeline.CurriculumPipeline", Pipeline)
    store("index", {"curricula": []})

    for path in ("generate", "generate-stream"):
        res = await client.post(
            f"/api/curricula/{path}", json={"topic": "그래프"}, headers=auth_headers
        )
        assert res.status_code == 200
    courses = await _listing(client, auth_headers)
    assert len(courses) == 2
    assert all(c["created_at"] for c in courses.values())


@pytest.mark.asyncio
async def test_years_accept_digit_strings_and_ignore_the_rest(client, store):
    store("index", {"curricula": [{"id": name, "is_preset": True} for name in ("some", "none")]})
    bad_years = (None, "", "n.d.", "2031?", 1.5, True, 0, 20190)
    junk = [_paper(f"j{n}", year=y) for n, y in enumerate(bad_years)]
    store("some", _course(_paper("a", year="2019"), _paper("b", year=2021), *junk))
    store("none", _course(*junk))
    courses = await _listing(client)
    assert courses["some"]["years"] == [2019, 2021]
    assert "years" not in courses["none"]


@pytest.mark.asyncio
async def test_shared_with_mine_ignores_copies_of_that_preset(client, auth_headers, store):
    store("index", {"curricula": [{"id": name, "is_preset": True} for name in ("one", "two")]})
    own = [{"id": "copy", "forked_from": "one"}, {"id": "mine"}]
    store("user_index", {"curricula": [{"owner": "test-admin", **c} for c in own]})
    for name in ("one", "two", "copy"):
        store(name, _course(_paper("a"), _paper("b")))
    store("mine", _course(_paper("b")))
    courses = await _listing(client, auth_headers)
    assert courses["one"]["shared_with_mine"] == 1
    assert courses["two"]["shared_with_mine"] == 2


@pytest.mark.asyncio
async def test_list_and_share_links_survive_a_malformed_share(client, store):
    shares = {"text": "tok", "aware": {"token": "sc_a", "expires_at": "2999-01-01T00:00:00+00:00"}}
    store("index", {"curricula": []})
    entries = [{"id": i, "is_preset": True, "share": s} for i, s in shares.items()]
    store("user_index", {"curricula": [*entries, {"id": "odd", "is_preset": True, "created_at": "?"}]})
    courses = await _listing(client)
    assert courses["text"]["has_share"] is True
    assert "share_expires_at" not in courses["text"]
    assert courses["aware"]["share_expired"] is True  # a date we cannot compare fails closed
    assert "created_at" not in courses["odd"]
    assert (await client.get("/api/shared/curriculum/sc_a")).status_code == 410


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mark", [["x"], "x", {"read_papers": 5}, {"read_papers": [["q"]]}], ids=repr
)
async def test_a_malformed_mark_stays_in_its_own_course(client, auth_headers, store, mark):
    store("index", {"curricula": [{"id": name, "is_preset": True} for name in ("good", "bad")]})
    store("good", _course(_paper("a")))
    store("bad", _course(_paper("a")))
    store("progress", {"test-admin": {"good": {"read_papers": ["a"]}, "bad": mark}})
    courses = await _listing(client, auth_headers)
    assert {i: c["read_count"] for i, c in courses.items()} == {"good": 1, "bad": 0}
    res = await client.get("/api/curricula/good/progress", headers=auth_headers)
    assert res.status_code == 200
    assert res.json()["read_papers"] == ["a"]


@pytest.mark.asyncio
async def test_facts_skip_malformed_items_and_count_a_paper_once(client, auth_headers, store):
    store("index", {"curricula": [{"id": name, "is_preset": True} for name in ("messy", "other")]})
    papers = [
        _paper("a"), _paper("a"), _paper("a2", title="A"), _paper("b"), {"title": "b"}, "junk", None,
    ]
    messy = _course(*papers, reference_courses=["MIT", {"university": "KAIST"}])
    messy["modules"][0]["topics"].append("junk")
    store("messy", messy)
    store("other", _course(_paper("a"), _paper("b")))
    store(
        "progress",
        {"test-admin": {"messy": {"read_papers": ["a"]}, "other": {"read_papers": ["a", "b"]}}},
    )
    course = (await _listing(client, auth_headers))["messy"]
    assert course["module_titles"] == ["w"]
    assert course["references"] == ["KAIST"]
    assert (course["required_papers"], course["required_read"]) == (3, 1)
    assert curriculum._read_elsewhere(
        "messy",
        curriculum._course_facts("messy"),
        {"messy": {"read_papers": ["a"]}},
        {"other": {"title:a", "title:b"}},
    ) == ["b"]


@pytest.mark.asyncio
async def test_copy_of_a_copy_names_the_original(client, auth_headers, store):
    store("index", {"curricula": [{"id": "src", "is_preset": True}]})
    store("src", _course(_paper("a"), name="원본"))
    source = "src"
    for _ in range(2):
        res = await client.post(f"/api/curricula/{source}/fork", headers=auth_headers)
        source = res.json()["course_id"]
        courses = await _listing(client, auth_headers)
        assert courses[source]["forked_from"] == "src"
        assert courses[source]["name"] == "원본 (복사본)"
        assert courses["src"]["shared_with_mine"] == 0


@pytest.mark.asyncio
async def test_rename_cleans_invisible_text(client, auth_headers, store):
    store("user_index", {"curricula": [{"id": i, "owner": "test-admin"} for i in ("mine", "list")]})
    store("mine", _course())
    store("list", ["not", "an", "object"])

    async def patch(body: str, course_id: str = "mine"):
        headers = {**auth_headers, "Content-Type": "application/json"}
        return await client.patch(f"/api/curricula/{course_id}", content=body, headers=headers)

    for name in (r"\ud800", r"\u200b\u200d", r"\u0000\n"):
        assert (await patch(f'{{"name": "{name}"}}')).status_code == 422
    res = await patch(r'{"name": "a\ud800\u200bb", "description": " \n "}')
    assert res.json() == {"success": True, "name": "ab", "description": ""}
    assert (await patch(r'{"description": "x\ny\u0007"}')).json()["description"] == "x\ny"
    assert (await patch('{"name": "x"}', "list")).status_code == 404


@pytest.mark.asyncio
async def test_public_share_hides_the_creation_time_and_expires(client, auth_headers, store):
    entry = {"id": "mine", "owner": "test-admin", "created_at": "2027-01-01T00:00:00"}
    store("user_index", {"curricula": [entry]})
    store("mine", _course(_paper("a")))
    share = (await client.post("/api/curricula/mine/share", headers=auth_headers)).json()
    assert datetime.fromisoformat(share["expires_at"]).utcoffset() is not None
    res = await client.get(f"/api/shared/curriculum/{share['token']}")
    assert res.status_code == 200
    assert not res.json()["summary"].keys() & {"created_at", "owner", "share"}

    old = {"token": "sc_old", "expires_at": "2020-01-01T00:00:00"}
    store("user_index", {"curricula": [{**entry, "share": old}]})
    assert (await client.get("/api/shared/curriculum/sc_old")).status_code == 410
