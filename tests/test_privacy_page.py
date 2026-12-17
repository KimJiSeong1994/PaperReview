"""The static privacy policy page (/privacy/) and the claims most likely to rot.

The page is a plain file in web-ui/public/, copied verbatim into dist/ and
served by nginx's static fallback, so nothing else checks it exists or stays
true to the code it describes.
"""

from __future__ import annotations

import re
from pathlib import Path

from fastapi.testclient import TestClient

from api_server import app

PAGE = Path("web-ui/public/privacy/index.html")


def _page() -> str:
    return PAGE.read_text(encoding="utf-8")


def test_page_is_indexable_korean_and_standalone() -> None:
    """Canonical, lang and robots are what search engines read; no app bundle."""
    page = _page()
    assert '<html lang="ko">' in page
    assert '<link rel="canonical" href="https://jiphyeonjeon.kr/privacy/" />' in page
    assert '<meta name="robots" content="index, follow' in page
    assert re.search(r"<script[^>]*\bsrc=", page) is None


def test_policy_text_has_no_placeholders() -> None:
    text = _page().split("<main>", 1)[1].split("</main>", 1)[0]
    assert "시행일" in text  # guard the guard: the split found the policy body
    for marker in ("TBD", "TODO", "추후", "[", "○○", "XXX"):
        assert marker not in text, marker


def test_sitemap_lists_privacy_page() -> None:
    body = TestClient(app).get("/sitemap.xml").text
    assert "<loc>https://jiphyeonjeon.kr/privacy/</loc>" in body


def test_policy_names_the_storage_keys_the_frontend_uses() -> None:
    """Section 7 lists browser storage keys; each must still exist in web-ui/src."""
    page = _page()
    named = set(re.findall(r"<code>([a-zA-Z_.]+)</code>", page))
    assert len(named) >= 10
    source = "\n".join(
        path.read_text(encoding="utf-8")
        for path in Path("web-ui/src").rglob("*.ts*")
        if "/test/" not in path.as_posix() and ".test." not in path.name
    )
    source += Path("routers/auth.py").read_text(encoding="utf-8")  # the login cookie
    for key in named:
        assert f"'{key}" in source or f'"{key}' in source, key


def test_conversations_are_archive_only_as_the_policy_says() -> None:
    """The policy says conversations can be archived but not deleted from the UI.

    When a delete route is added, update section 6 of the policy and this test.
    """
    assert "보관한 대화도 서버에서는 삭제되지 않습니다" in _page()
    routes = Path("routers/conversations.py").read_text(encoding="utf-8")
    assert "@router.post(\"/conversations/{conversation_id}/archive\")" in routes
    assert "@router.delete" not in routes
