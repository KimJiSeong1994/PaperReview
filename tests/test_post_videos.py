"""Blog post -> YouTube explainer videos (``videos`` on a post record).

The expected block HTML, VideoObject nodes and markdown lines live in
``web-ui/src/test/fixtures/postVideos.json``; ``BlogVideos.test.tsx`` checks the
React block and the TS BlogPosting builder against the same file, so the two
renderers cannot drift apart without one of the suites failing.
"""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api_server import app
from routers.seo import _blog_posting_graph, _iso_duration, _post_markdown, _render_article

FIXTURE = json.loads(
    Path("web-ui/src/test/fixtures/postVideos.json").read_text(encoding="utf-8")
)
SLUG = "a-mem-review-2026"
INVALID_VIDEOS = [
    {"id": "too-short", "kind": "video", "title": "bad id"},
    {"id": "qiy2MyMMTd<", "kind": "video", "title": "bad id chars"},
    {"id": "qiy2MyMMTdo", "kind": "live", "title": "bad kind"},
    {"id": "qiy2MyMMTdo", "kind": "video"},
    "not-a-dict",
    {"id": "qiy2MyMMTdo", "kind": "video", "title": ""},
    {"id": "qiy2MyMMTdo", "kind": "video", "title": " \n "},
    {"id": "qiy2MyMMTdo", "kind": "video", "title": "bool duration", "duration_s": True},
    {"id": "qiy2MyMMTdo", "kind": "video", "title": "string duration", "duration_s": "90"},
    {"id": "qiy2MyMMTdo", "kind": "video", "title": "float duration", "duration_s": 90.5},
]


def _post(**extra: object) -> dict:
    return {
        "id": "amem1234",
        "title": "A-MEM: Agentic Memory for LLM Agents",
        "slug": SLUG,
        "excerpt": FIXTURE["excerpt"],
        "content": "## 배경\n\n본문 문단입니다.\n\n## References\n\n- ref",
        "deep_content": "## 상세\n\n상세 본문 문단입니다.",
        "author": "Jiphyeonjeon Team",
        "tags": ["memory"],
        "category": "paper-review",
        "thumbnail_url": None,
        "created_at": "2026-11-20T00:00:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 3,
        **extra,
    }


def _posting(post: dict) -> dict:
    return next(n for n in _blog_posting_graph(post)["@graph"] if n["@type"] == "BlogPosting")


@pytest.fixture
def client(monkeypatch) -> TestClient:
    posts = [_post(videos=FIXTURE["videos"] + INVALID_VIDEOS)]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.blog._load_posts", lambda: posts)
    return TestClient(app)


def test_ssr_block_matches_shared_fixture() -> None:
    article = _render_article(_post(videos=FIXTURE["videos"]))
    assert FIXTURE["html"] in article


def test_block_sits_after_body_and_before_related() -> None:
    related = [{"slug": "other-post", "title": "Other"}]
    article = _render_article(_post(videos=FIXTURE["videos"]), related=related)
    body_end = article.index("본문 문단입니다.")
    assert body_end < article.index('<section class="blog-videos">') < article.index("blog-related")


def test_video_json_ld_matches_shared_fixture_including_key_order() -> None:
    video = _posting(_post(videos=FIXTURE["videos"]))["video"]
    assert json.dumps(video, ensure_ascii=False) == json.dumps(FIXTURE["video_ld"], ensure_ascii=False)


def test_markdown_adds_one_line_per_video_after_excerpt() -> None:
    lines = _post_markdown(_post(videos=FIXTURE["videos"]), "https://x").split("\n")
    at = lines.index(f"- Excerpt: {FIXTURE['excerpt']}")
    assert lines[at + 1 : at + 3] == FIXTURE["markdown_lines"]
    assert lines[at + 3] == ""


@pytest.mark.parametrize("videos", [None, [], INVALID_VIDEOS])
def test_post_without_valid_videos_renders_exactly_as_before(videos: list | None) -> None:
    bare = _post()
    with_key = _post() if videos is None else _post(videos=videos)
    assert _render_article(with_key) == _render_article(bare)
    assert _blog_posting_graph(with_key) == _blog_posting_graph(bare)
    assert "video" not in _posting(with_key)
    assert _post_markdown(with_key, "https://x") == _post_markdown(bare, "https://x")


def test_invalid_entries_are_ignored_next_to_valid_ones() -> None:
    post = _post(videos=INVALID_VIDEOS[:2] + FIXTURE["videos"] + INVALID_VIDEOS[2:])
    assert FIXTURE["html"] in _render_article(post)
    assert _posting(post)["video"] == FIXTURE["video_ld"]


def test_a_newline_in_a_title_cannot_start_a_new_markdown_line() -> None:
    """The title is written verbatim into a `- Video:` metadata line."""
    post = _post(videos=[{"id": "qiy2MyMMTdo", "kind": "video", "title": "a\n## Injected\n- Video: fake"}])
    markdown = _post_markdown(post, "https://jiphyeonjeon.kr/blog/x")
    assert "- Video: a ## Injected - Video: fake — https://www.youtube.com/watch?v=qiy2MyMMTdo" in markdown
    assert "\n## Injected" not in markdown


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [(187, "PT3M7S"), (58, "PT58S"), (180, "PT3M"), (3600, "PT1H"), (3661, "PT1H1M1S"), (0, "PT0S")],
)
def test_iso_duration(seconds: int, expected: str) -> None:
    assert _iso_duration(seconds) == expected


@pytest.mark.parametrize("view", ["", "?view=deep"])
def test_ssr_page_carries_block_and_json_ld_in_both_views(client: TestClient, view: str) -> None:
    body = client.get(f"/blog/{SLUG}{view}").text
    assert FIXTURE["html"] in body
    assert '"@type": "VideoObject"' in body
    assert "bad id" not in body and "bad kind" not in body


def test_markdown_negotiation_lists_videos(client: TestClient) -> None:
    body = client.get(f"/blog/{SLUG}", headers={"Accept": "text/markdown"}).text
    for line in FIXTURE["markdown_lines"]:
        assert line in body


def test_detail_api_and_bootstrap_carry_only_valid_videos(client: TestClient) -> None:
    api = client.get(f"/api/blog/posts/{SLUG}").json()
    assert [v["id"] for v in api["videos"]] == ["qiy2MyMMTdo", "Oo_rR2nHz40"]
    assert api["videos"][1] == {**FIXTURE["videos"][1], "description": None, "published_at": None, "duration_s": None}
    assert '"videos": [{"id": "qiy2MyMMTdo"' in client.get(f"/blog/{SLUG}").text


def test_detail_api_omits_videos_key_when_post_has_none(monkeypatch) -> None:
    posts = [_post()]
    monkeypatch.setattr("routers.blog._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    client = TestClient(app)
    assert "videos" not in client.get(f"/api/blog/posts/{SLUG}").json()
    assert '"videos"' not in client.get(f"/blog/{SLUG}").text
