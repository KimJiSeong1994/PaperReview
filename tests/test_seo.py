"""Tests for the server-side SEO/GEO rendering endpoints (routers/seo.py).

Hermetic: posts are injected by patching ``routers.seo._load_posts``; no
network access and no real data files are read or written.
"""

import json
import re
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import pytest
from fastapi.testclient import TestClient

from api_server import app
from routers.seo import (
    _blog_posting_graph,
    _blog_seo_meta,
    _extract_primary_paper_reference,
    _normalize_blog_markdown,
    _normalize_latex_delimiters,
    _organization_node,
)

PUBLISHED_SLUG = "hello-world-abc12345"
UNPUBLISHED_SLUG = "draft-post-def67890"
KOREAN_SLUG = "korean-post-aaaa1111"

_FIXED_POSTS = [
    {
        "id": "abc12345aaaa",
        "title": "Hello World Research Note",
        "slug": PUBLISHED_SLUG,
        "excerpt": "An introductory writeup about paper review.",
        "content": "# Heading\n\nThis is the **rendered** body text of the post with math \\(\\tilde A\\) and display:\n\n\\[\\mathcal{L}=x\\]\n\n$$\\mathcal{Q}=y_0+\\lambda\\mathcal{R}_{reg},\\quad\n\\mathcal{R}_{reg}=\\sum_{i,j}A_{ij}\\|f(X_i)-f(X_j)\\|^2$$",
        "author": "test-admin",
        "tags": ["rag", "llm"],
        "thumbnail_url": "/api/blog/figures/hello-world.png",
        "created_at": "2026-01-15T10:00:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 2,
    },
    {
        "id": "def67890bbbb",
        "title": "Secret Draft",
        "slug": UNPUBLISHED_SLUG,
        "excerpt": "Should never be served.",
        "content": "Draft content that bots must not see.",
        "author": "test-admin",
        "tags": ["draft"],
        "thumbnail_url": None,
        "created_at": "2026-02-01T12:00:00",
        "updated_at": None,
        "published": False,
        "reading_time_min": 1,
    },
    {
        "id": "aaaa1111cccc",
        "title": "한국어 논문 리뷰 노트",
        "slug": KOREAN_SLUG,
        "excerpt": "한국어로 작성된 리뷰 요약입니다.",
        "content": "# 제목\n\n본문 내용은 한국어로 렌더링됩니다.",
        "author": "test-admin",
        "tags": ["리뷰"],
        "thumbnail_url": None,
        "created_at": "2026-03-01T09:00:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 1,
    },
]


@pytest.fixture
def client(monkeypatch) -> TestClient:
    """TestClient with ``_load_posts`` patched to a fixed in-memory list."""
    monkeypatch.setattr("routers.seo._load_posts", lambda: list(_FIXED_POSTS))
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    return TestClient(app)


def test_blog_seo_meta_enriches_paper_reviews_with_arxiv() -> None:
    title, desc = _blog_seo_meta(
        {
            "category": "paper-review",
            "title": "DeepWalk: Online Learning of Social Representations",
            "excerpt": "랜덤워크 임베딩 리뷰.",
            "content": '**Paper:** Perozzi et al. "DeepWalk: Online Learning of Social '
            'Representations" (KDD 2014). arXiv:1403.6652\n\n**Abstract:** ...',
        }
    )
    assert title == (
        "DeepWalk: Online Learning of Social Representations — arXiv:1403.6652 논문 리뷰 · 집현전"
    )
    assert desc == "arXiv:1403.6652 · 랜덤워크 임베딩 리뷰."


def test_extract_primary_paper_reference_supports_explicit_https_pdf() -> None:
    pdf_url = (
        "https://yifanzhang-pro.github.io/recurrent-looped-tranformer/"
        "Recurrent_Looped_Transformer.pdf?download=1"
    )
    ref = _extract_primary_paper_reference(
        {
            "category": "paper-review",
            "title": "RLT review",
            "content": (
                '**Paper:** Yifan Zhang (2026). "Recurrent Looped Transformer". '
                f"Technical report. [PDF]({pdf_url})\n\n**Abstract:** ..."
            ),
        }
    )

    assert ref == {
        "title": "Recurrent Looped Transformer",
        "authors": ["Yifan Zhang"],
        "year": 2026,
        "url": pdf_url,
        "pdf_url": pdf_url,
    }


def test_extract_primary_paper_reference_keeps_arxiv_pdf_priority() -> None:
    ref = _extract_primary_paper_reference(
        {
            "category": "paper-review",
            "title": "Canonical Paper",
            "content": (
                '**Paper:** Alice Author (2024). "Canonical Paper". '
                "arXiv:2401.12345v2. [PDF](https://example.com/other.pdf)\n\n"
                "**Abstract:** ..."
            ),
        }
    )

    assert ref is not None
    assert ref["url"] == "https://arxiv.org/abs/2401.12345v2"
    assert ref["pdf_url"] == "https://arxiv.org/pdf/2401.12345.pdf"


def test_extract_primary_paper_reference_rejects_non_https_and_later_pdf_links() -> None:
    ref = _extract_primary_paper_reference(
        {
            "category": "paper-review",
            "title": "Explicit link safety",
            "content": (
                '**Paper:** Alice Author (2025). "Explicit link safety". '
                "[PDF](javascript:alert(1).pdf)\n\n"
                "**Abstract:** [PDF](https://example.com/abstract-only.pdf)\n\n"
                "## Sources\n\n[PDF](https://example.com/source-only.pdf)"
            ),
        }
    )

    assert ref is not None
    assert "url" not in ref
    assert "pdf_url" not in ref


def test_blog_post_renders_excerpt_as_lead(client: TestClient) -> None:
    """The excerpt is surfaced as a visible lead paragraph under the title
    (on-page Korean/summary text for search), not only in the meta tag."""
    body = client.get(f"/blog/{PUBLISHED_SLUG}").text
    assert (
        '<p class="blog-detail-lead">An introductory writeup about paper review.</p>'
        in body
    )


def test_blog_post_renders_korean_dek_from_leading_h1(client: TestClient) -> None:
    """The stripped leading markdown H1 is surfaced as an <h2> dek (a Korean
    heading), not discarded — while the body keeps a single title <h1>."""
    body = client.get(f"/blog/{PUBLISHED_SLUG}").text
    assert '<h2 class="blog-detail-dek">Heading</h2>' in body
    # Still exactly one title H1.
    assert body.count('class="blog-detail-title"') == 1


def test_faq_section_emits_faqpage_jsonld() -> None:
    post = {
        "title": "GIN Review",
        "slug": "gin-review",
        "excerpt": "요약",
        "author": "test",
        "content": (
            "본문.\n\n## 자주 묻는 질문\n\n"
            "### GIN 논문이란?\nGIN은 그래프 신경망의 표현력을 다룬 논문입니다.\n\n"
            "### GIN의 핵심 기여는?\nWL 테스트만큼 강력한 GNN을 증명했습니다.\n"
        ),
        "tags": [],
    }
    graph = _blog_posting_graph(post)["@graph"]
    faq = next((n for n in graph if n.get("@type") == "FAQPage"), None)
    assert faq is not None
    questions = [q["name"] for q in faq["mainEntity"]]
    assert questions == ["GIN 논문이란?", "GIN의 핵심 기여는?"]
    assert faq["mainEntity"][0]["acceptedAnswer"]["text"].startswith("GIN은 그래프 신경망")


def test_no_faq_section_emits_no_faqpage() -> None:
    post = {"title": "T", "slug": "s", "excerpt": "e", "author": "a", "content": "# T\n\n본문만.", "tags": []}
    graph = _blog_posting_graph(post)["@graph"]
    assert not any(n.get("@type") == "FAQPage" for n in graph)


def test_blog_seo_meta_leaves_non_paper_posts_unchanged() -> None:
    title, desc = _blog_seo_meta(
        {"title": "Hello World Research Note", "excerpt": "An intro.", "content": "# Heading\n\nbody"}
    )
    assert title == "Hello World Research Note | Jiphyeonjeon Blog"
    assert desc == "An intro."


def test_published_post_renders_full_html(client: TestClient) -> None:
    resp = client.get(f"/blog/{PUBLISHED_SLUG}")
    assert resp.status_code == 200
    body = resp.text
    assert "<title>" in body
    assert "Hello World Research Note" in body
    assert "rendered" in body  # markdown-rendered content text
    assert '"@type": "BlogPosting"' in body or '"@type":"BlogPosting"' in body
    assert "application/ld+json" in body


def test_post_image_metadata_uses_absolute_urls(client: TestClient) -> None:
    """Crawler-facing image metadata should not expose root-relative /api paths."""
    body = client.get(f"/blog/{PUBLISHED_SLUG}").text

    assert 'property="og:image" content="https://jiphyeonjeon.kr/api/blog/figures/hello-world.png"' in body
    assert 'name="twitter:image" content="https://jiphyeonjeon.kr/api/blog/figures/hello-world.png"' in body
    assert '"image": "https://jiphyeonjeon.kr/api/blog/figures/hello-world.png"' in body
    assert 'content="/api/blog/figures/hello-world.png"' not in body


def test_unpublished_post_is_404_noindex(client: TestClient) -> None:
    resp = client.get(f"/blog/{UNPUBLISHED_SLUG}")
    assert resp.status_code == 404
    assert "noindex" in resp.text
    # Draft content must not leak into the 404 page.
    assert "Draft content that bots must not see." not in resp.text


def test_missing_post_is_404_noindex(client: TestClient) -> None:
    resp = client.get("/blog/this-slug-does-not-exist-99999")
    assert resp.status_code == 404
    assert "noindex" in resp.text


def test_blog_index_lists_published_only(client: TestClient) -> None:
    resp = client.get("/blog")
    assert resp.status_code == 200
    body = resp.text
    assert f'href="/blog/{PUBLISHED_SLUG}"' in body
    assert UNPUBLISHED_SLUG not in body


def test_blog_index_series_anchor_is_crawlable_and_published_only(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    posts = _series_fixture_posts()
    posts.append(
        {
            **posts[-1],
            "id": "draft-series-member",
            "slug": BLOG_SERIES["jiphyeonjeon-build"]["slugs"][0],
            "title": "Draft-only series member",
            "published": False,
        }
    )
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())

    body = TestClient(app).get("/blog").text
    assert 'href="/blog#series-index"' in body
    assert '<nav id="series-index" aria-label="Series">' in body
    series_nav = body.split('<nav id="series-index" aria-label="Series">', 1)[1].split(
        "</nav>", 1
    )[0]
    assert 'href="/blog/series/gnn"' in series_nav
    assert 'href="/blog/series/jiphyeonjeon-build"' not in series_nav
    assert series_nav.count('<li><a href="/blog/series/') == 1


def test_sitemap_valid_xml_published_only(client: TestClient) -> None:
    resp = client.get("/sitemap.xml")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/xml")
    # Parses as valid XML.
    root = ET.fromstring(resp.text)
    assert root.tag.endswith("urlset")
    assert "<loc>https://jiphyeonjeon.kr/introduce/</loc>" in resp.text
    assert "<loc>https://jiphyeonjeon.kr/ko/introduce/</loc>" in resp.text
    # Tag hub must be announced, or the indexable page stays undiscovered.
    assert "<loc>https://jiphyeonjeon.kr/blog/tags</loc>" in resp.text
    assert PUBLISHED_SLUG in resp.text
    assert UNPUBLISHED_SLUG not in resp.text


def test_feed_valid_rss_with_published_link(client: TestClient) -> None:
    resp = client.get("/feed.xml")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/rss+xml")
    root = ET.fromstring(resp.text)
    assert root.tag == "rss"
    assert f"/blog/{PUBLISHED_SLUG}" in resp.text
    assert UNPUBLISHED_SLUG not in resp.text
    # Korean content -> ko feed language (was mislabeled en); + self atom link.
    assert "<language>ko</language>" in resp.text
    assert 'rel="self"' in resp.text and "/feed.xml" in resp.text
    assert "<lastBuildDate>" in resp.text


def test_sitemap_has_image_namespace_and_thumbnail(client: TestClient) -> None:
    body = client.get("/sitemap.xml").text
    assert "http://www.google.com/schemas/sitemap-image/1.1" in body
    # The published fixture post has a thumbnail_url -> surfaced as an image loc.
    assert "<image:image>" in body
    assert "https://jiphyeonjeon.kr/api/blog/figures/hello-world.png" in body


def test_blog_post_named_author_is_name_only_person(client: TestClient) -> None:
    body = client.get(f"/blog/{PUBLISHED_SLUG}").text
    graph = _blog_posting_graph(_FIXED_POSTS[0])["@graph"]
    posting = next(node for node in graph if node.get("@type") == "BlogPosting")
    assert posting["author"] == {"@type": "Person", "name": "test-admin"}
    assert 'property="article:published_time"' in body
    assert 'property="og:image:alt"' in body


def test_blog_post_author_maps_team_person_and_blank_without_fabrication() -> None:
    base = dict(_FIXED_POSTS[0])
    team_posting = next(
        node
        for node in _blog_posting_graph(base | {"author": " Jiphyeonjeon Team "})["@graph"]
        if node.get("@type") == "BlogPosting"
    )
    assert team_posting["author"] == {
        "@type": "Organization",
        "@id": "https://jiphyeonjeon.kr/#organization",
        "name": "Jiphyeonjeon",
        "alternateName": ["집현전", "Jiphyeonjeon Team", "집현전 팀"],
        "url": "https://jiphyeonjeon.kr",
    }
    organization = next(
        node for node in _blog_posting_graph(base | {"author": "Jiphyeonjeon Team"})["@graph"]
        if node.get("@type") == "Organization" and node.get("@id") == team_posting["author"]["@id"]
    )
    assert organization["name"] == team_posting["author"]["name"]
    assert organization["alternateName"] == team_posting["author"]["alternateName"]

    named_posting = next(
        node
        for node in _blog_posting_graph(base | {"author": "Ada Lovelace"})["@graph"]
        if node.get("@type") == "BlogPosting"
    )
    assert named_posting["author"] == {"@type": "Person", "name": "Ada Lovelace"}

    blank_posting = next(
        node
        for node in _blog_posting_graph(base | {"author": "  "})["@graph"]
        if node.get("@type") == "BlogPosting"
    )
    assert "author" not in blank_posting


def test_korean_post_uses_ko_locale(client: TestClient) -> None:
    resp = client.get(f"/blog/{KOREAN_SLUG}")
    assert resp.status_code == 200
    body = resp.text
    assert '"inLanguage": "ko"' in body or '"inLanguage":"ko"' in body
    assert 'content="ko_KR"' in body
    assert '<html lang="ko"' in body


def test_english_post_uses_en_locale(client: TestClient) -> None:
    resp = client.get(f"/blog/{PUBLISHED_SLUG}")
    assert resp.status_code == 200
    body = resp.text
    assert '"inLanguage": "en"' in body or '"inLanguage":"en"' in body
    assert 'content="en_US"' in body
    assert '<html lang="en"' in body


def test_llms_txt_lists_published_posts(client: TestClient) -> None:
    resp = client.get("/llms.txt")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/plain")
    body = resp.text
    assert "# 집현전" in body
    assert PUBLISHED_SLUG in body
    assert UNPUBLISHED_SLUG not in body
    assert "/llms-full.txt" in body


@pytest.mark.parametrize("path", ["/llms.txt", "/llms-full.txt"])
@pytest.mark.parametrize("method", ["get", "head"])
def test_llms_text_routes_send_noindex_header(
    client: TestClient, path: str, method: str
) -> None:
    response = getattr(client, method)(path)
    assert response.status_code == 200
    assert response.headers["x-robots-tag"] == "noindex"
    assert response.headers["cache-control"] == "public, max-age=3600"
    assert response.headers["content-type"].startswith("text/plain")
    if method == "head":
        assert response.text == ""


def test_llms_full_txt_contains_all_published_post_bodies(client: TestClient) -> None:
    resp = client.get("/llms-full.txt")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/plain")
    body = resp.text

    assert f"Canonical: https://jiphyeonjeon.kr/blog/{PUBLISHED_SLUG}" in body
    assert f"Canonical: https://jiphyeonjeon.kr/blog/{KOREAN_SLUG}" in body
    assert "rendered** body text" in body
    assert "본문 내용은 한국어로 렌더링됩니다." in body
    assert "$\\tilde A$" in body
    assert "$$\n\\mathcal{L}=x\n$$" in body

    assert UNPUBLISHED_SLUG not in body
    assert "Draft content that bots must not see." not in body


def test_llms_full_txt_keeps_post_boundaries_unambiguous(monkeypatch) -> None:
    """Post titles are the only ``#`` headings and ``---`` the only separator.

    A naive chunker must be able to split the corpus at post boundaries so
    every retrieved chunk stays attributable to its canonical URL.
    """
    tricky = {
        "id": "tricky1234",
        "title": "Tricky Markdown Post",
        "slug": "tricky-markdown-post",
        "excerpt": "Post with body headings and rules.",
        "content": (
            "# Duplicate H1\n\n## Section A\n\ntext\n\n---\n\n"
            "### Sub B\n\n```python\n# code comment, not a heading\n---\n```\n"
        ),
        "author": "test-admin",
        "tags": [],
        "thumbnail_url": None,
        "created_at": "2026-04-02T09:00:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 1,
    }
    monkeypatch.setattr("routers.seo._load_posts", lambda: [*_FIXED_POSTS, tricky])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    body = TestClient(app).get("/llms-full.txt").text

    published_count = 3  # two published fixtures + tricky

    def _outside_fences(text: str) -> list[str]:
        lines, fenced = [], False
        for line in text.split("\n"):
            if line.lstrip().startswith(("```", "~~~")):
                fenced = not fenced
                continue
            if not fenced:
                lines.append(line)
        return lines

    visible = _outside_fences(body)
    hash_headings = [line for line in visible if line.startswith("# ")]
    # Corpus header + one per post; body headings were all demoted.
    assert len(hash_headings) == published_count + 1
    separators = [line for line in visible if line.strip() == "---"]
    assert len(separators) == published_count
    # Body headings demoted one level; thematic break rewritten.
    assert "### Section A" in body
    assert "#### Sub B" in body
    assert "\n***\n" in body
    # Fenced code content untouched.
    assert "# code comment, not a heading" in body


def test_llms_txt_has_geo_sections(client: TestClient) -> None:
    """llms.txt exposes entity/capabilities/optional sections and dated posts."""
    body = client.get("/llms.txt").text
    for section in (
        "## About",
        "## Capabilities",
        "## Review methodology",
        "## Claude access",
        "## Key pages",
        "## Blog",
        "## Optional",
    ):
        assert section in body, f"missing {section}"
    # Entity grounding + machine-readable resources for AI engines.
    assert "github.com/KimJiSeong1994/PaperReview" in body
    assert "/feed.xml" in body and "/sitemap.xml" in body
    assert "[About Jiphyeonjeon — English](https://jiphyeonjeon.kr/introduce/)" in body
    assert "[집현전 소개 — 한국어](https://jiphyeonjeon.kr/ko/introduce/)" in body
    assert "[한국어](https://jiphyeonjeon.kr/ko/introduce/)" in body
    assert "[Claude extension overview](https://jiphyeonjeon.kr/introduce/#claude)" in body
    assert "github.com/KimJiSeong1994/jiphyeonjeon-agent" in body
    assert "verified, partially verified, unverified or contradicted claims" in body
    assert "PDF highlights on request when paper text is available" in body
    # Published posts carry an ISO date (from created_at 2026-01-15).
    assert "(2026-01-15)" in body


def test_blog_ssr_organization_is_grounded(client: TestClient) -> None:
    """The Organization JSON-LD on an SSR blog page carries sameAs + disambiguation."""
    html = client.get(f"/blog/{PUBLISHED_SLUG}").text
    assert "github.com/KimJiSeong1994/PaperReview" in html
    assert "https://www.youtube.com/channel/UC_MT1i-VXfY9Mbocwd3qGSw" in html
    assert "disambiguatingDescription" in html


def test_organization_node_is_the_same_entity_on_ssr_pages_and_the_spa_shell() -> None:
    """One @id, one description: the SSR builder and index.html must not drift.

    They had: blog pages named three sources and one sameAs link while the home
    page named six sources and three links, under the same ``#organization`` id.
    """
    shell = Path("web-ui/index.html").read_text(encoding="utf-8")
    graph = json.loads(
        re.search(r'<script type="application/ld\+json" id="home-json-ld">(.*?)</script>', shell, re.S).group(1)
    )
    shell_org = next(node for node in graph["@graph"] if node["@type"] == "Organization")
    assert shell_org == _organization_node()


def test_blog_post_is_served_as_markdown_on_request(client: TestClient) -> None:
    """`Accept: text/markdown` gets the post body; everyone else still gets HTML."""
    url = f"/blog/{PUBLISHED_SLUG}"
    html = client.get(url)
    assert html.headers["content-type"].startswith("text/html")
    assert "Accept" in html.headers["vary"]
    assert html.headers["link"] == (
        f'<https://jiphyeonjeon.kr/blog/{PUBLISHED_SLUG}>; rel="alternate"; type="text/markdown"'
    )

    markdown = client.get(url, headers={"Accept": "text/markdown, text/html;q=0.9"})
    assert markdown.status_code == 200
    assert markdown.headers["content-type"] == "text/markdown; charset=utf-8"
    assert "Accept" in markdown.headers["vary"]
    assert "<html" not in markdown.text
    assert f"- Canonical: https://jiphyeonjeon.kr/blog/{PUBLISHED_SLUG}" in markdown.text
    # The markdown is the post's llms-full.txt section, not a second format.
    assert markdown.text.strip() in client.get("/llms-full.txt").text

    missing = client.get("/blog/no-such-post", headers={"Accept": "text/markdown"})
    assert missing.status_code == 404


def test_markdown_alternate_of_a_deep_view_is_the_deep_view(monkeypatch) -> None:
    """A deep view that is not indexed keeps the easy canonical, but its markdown is its own."""
    post = dict(_FIXED_POSTS[0], content="# Easy\n\n쉬운 본문.", deep_content="# Deep\n\n상세 본문.")
    monkeypatch.setattr("routers.seo._load_posts", lambda: [post])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    client = TestClient(app)
    url = f"/blog/{PUBLISHED_SLUG}?view=deep"

    link = client.get(url).headers["link"]
    assert link.startswith(f"<https://jiphyeonjeon.kr{url}>")
    assert "상세 본문." in client.get(url, headers={"Accept": "text/markdown"}).text


def test_ssr_pages_render_site_footer_with_profile_links(client: TestClient) -> None:
    """Every SSR page carries the maintainer-profile footer for credibility."""
    for path in ("/blog", f"/blog/{PUBLISHED_SLUG}", "/blog/category/engineering"):
        html = client.get(path).text
        assert '<footer class="site-footer">' in html, path
        assert 'href="https://github.com/KimJiSeong1994"' in html, path
        assert 'href="https://www.linkedin.com/in/jiseong-kim-868218193/"' in html, path


def test_spa_shell_follows_saved_choice_then_os_then_dark() -> None:
    """A saved choice wins; with none, follow the OS; if that fails, dark."""
    html = Path("web-ui/index.html").read_text(encoding="utf-8")
    assert "localStorage.getItem('theme')" in html
    assert "prefers-color-scheme: light" in html
    assert "t = 'dark'" in html, "dark must remain the fallback when matchMedia is unavailable"
    # The saved value has to be consulted before the media query, or an explicit
    # choice would be overridden by the OS on every load.
    assert html.index("localStorage.getItem('theme')") < html.index("prefers-color-scheme")


def test_ssr_and_spa_theme_scripts_agree() -> None:
    """The two pre-paint theme scripts are a documented mirror pair.

    routers/seo.py ships its own copy for SSR pages. If they drift, a reader
    moving between a blog page and the SPA sees the theme change under them —
    which is exactly what happened while only one of them read the OS
    preference. Compare behaviour, not bytes: one is minified.
    """
    spa = Path("web-ui/index.html").read_text(encoding="utf-8")
    ssr = Path("routers/seo.py").read_text(encoding="utf-8")
    ssr_script = ssr[ssr.index("theme_script = ("):]
    ssr_script = ssr_script[: ssr_script.index("\n    )")]

    for needle in ("localStorage.getItem('theme')", "prefers-color-scheme: light", "'dark'"):
        assert needle in spa, f"SPA shell lost {needle}"
        assert needle in ssr_script, f"SSR theme script lost {needle}"

    for source, name in ((spa, "SPA shell"), (ssr_script, "SSR theme script")):
        assert source.index("localStorage.getItem('theme')") < source.index(
            "prefers-color-scheme"
        ), f"{name} consults the OS before the saved choice"


def test_spa_shell_has_korean_search_metadata_and_feed_discovery() -> None:
    """Non-JS search crawlers receive metadata matching the Korean-first home page."""
    html = Path("web-ui/index.html").read_text(encoding="utf-8")
    assert '<html lang="ko">' in html
    assert "<title>AI 논문 검색·리뷰 도구 | 집현전</title>" in html
    assert 'name="description"' in html and "원문 근거" in html
    assert 'name="robots" content="index, follow, max-image-preview:large' in html
    assert 'property="og:locale" content="ko_KR"' in html
    assert 'rel="alternate" type="application/rss+xml" href="/feed.xml"' in html
    assert '"@type": "WebSite"' in html and '"alternateName": "집현전"' in html


def test_ssr_sets_theme_before_paint(client: TestClient) -> None:
    """SSR blog pages set data-theme early so it isn't lost pre-hydration."""
    for path in ("/blog", f"/blog/{PUBLISHED_SLUG}", "/blog/category/engineering"):
        html = client.get(path).text
        assert "data-theme" in html, f"missing theme script on {path}"
        assert "'dark'" in html, f"missing default-dark theme on {path}"


def test_ssr_post_has_single_h1(client: TestClient) -> None:
    """The duplicate leading content H1 is stripped so only the title H1 remains."""
    html = client.get(f"/blog/{PUBLISHED_SLUG}").text
    # Exactly one <h1 — the title. The content's leading "# Heading" is dropped.
    assert html.count("<h1") == 1
    assert 'class="blog-detail-title"' in html
    assert ">Heading</h1>" not in html


def test_latex_note_delimiters_are_normalized_before_markdown() -> None:
    r"""PaperWiki-style \( ... \) and \[ ... \] delimiters do not get markdown-escaped."""
    text = "Inline \\(\\tilde A\\) and block:\n\\[\n\\mathcal{L}=x\n\\]"

    normalized = _normalize_latex_delimiters(text)

    assert "$\\tilde A$" in normalized
    assert "$$\\mathcal{L}=x$$" in normalized
    assert "\\(" not in normalized
    assert "\\[" not in normalized


def test_indented_display_math_fences_are_aligned_at_column_zero() -> None:
    r"""PaperWiki list indentation must not shift only one display-math fence."""
    text = "- formula:\n  \\[\n  \\mathcal{U}(s)=x\n  \\]\n  explanation\n\n\\[y=z\\]"

    normalized = _normalize_blog_markdown(text)

    assert "\n  $$" not in normalized
    assert normalized.count("\n$$\n") == 3
    assert "$$\n\\mathcal{U}(s)=x\n$$" in normalized
    assert "$$\ny=z\n$$" in normalized
    assert "explanation" in normalized


def test_ssr_post_keeps_latex_backslashes_after_normalization(client: TestClient) -> None:
    r"""SSR should render math fallback instead of exposing raw or escaped delimiters."""
    html = client.get(f"/blog/{PUBLISHED_SLUG}").text

    assert "blog-math-inline" in html
    assert "blog-math-display" in html
    assert "\\tilde A" in html
    assert "$\\tilde A$" not in html
    assert "(\\tilde A)" not in html
    assert "$$\\mathcal{L}=x$$" not in html


def test_ssr_post_has_related_and_prevnext_links(client: TestClient) -> None:
    """A post links to related posts and to its chronological neighbour."""
    html = client.get(f"/blog/{PUBLISHED_SLUG}").text
    assert "blog-related" in html
    assert "blog-prevnext" in html
    # The other published post is reachable from this one (not star-shaped).
    assert f"/blog/{KOREAN_SLUG}" in html


def test_blog_index_grouped_by_category(client: TestClient) -> None:
    """The SSR index groups posts under a category heading linking to the hub."""
    html = client.get("/blog").text
    assert "/blog/category/engineering" in html
    assert ">Engineering</a>" in html


def test_blog_index_renders_every_nonempty_category(monkeypatch) -> None:
    """The /blog index links every category hub and its posts, not just one.

    Non-JS crawlers discover posts by following anchors from /blog, so the
    paper-review section must not be orphaned behind client-side navigation.
    """
    review_post = {
        "id": "ffff2222dddd",
        "title": "DeepWalk Review",
        "slug": "deepwalk-review-ffff2222",
        "excerpt": "A deep review of DeepWalk.",
        "content": "Review body.",
        "author": "test-admin",
        "tags": ["PaperReview"],
        "thumbnail_url": None,
        "created_at": "2026-04-01T09:00:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 1,
        "category": "paper-review",
    }
    monkeypatch.setattr("routers.seo._load_posts", lambda: [*_FIXED_POSTS, review_post])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    html = TestClient(app).get("/blog").text
    assert "/blog/category/paper-review" in html
    assert ">Paper Reviews</a>" in html
    assert f'/blog/{review_post["slug"]}' in html
    assert "/blog/category/engineering" in html
    assert ">Engineering</a>" in html
    assert f"/blog/{PUBLISHED_SLUG}" in html


def test_paper_review_hub_uses_append_order_for_same_time_publications(monkeypatch) -> None:
    """Paper Reviews shows the later-published item first when dates tie."""
    shared = {
        "excerpt": "Review excerpt.",
        "content": "Review body.",
        "author": "test-admin",
        "tags": ["PaperReview"],
        "thumbnail_url": None,
        "created_at": "2026-08-08T00:00:00+09:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 1,
        "category": "paper-review",
    }
    first = {**shared, "id": "first", "title": "First review", "slug": "first-review"}
    second = {**shared, "id": "second", "title": "Second review", "slug": "second-review"}
    monkeypatch.setattr("routers.seo._load_posts", lambda: [first, second])

    html = TestClient(app).get("/blog/category/paper-review").text

    assert html.index("Second review") < html.index("First review")


def test_paper_review_post_links_reviewed_paper_in_json_ld(monkeypatch) -> None:
    """A review citing '**Paper:** …' emits ScholarlyArticle + about/citation."""
    review_post = {
        "id": "eeee3333aaaa",
        "title": "DeepWalk Review",
        "slug": "deepwalk-review-eeee3333",
        "excerpt": "A deep review of DeepWalk.",
        "content": (
            "# DeepWalk Review\n\n"
            '**Paper:** Perozzi, Bryan; Al-Rfou, Rami; Skiena, Steven. (2014). '
            '"DeepWalk: Online Learning of Social Representations." '
            "*KDD 2014*, arXiv:1403.6652. https://doi.org/10.1145/2623330.2623732\n\n"
            "## Review\n\nBody text."
        ),
        "author": "test-admin",
        "tags": ["PaperReview"],
        "thumbnail_url": None,
        "created_at": "2026-04-01T09:00:00",
        "updated_at": None,
        "published": True,
        "reading_time_min": 1,
        "category": "paper-review",
    }
    monkeypatch.setattr("routers.seo._load_posts", lambda: [*_FIXED_POSTS, review_post])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    html = TestClient(app).get(f"/blog/{review_post['slug']}").text

    arxiv_url = "https://arxiv.org/abs/1403.6652"
    assert '"@type": "ScholarlyArticle"' in html
    assert f'"@id": "{arxiv_url}"' in html
    assert '"name": "DeepWalk: Online Learning of Social Representations"' in html
    assert f'"about": {{"@id": "{arxiv_url}"}}' in html
    assert f'"citation": {{"@id": "{arxiv_url}"}}' in html
    assert '"propertyID": "arXiv", "value": "1403.6652"' in html
    assert '"propertyID": "DOI", "value": "10.1145/2623330.2623732"' in html
    assert '"name": "Perozzi, Bryan"' in html


def test_non_review_post_has_no_scholarly_article(client: TestClient) -> None:
    """Posts without a paper citation keep their JSON-LD unchanged."""
    html = client.get(f"/blog/{PUBLISHED_SLUG}").text
    assert "ScholarlyArticle" not in html
    assert '"citation"' not in html


def _series_fixture_posts() -> list[dict]:
    """Two published members of the gnn series plus the base fixtures."""
    from routers.seo import BLOG_SERIES

    slugs = BLOG_SERIES["gnn"]["slugs"]
    members = [
        {
            "id": f"series{i}",
            "title": f"Series Post {i}",
            "slug": slug,
            "excerpt": f"Excerpt {i}.",
            "content": "Body text.",
            "author": "test-admin",
            "tags": ["PaperReview"],
            "thumbnail_url": None,
            "created_at": f"2026-05-0{i + 1}T09:00:00",
            "updated_at": None,
            "published": True,
            "reading_time_min": 1,
            "category": "paper-review",
        }
        for i, slug in enumerate(slugs[:2])
    ]
    return [*_FIXED_POSTS, *members]


def _assert_series_main_ends_after_reading(markup: str) -> str:
    main_start = markup.index('<main id="main" class="blog-content">')
    main_end = markup.index("</main>", main_start)
    main = markup[main_start:main_end]
    reading_start = main.index('<section class="blog-series-reading"')
    reading_end = main.index("</section>", reading_start) + len("</section>")
    assert main[reading_end:].strip() == ""
    for removed in (
        'class="blog-series-resources"',
        'class="geo-comparison"',
        'class="geo-evidence"',
        'id="series-about-title"',
        'id="series-guide-title"',
        'id="series-stage-',
        'id="geo-comparison-title"',
        'id="series-evidence-title"',
        'id="series-evidence-',
        'href="#series-about-title"',
        'href="#series-guide-title"',
        'href="#series-stage-',
        'href="#geo-comparison-title"',
        'href="#series-evidence-',
    ):
        assert removed not in markup
    return main


def test_blog_index_pins_development_series_first(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    posts = _series_fixture_posts()
    posts.append(
        {
            **posts[-1],
            "id": "development-series",
            "slug": BLOG_SERIES["jiphyeonjeon-build"]["slugs"][0],
            "category": "engineering",
        }
    )
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    response = TestClient(app).get("/blog")
    assert response.status_code == 200
    assert response.text.index('href="/blog/series/jiphyeonjeon-build"') < response.text.index(
        'href="/blog/series/gnn"'
    )


def test_development_series_description_avoids_fixed_chapter_total() -> None:
    from routers.seo import BLOG_SERIES

    assert (
        "집현전을 만들며 남긴 개발 기록을 시간순으로 읽습니다."
        in BLOG_SERIES["jiphyeonjeon-build"]["description"]
    )


def test_dwe_series_ends_with_systematic_contextualized_embedding_comparison() -> None:
    from routers.seo import BLOG_SERIES

    slug = "a-systematic-comparison-contextualized-word-embeddings-lexical-semantic-change"
    assert len(BLOG_SERIES["dwe"]["slugs"]) == 12
    assert BLOG_SERIES["dwe"]["slugs"][-1] == slug
    assert "동적 단어 임베딩의 핵심 논문을 읽습니다." in BLOG_SERIES["dwe"]["description"]


def test_graphrag_series_preserves_method_order_then_closes_with_evaluation() -> None:
    from routers.seo import BLOG_SERIES

    slugs = BLOG_SERIES["graphrag"]["slugs"]
    assert slugs == [
        "knowledge-graph-prompting-multi-document-qa",
        "ms-graphrag-global-query-focused-summarization",
        "hipporag-neurobiologically-inspired-long-term-memory",
        "lightrag-dual-level-graph-rag",
        "hipporag2-from-rag-to-memory",
        "causalrag-causal-graph-retrieval",
        "leanrag-semantic-aggregation-hierarchical-retrieval",
        "linearrag-linear-graph-retrieval-augmented-generation",
        "deep-graphrag",
        "causalrag2-hugrag-hierarchical-causal-gating",
        "ragu",
        "rag-vs-graphrag-systematic-evaluation",
    ]
    assert "방법론을 기초 연구부터 최초 공개 순서로 읽고, 마지막에 종합 평가" in (
        BLOG_SERIES["graphrag"]["description"]
    )
    assert "기초 연구부터 최초 공개 순서" in BLOG_SERIES["graphrag"]["description"]


def test_google_research_series_preserves_agent_rag_order() -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["google-research"]
    assert series["slugs"] == [
        "recast",
        "earth-ai-gra",
        "deepsearchqa",
        "facts-grounding",
        "self-improvement-memory",
    ]
    assert len(series["slugs"]) == 5
    assert "검색 증강 생성(RAG)" in series["description"]
    assert "FACTS Grounding" in series["description"]
    assert "에이전트의 자기 개선을 위한 메모리" in series["description"]
    assert series["hero"]["src"] == "/series/google-research.webp"


def test_sakana_ai_series_preserves_model_and_agent_research_order() -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["sakana-ai"]
    assert series["title"] == "Sakana AI GNN·LLM·에이전트 논문 리뷰 시리즈"
    assert series["description"] == (
        "그래프 신경망(GNN)과 대규모 언어 모델(LLM), 에이전트를 포함한 Sakana AI의 연구를 살펴봅니다. "
        "진화적 모델 병합부터 Transformer Squared와 HiLB-Nets까지, 모델 조합과 구조를 바꾸는 접근을 순서대로 비교합니다. "
        "이어 Evolutionary Context Search, Agentic Scientist, AutoSim, Darwin Gödel Machine, CoffeeBench를 차례로 읽으며 "
        "에이전트의 문맥 탐색, 자동화된 과학 연구, 시뮬레이션과 자기 개선, 연구 평가를 다룹니다."
    )
    assert series["slugs"] == [
        "evolutionary-model-merge",
        "transformer-squared",
        "hilbnets",
        "evolutionary-context-search",
        "agentic-scientist",
        "autosim",
        "darwin-godel-machine",
        "coffeebench",
    ]
    assert len(series["slugs"]) == 8
    assert series["hero"]["src"] == "/series/sakana-ai.webp"
    assert list(BLOG_SERIES).index("sakana-ai") == list(BLOG_SERIES).index("google-research") + 1


def test_moonshot_ai_series_preserves_agent_and_depth_attention_order() -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["moonshot-ai"]
    assert series["title"] == "Moonshot AI LLM 에이전트·어텐션 논문 리뷰 시리즈"
    assert series["description"] == (
        "Moonshot AI의 대규모 언어 모델과 어텐션 연구를 살펴봅니다. "
        "Kimi K2는 도구 사용을 바탕으로 에이전트 능력을 확장하고, Kimi K2.5는 여러 에이전트가 작업을 병렬로 나누어 수행하는 방식을 다룹니다. "
        "Attention Residuals는 토큰 위치 사이에서 가중치를 계산하는 일반 어텐션과 달리, 층의 깊이 방향으로 이전 표현을 선택해 더하는 잔차 연결을 제안합니다. "
        "도구를 쓰는 에이전트, 병렬 협업, 토큰 축과 깊이 축의 정보 전달을 구분하고 "
        "Kimi-Dev의 코드 연구와 Kimi K3 기술 보고서도 살펴봅니다."
    )
    assert series["slugs"] == ["kimi-k2", "kimi-k2-5", "attention-residuals", "kimi-dev", "kimi-k3"]
    assert len(series["slugs"]) == 5
    assert series["hero"]["src"] == "/series/moonshot-ai.webp"
    assert list(BLOG_SERIES).index("moonshot-ai") == list(BLOG_SERIES).index("sakana-ai") + 1
    assert "kimi-linear" in BLOG_SERIES["efficient-attention"]["slugs"]


def test_deepmind_gnn_series_distinguishes_simulation_forecast_and_materials_evaluations() -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["deepmind-gnn"]
    assert series["title"] == "Google DeepMind GNN 논문 리뷰 시리즈"
    assert series["slugs"] == ["meshgraphnets", "graphcast", "gencast", "gnome"]
    assert list(BLOG_SERIES).index("deepmind-gnn") == list(BLOG_SERIES).index("moonshot-ai") + 1
    assert series["hero"] == {"src": "/series/google-research.webp", "alt": "Google 로고"}
    assert "시뮬레이션 궤적의 오차" in series["description"]
    assert "HRES와 비교한 결정론적 예보 정확도" in series["description"]
    assert "ECMWF ENS와 비교한 확률적 예보 성능" in series["description"]
    assert "GNoME는 결정 구조를 그래프로 표현" in series["description"]
    assert "(DFT) 계산으로 평가한 결정의 열역학적 안정성" in series["description"]


def test_gnn_llm_series_distinguishes_language_model_roles_and_prediction_targets() -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["gnn-llm"]
    assert series["title"] == "GNN과 언어 모델 논문 리뷰 시리즈"
    assert series["slugs"] == [
        "glem",
        "tape-gnn",
        "graphgpt",
        "llaga",
        "g-retriever",
        "gfm-rag",
        "qa-gnn",
        "greaselm",
    ]
    assert list(BLOG_SERIES).index("gnn-llm") == list(BLOG_SERIES).index("deepmind-gnn") + 1
    assert "hero" not in series
    description = series["description"]
    assert "인코더 언어 모델(LM)" in description
    assert "생성형 대규모 언어 모델(LLM)" in description
    assert "최종 목표는 여전히 노드 분류" in description
    assert "노드 분류와 링크 예측의 결과를 텍스트로" in description
    assert "그 내용을 바탕으로 자연어 답변을 생성" in description


@pytest.mark.parametrize(
    ("series_id", "slugs", "description_phrase"),
    [
        (
            "minimax",
            [
                "minimax-01",
                "minimax-m1",
                "minimax-m2",
                "minimax-sparse-attention",
                "minimax-sparse-attention-2",
                "minimax-m4",
                "minimax-code",
                "tree-msa",
            ],
            "MiniMax-Code와 Tree-MSA",
        ),
        (
            "qwen",
            [
                "qwen",
                "qwen2",
                "qwen2-5",
                "qwen2-5-1m",
                "qwen3",
                "gated-attention",
                "qwen3-8-next",
                "tongyi-deepresearch",
                "recall-or-recheck",
            ],
            "Qwen 계열과 별도로 Alibaba의 Tongyi DeepResearch 연구 보고서와 "
            "Tongyi가 공동으로 수행한 모바일 에이전트 메모리 연구인 Recall or Recheck",
        ),
        (
            "deepseek",
            [
                "deepseek-llm",
                "deepseekmoe",
                "deepseekmath",
                "deepseek-v3",
                "deepseek-r1",
                "native-sparse-attention",
                "deepseek-v3-2",
                "mhc",
                "engram",
                "deepseek-v4",
                "deepseek-v4-1-flash",
                "deepseekmath-v2",
            ],
            "DeepSeekMath-V2",
        ),
    ],
)
def test_frontier_ai_series_appends_reports_without_reordering(
    series_id: str, slugs: list[str], description_phrase: str
) -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES[series_id]
    assert series["slugs"] == slugs
    assert len(series["slugs"]) == len(slugs)
    assert description_phrase in series["description"]


@pytest.mark.parametrize(
    "series_id",
    [
        "agent-skills",
        "agent-harness",
        "agent-memory",
        "efficient-attention",
        "gnn",
        "graphrag",
        "upstage-solar",
        "minimax",
        "qwen",
        "deepseek",
        "google-research",
        "sakana-ai",
        "moonshot-ai",
        "deepmind-gnn",
        "gnn-llm",
    ],
)
def test_published_series_order_discovery_and_continuation(monkeypatch, series_id) -> None:
    import json
    import re

    from routers.seo import BLOG_SERIES

    slugs = BLOG_SERIES[series_id]["slugs"]
    posts = [
        {**_FIXED_POSTS[0], "id": slug, "slug": slug, "title": slug}
        for slug in reversed(slugs)
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    client = TestClient(app)
    path = f"/blog/series/{series_id}"
    response = client.get(path)
    assert response.status_code == 200
    main = _assert_series_main_ends_after_reading(response.text)
    reading = main[main.index('<section class="blog-series-reading"'):]
    assert re.findall(r'href="/blog/([^"]+)"', reading) == slugs
    script = re.search(
        r'<script type="application/ld\+json" id="seo-json-ld">(.*?)</script>',
        response.text,
        re.DOTALL,
    )
    graph = json.loads(script.group(1))["@graph"]
    collection = next(node for node in graph if node.get("@type") == "CollectionPage")
    assert collection["mainEntity"]["numberOfItems"] == len(slugs)
    assert [
        item["url"].rsplit("/", 1)[-1]
        for item in collection["mainEntity"]["itemListElement"]
    ] == slugs
    assert f'href="{path}"' in client.get("/blog").text
    assert f"https://jiphyeonjeon.kr{path}" in client.get("/sitemap.xml").text
    assert f"https://jiphyeonjeon.kr{path}" in client.get("/llms.txt").text
    for index, slug in enumerate(slugs):
        html = client.get(f"/blog/{slug}").text
        assert f'href="{path}"' in html
        if index:
            assert f'rel="prev" href="/blog/{slugs[index - 1]}"' in html
        if index < len(slugs) - 1:
            assert f'rel="next" href="/blog/{slugs[index + 1]}"' in html
        else:
            assert f'href="{path}#series-reading-title"' in html
            assert 'class="blog-series-next-primary"' not in html


def test_series_hero_renders_only_for_series_that_declare_one(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    posts = [
        {**_FIXED_POSTS[0], "id": slug, "slug": slug, "title": slug}
        for series_id in ("upstage-solar", "gnn", "gnn-llm")
        for slug in BLOG_SERIES[series_id]["slugs"]
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    client = TestClient(app)

    solar = _assert_series_main_ends_after_reading(client.get("/blog/series/upstage-solar").text)
    header = solar[solar.index('<header class="blog-header">') : solar.index("</header>")]
    assert (
        '<figure class="blog-series-hero"><img src="/series/upstage-solar.webp" '
        'alt="Solar 모델 로고" width="480" height="480"'
    ) in header
    assert header.index('class="blog-series-hero"') < header.index('class="blog-series-kicker"')

    for series_id in ("gnn", "gnn-llm"):
        assert "blog-series-hero" not in client.get(f"/blog/series/{series_id}").text


def test_graph_causality_series_follows_foundational_order() -> None:
    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["graph-causality"]
    assert series["title"] == "Graph causality 논문 리뷰 시리즈"
    assert series["slugs"] == [
        "pcm-partial-cross-mapping-eliminates-indirect-causal-influences",
        "cic-dynamical-causality-under-invisible-confounders",
        "ic2-interventional-dynamical-causality-under-latent-confounders",
    ]
    assert "인과 구조를 복원하려는 핵심 논문을 공개·기초 흐름 순서로 읽습니다." in (
        series["description"]
    )
    assert "공개·기초 흐름 순서" in series["description"]


def test_removed_urban_spatial_sociology_series_has_no_membership() -> None:
    from routers.seo import BLOG_SERIES, _series_membership

    assert "urban-spatial-sociology" not in BLOG_SERIES
    assert _series_membership(
        "transferable-human-mobility-network-reconstruction-with-neurogravity"
    ) is None
    assert _series_membership(
        "theory-informed-interpretable-graph-learning-urban-commuting-flows"
    ) is None
    assert TestClient(app).get("/blog/series/urban-spatial-sociology").status_code == 404


def test_series_hub_renders_ordered_list_and_item_list_schema(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    monkeypatch.setattr("routers.seo._load_posts", _series_fixture_posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    resp = TestClient(app).get("/blog/series/gnn")
    assert resp.status_code == 200
    html = resp.text
    assert '<link rel="canonical" href="https://jiphyeonjeon.kr/blog/series/gnn">' in html
    assert "GNN 논문 리뷰 시리즈" in html
    assert '"@type": "CollectionPage"' in html
    assert '"@type": "ItemList"' in html
    assert '"numberOfItems": 2' in html
    reading = html[html.index('<section class="blog-series-reading"'):html.index('</section>', html.index('<section class="blog-series-reading"'))]
    assert reading.index("Series Post 0") < reading.index("Series Post 1")
    assert reading.count('<ol class="blog-series-list">') == 1
    assert '<span class="blog-series-pos" aria-hidden="true">01</span>' in reading
    assert '<span class="blog-series-pos" aria-hidden="true">02</span>' in reading
    assert "noindex" not in html
    assert '<main id="main" class="blog-content">' in html
    assert '<span class="blog-row-cat" data-cat="paper-review">Paper Review</span>' in html
    # Count and minutes share one basis: the two published chapters (1 min each).
    assert "<span>2편 · 약 2분</span>" in html
    assert "아티클 11개" not in html
    assert '<p class="blog-series-kicker">SERIES</p>' in html
    description = BLOG_SERIES["gnn"]["description"]
    intro = description.split(". ", 1)[0] + "."
    assert f'<p class="blog-subtitle">{intro}</p>' in html
    main = _assert_series_main_ends_after_reading(html)
    assert description[len(intro):].strip() not in main
    assert '<aside class="blog-series-service" aria-label="집현전 서비스">' in html
    assert '<span class="blog-series-service-label">SERVICE</span>' in html
    assert '<ol data-count=' not in html
    assert 'class="blog-series-start-cta"' not in html
    assert "← 블로그로" in html


@pytest.mark.parametrize(
    "series_id",
    ["jiphyeonjeon-build", "gnn", "dwe", "graphrag", "graph-causality"],
)
def test_every_series_ssr_ends_after_its_reading_section(monkeypatch, series_id) -> None:
    import json
    import re

    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES[series_id]
    slug = series["slugs"][0]
    title = f"{series_id} visible series article"
    member = {
        **_FIXED_POSTS[0],
        "id": f"series-{series_id}",
        "slug": slug,
        "title": title,
        "published": True,
    }
    monkeypatch.setattr("routers.seo._load_posts", lambda: [*_FIXED_POSTS, member])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())

    response = TestClient(app).get(f"/blog/series/{series_id}")
    assert response.status_code == 200
    html = response.text
    main = _assert_series_main_ends_after_reading(html)
    assert f'<link rel="canonical" href="https://jiphyeonjeon.kr/blog/series/{series_id}">' in html
    assert f'href="/blog/{slug}"' in main
    assert title in main
    intro = series["description"].split(". ", 1)[0] + "."
    assert f'<p class="blog-subtitle">{intro}</p>' in main
    assert series["description"][len(intro):].strip() not in main
    graph_script = re.search(
        r'<script type="application/ld\+json" id="seo-json-ld">(.*?)</script>',
        html,
        re.DOTALL,
    )
    assert graph_script is not None
    graph = json.loads(graph_script.group(1))["@graph"]
    collection = next(node for node in graph if node.get("@type") == "CollectionPage")
    assert collection["description"] == series["description"]
    assert collection["mainEntity"]["numberOfItems"] == 1


def test_partial_series_membership_count_and_description_match_ssr_jsonld_and_llms(
    monkeypatch,
) -> None:
    import json
    import re

    from routers.seo import BLOG_SERIES

    series = BLOG_SERIES["gnn"]
    posts = _series_fixture_posts()
    posts.append(
        {
            **posts[-1],
            "id": "draft-gnn-member",
            "slug": series["slugs"][2],
            "title": "Draft GNN chapter that must stay private",
            "published": False,
            "created_at": "2026-12-31T00:00:00",
        }
    )
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    client = TestClient(app)

    page = client.get("/blog/series/gnn").text
    description = series["description"]
    assert description.startswith(
        "그래프 표현 학습과 그래프 신경망(GNN)의 핵심 논문을 읽는 시리즈입니다."
    )
    assert '<meta name="description" content="' + description + '">' in page
    assert "<span>2편 · 약 2분</span>" in page
    script = re.search(
        r'<script type="application/ld\+json" id="seo-json-ld">(.*?)</script>',
        page,
        re.DOTALL,
    )
    assert script is not None
    graph = json.loads(script.group(1))["@graph"]
    collection = next(node for node in graph if node.get("@type") == "CollectionPage")
    assert collection["description"] == description
    item_list = collection["mainEntity"]
    assert item_list["numberOfItems"] == 2
    assert [item["url"].rsplit("/", 1)[-1] for item in item_list["itemListElement"]] == (
        series["slugs"][:2]
    )

    llms = client.get("/llms.txt").text
    expected_series_line = (
        f"- [{series['title']}](https://jiphyeonjeon.kr/blog/series/gnn) "
        f"(2 posts, in recommended reading order): {description}"
    )
    assert expected_series_line in llms
    for rendered in (page, llms):
        assert "Draft GNN chapter that must stay private" not in rendered
    assert series["slugs"][2] not in llms
    main = _assert_series_main_ends_after_reading(page)
    reading = main[main.index('<section class="blog-series-reading"'):]
    assert series["slugs"][2] not in reading
    assert "Draft GNN chapter that must stay private" not in reading


def test_series_ssr_loads_lazy_styles_without_javascript(tmp_path, monkeypatch, caplog) -> None:
    import json
    from routers import seo

    index = tmp_path / "index.html"
    index.write_text('<link rel="stylesheet" href="/assets/base.css">')
    manifest = tmp_path / seo._SERIES_MANIFEST
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets/shared.css").write_text("/* shared */")
    series_css = ".blog-series-list{display:grid}"
    (tmp_path / "assets/series.css").write_text(series_css)
    manifest.write_text(json.dumps({
        "src/components/SeriesPage.tsx": {
            "imports": ["shared"],
            "css": ["assets/series.css", "assets/shared.css"],
        },
        "shared": {
            "imports": ["src/components/SeriesPage.tsx"],
            "css": ["assets/shared.css", "https://untrusted.test/x.css", "assets/../private.css"],
        },
    }))
    monkeypatch.setattr(seo, "DIST_INDEX", index)
    monkeypatch.setattr(seo, "_load_posts", _series_fixture_posts)
    markup = TestClient(app).get("/blog/series/gnn").text
    _assert_series_main_ends_after_reading(markup)
    assert '<ol class="blog-series-list">' in markup
    assert 'class="blog-row-excerpt"' in markup
    assert series_css in (tmp_path / "assets/series.css").read_text()
    assert markup.count('href="/assets/shared.css"') == 1
    assert markup.count('href="/assets/series.css"') == 1
    assert markup.index('href="/assets/shared.css"') < markup.index('href="/assets/series.css"')
    assert "untrusted.test" not in markup
    assert "private.css" not in markup
    assert "series_stylesheets_invalid_built_manifest" in caplog.text


@pytest.mark.parametrize("content", [None, "{", "[]", '{"src/components/SeriesPage.tsx": null}'])
def test_missing_or_malformed_series_manifest_keeps_content_available(tmp_path, monkeypatch, caplog, content) -> None:
    from routers import seo

    monkeypatch.setattr(seo, "DIST_INDEX", tmp_path / "index.html")
    (tmp_path / "index.html").write_text("<html></html>")
    if content is not None:
        manifest = tmp_path / seo._SERIES_MANIFEST
        manifest.write_text(content)
    monkeypatch.setattr(seo, "_load_posts", _series_fixture_posts)
    markup = TestClient(app).get("/blog/series/gnn").text
    _assert_series_main_ends_after_reading(markup)
    assert "Series Post 0" in markup
    assert '<ol class="blog-series-list">' in markup
    assert 'class="blog-row-excerpt"' in markup
    assert seo._series_stylesheets() == ""
    assert "series_stylesheets_invalid_built_manifest" in caplog.text


def test_series_styles_unbuilt_development_is_not_a_broken_release(tmp_path, monkeypatch, caplog) -> None:
    from routers import seo

    monkeypatch.setattr(seo, "DIST_INDEX", tmp_path / "index.html")
    assert seo._series_stylesheets() == ""
    assert "series_stylesheets_invalid_built_manifest" not in caplog.text


def test_series_manifest_survives_artifact_hidden_file_filter(tmp_path, monkeypatch, caplog) -> None:
    import json
    import shutil
    from routers import seo

    source = tmp_path / "build"
    (source / "assets").mkdir(parents=True)
    (source / "index.html").write_text("<html></html>")
    series_css = ".blog-series-list{display:grid}"
    (source / "assets/series.css").write_text(series_css)
    (source / seo._SERIES_MANIFEST).write_text(json.dumps({
        "src/components/SeriesPage.tsx": {"css": ["assets/series.css"]},
    }))
    (source / ".hidden").write_text("excluded")
    uploaded = tmp_path / "uploaded"
    shutil.copytree(source, uploaded, ignore=shutil.ignore_patterns(".*"))
    assert not (uploaded / ".hidden").exists()
    assert (uploaded / seo._SERIES_MANIFEST).is_file()
    assert (uploaded / "assets/series.css").read_text() == series_css
    config = (Path(__file__).resolve().parents[1] / "web-ui/vite.config.ts").read_text()
    assert f"manifest: '{seo._SERIES_MANIFEST}'" in config
    monkeypatch.setattr(seo, "DIST_INDEX", uploaded / "index.html")
    assert seo._series_stylesheets() == '<link rel="stylesheet" href="/assets/series.css">'
    monkeypatch.setattr(seo, "_load_posts", _series_fixture_posts)
    markup = TestClient(app).get("/blog/series/gnn").text
    _assert_series_main_ends_after_reading(markup)
    assert '<ol class="blog-series-list">' in markup
    assert 'class="blog-row-excerpt"' in markup
    assert "series_stylesheets_invalid_built_manifest" not in caplog.text
    (uploaded / "assets/series.css").unlink()
    assert seo._series_stylesheets() == ""
    assert "series_stylesheets_invalid_built_manifest" in caplog.text


def test_series_reading_list_is_flat_and_uses_two_digit_positions_and_full_excerpts() -> None:
    from routers.seo import _series_reading_list_html

    ordered = [
        {
            "slug": f"post-{index}",
            "title": f"Post {index}",
            "excerpt": f"Full opening. Additional context {index}.",
            "category": "engineering",
            "reading_time_min": index,
            "thumbnail_url": None,
        }
        for index in range(1, 13)
    ]
    markup = _series_reading_list_html(ordered)
    assert markup.count('<ol class="blog-series-list">') == 1
    assert markup.index('href="/blog/post-1"') < markup.index('href="/blog/post-2"')
    assert markup.index('href="/blog/post-11"') < markup.index('href="/blog/post-12"')
    for position in ("01", "02", "10", "12"):
        assert f'<span class="blog-series-pos" aria-hidden="true">{position}</span>' in markup
    assert "Full opening. Additional context 1." in markup
    assert '<div class="blog-series-row-meta">' in markup
    assert '<span class="blog-row-cat" data-cat="engineering">Engineering</span>' in markup
    assert '<h3 class="blog-row-title">Post 12</h3>' in markup


def test_series_publication_gate_omits_drafts_from_list_and_jsonld(monkeypatch) -> None:
    import json
    import re

    from routers.seo import BLOG_SERIES

    posts = _series_fixture_posts()
    posts[-2]["published"] = False
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    markup = TestClient(app).get("/blog/series/gnn").text
    first, second = BLOG_SERIES["gnn"]["slugs"][:2]
    main = _assert_series_main_ends_after_reading(markup)
    reading = main[main.index('<section class="blog-series-reading"'):]
    assert f'href="/blog/{first}"' not in reading
    assert f'href="/blog/{second}"' in reading
    graph_script = re.search(
        r'<script type="application/ld\+json" id="seo-json-ld">(.*?)</script>',
        markup,
        re.DOTALL,
    )
    assert graph_script is not None
    graph = json.loads(graph_script.group(1))["@graph"]
    collection = next(node for node in graph if node.get("@type") == "CollectionPage")
    item_list = collection["mainEntity"]
    assert item_list["numberOfItems"] == 1
    assert [item["url"].rsplit("/", 1)[-1] for item in item_list["itemListElement"]] == [second]
    assert first not in graph_script.group(1)
    assert "Series Post 0" not in reading
    assert "Series Post 0" not in graph_script.group(1)


def test_series_rows_use_created_dates_only_and_ssr_matches_published_jsonld(monkeypatch) -> None:
    import json
    import re

    from routers.seo import BLOG_SERIES

    series_slugs = BLOG_SERIES["gnn"]["slugs"]
    fixture = _series_fixture_posts()
    first, second = fixture[-2:]
    first = {
        **first,
        "title": 'First <script>alert("x")</script> & "quoted"',
        "excerpt": "Full <b>excerpt</b> & context. A second sentence remains visible.",
        "created_at": "2025-02-03T09:00:00+09:00",
        "updated_at": "2026-11-30T09:00:00+09:00",
        "modified_at": "2026-12-01T09:00:00+09:00",
        "thumbnail_url": "/api/blog/figures/series-first.png",
    }
    second = {
        **second,
        "created_at": "2025-02-30T09:00:00",
        "updated_at": "2026-01-01T09:00:00",
        "thumbnail_url": "/api/blog/figures/series-second.png",
    }
    third = {
        **second,
        "id": "series-third",
        "slug": series_slugs[2],
        "title": "Third published chapter",
        "created_at": None,
        "updated_at": "2026-01-02T09:00:00",
        "thumbnail_url": None,
    }
    draft = {
        **third,
        "id": "series-draft",
        "slug": series_slugs[3],
        "title": "Draft chapter must not appear",
        "published": False,
    }
    # Deliberately reverse source order: configured series order must win.
    monkeypatch.setattr("routers.seo._load_posts", lambda: [*fixture[:-2], second, first, third, draft])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    page = TestClient(app).get("/blog/series/gnn").text
    reading = page[page.index('<section class="blog-series-reading"'):page.index('</section>', page.index('<section class="blog-series-reading"'))]
    assert reading.count('<ol class="blog-series-list">') == 1
    assert reading.index(f'href="/blog/{series_slugs[0]}"') < reading.index(f'href="/blog/{series_slugs[1]}"')
    assert reading.index(f'href="/blog/{series_slugs[1]}"') < reading.index(f'href="/blog/{series_slugs[2]}"')
    assert '<span class="blog-series-pos" aria-hidden="true">01</span>' in reading
    assert '<span class="blog-series-pos" aria-hidden="true">03</span>' in reading
    assert 'datetime="2025-02-03">2025.02.03</time>' in reading
    assert 'datetime="2026-11-30"' not in reading
    assert 'datetime="2025-02-30"' not in reading
    assert 'datetime="2026-01-01"' not in reading
    assert 'datetime="2026-01-02"' not in reading
    assert 'First &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;quoted&quot;' in reading
    assert "<script>alert(\"x\")</script>" not in reading
    assert 'Full &lt;b&gt;excerpt&lt;/b&gt; &amp; context. A second sentence remains visible.' in reading
    assert "Draft chapter must not appear" not in page
    assert 'loading="eager" decoding="async"' in reading
    assert 'loading="lazy" decoding="async"' in reading
    assert 'width="228" height="128"' in reading

    script = re.search(
        r'<script type="application/ld\+json" id="seo-json-ld">(.*?)</script>',
        page,
        re.DOTALL,
    )
    assert script is not None
    graph = json.loads(script.group(1))["@graph"]
    collection = next(node for node in graph if node.get("@type") == "CollectionPage")
    item_list = collection["mainEntity"]
    assert item_list["numberOfItems"] == 3
    assert [item["url"].rsplit("/", 1)[-1] for item in item_list["itemListElement"]] == series_slugs[:3]


def test_series_member_post_has_banner_and_is_part_of(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    monkeypatch.setattr("routers.seo._load_posts", _series_fixture_posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    first, second = BLOG_SERIES["gnn"]["slugs"][:2]
    html = TestClient(app).get(f"/blog/{first}").text
    assert '<nav class="blog-series"' in html
    assert 'href="/blog/series/gnn"' in html
    # Only 2 of the series slugs are published -> next link targets the 2nd,
    # and position is computed over published members only (1/2편).
    assert "1/2편" in html
    assert f'href="/blog/{second}">시리즈 다음 글' in html
    assert '"isPartOf": {"@id": "https://jiphyeonjeon.kr/blog/series/gnn#collection"}' in html


def test_series_member_article_ends_with_named_next_chapter(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    monkeypatch.setattr("routers.seo._load_posts", _series_fixture_posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    first, second = BLOG_SERIES["gnn"]["slugs"][:2]
    html = TestClient(app).get(f"/blog/{first}").text
    body_end = html.index('<nav class="blog-series-next" aria-label="시리즈 이어 읽기">')
    assert html.index('class="blog-detail-content"') < body_end < html.index("<footer")
    assert (
        f'<a class="blog-series-next-primary" rel="next" href="/blog/{second}">'
        "다음: Series Post 1 →</a>"
    ) in html
    assert 'class="blog-series-next-stage">1–2 · 노드를 벡터로 표현하기</span>' in html
    assert "blog-series-next-prev" not in html
    # The series nav already carries the reading-order neighbours, so members
    # do not get a second chronological prev/next block with contradicting links.
    assert 'class="blog-prevnext"' not in html

    last = TestClient(app).get(f"/blog/{second}").text
    assert "시리즈의 마지막 글입니다" in last
    assert 'href="/blog/series/gnn#series-reading-title">시리즈 목차로 돌아가기</a>' in last
    assert 'href="/blog/series/gnn#geo-comparison-title">논문 선택 비교 보기</a>' not in last
    assert "논문 선택 비교 보기" not in last
    assert f'<a class="blog-series-next-prev" rel="prev" href="/blog/{first}">' in last
    assert 'class="blog-series-next-primary"' not in last
    # Primary action precedes the tertiary previous link.
    assert last.index("blog-series-next-done") < last.index("blog-series-next-prev")


def test_non_member_article_keeps_chronological_neighbours_and_no_series_nav(
    monkeypatch,
) -> None:
    monkeypatch.setattr("routers.seo._load_posts", _series_fixture_posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    html = TestClient(app).get(f"/blog/{KOREAN_SLUG}").text
    assert "blog-series-next" not in html
    assert 'class="blog-prevnext"' in html


def test_empty_series_hub_is_noindex(client: TestClient) -> None:
    """Base fixtures publish no series members -> hub served noindex."""
    resp = client.get("/blog/series/gnn")
    assert resp.status_code == 200
    assert '<meta name="robots" content="noindex,nofollow">' in resp.text
    assert '<p role="status">아직 공개된 시리즈 글이 없습니다.</p>' in resp.text
    assert '<html lang="ko">' in resp.text
    assert 'class="blog-series-start-cta"' not in resp.text
    assert 'class="blog-series-meta"' not in resp.text
    assert '<ol class="blog-series-list">' not in resp.text
    _assert_series_main_ends_after_reading(resp.text)


def test_unknown_series_returns_404(client: TestClient) -> None:
    resp = client.get("/blog/series/zzz-unknown")
    assert resp.status_code == 404


def test_sitemap_lists_nonempty_series_hub_only(monkeypatch, client: TestClient) -> None:
    # Base fixtures: no members published -> series hub omitted.
    assert "/blog/series/gnn" not in client.get("/sitemap.xml").text
    monkeypatch.setattr("routers.seo._load_posts", _series_fixture_posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    assert "/blog/series/gnn" in TestClient(app).get("/sitemap.xml").text


def test_sitemap_series_hub_omits_lastmod_but_published_posts_keep_dates(monkeypatch) -> None:
    from routers.seo import BLOG_SERIES

    series_slug, draft_series_slug = BLOG_SERIES["gnn"]["slugs"][:2]
    series_post = {
        **_FIXED_POSTS[0],
        "slug": series_slug,
        "created_at": "2026-01-01T00:00:00",
        "updated_at": None,
        "published": True,
    }
    unrelated_post = {
        **_FIXED_POSTS[0],
        "slug": "newer-unrelated-post",
        "created_at": "2026-08-01T00:00:00",
        "updated_at": None,
        "published": True,
    }
    draft_post = {
        **_FIXED_POSTS[1],
        "slug": draft_series_slug,
        "created_at": "2026-12-31T00:00:00",
        "published": False,
    }
    monkeypatch.setattr(
        "routers.seo._load_posts", lambda: [series_post, unrelated_post, draft_post]
    )
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())

    root = ET.fromstring(TestClient(app).get("/sitemap.xml").text)
    namespace = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    entries = {
        entry.findtext("s:loc", namespaces=namespace): entry
        for entry in root.findall("s:url", namespace)
    }
    series_url = "https://jiphyeonjeon.kr/blog/series/gnn"
    series_entry = entries[series_url]
    assert series_entry.find("s:lastmod", namespace) is None
    assert entries[f"https://jiphyeonjeon.kr/blog/{series_slug}"].findtext(
        "s:lastmod", namespaces=namespace
    ) == "2026-01-01"
    assert entries["https://jiphyeonjeon.kr/blog/newer-unrelated-post"].findtext(
        "s:lastmod", namespaces=namespace
    ) == "2026-08-01"
    for static_url in (
        "https://jiphyeonjeon.kr/",
        "https://jiphyeonjeon.kr/introduce/",
        "https://jiphyeonjeon.kr/ko/introduce/",
    ):
        assert entries[static_url].find("s:lastmod", namespace) is None
    for content_hub_url in (
        "https://jiphyeonjeon.kr/blog",
        "https://jiphyeonjeon.kr/blog/tags",
    ):
        assert entries[content_hub_url].findtext(
            "s:lastmod", namespaces=namespace
        ) == "2026-08-01"
    assert f"https://jiphyeonjeon.kr/blog/{draft_series_slug}" not in entries
    assert all(
        "2026-12-31" not in (entry.findtext("s:lastmod", namespaces=namespace) or "")
        for entry in entries.values()
    )


def test_sitemap_category_lastmod_uses_only_published_category_posts(monkeypatch) -> None:
    posts = [
        {
            **_FIXED_POSTS[0],
            "slug": "engineering-post",
            "category": "engineering",
            "created_at": "2026-01-01T00:00:00",
        },
        {
            **_FIXED_POSTS[0],
            "slug": "review-post",
            "category": "paper-review",
            "created_at": "2026-03-01T00:00:00",
        },
        {
            **_FIXED_POSTS[0],
            "slug": "newer-engineering-post",
            "category": "engineering",
            "created_at": "2026-02-01T00:00:00",
        },
        {
            **_FIXED_POSTS[1],
            "slug": "draft-review-post",
            "category": "paper-review",
            "created_at": "2026-12-31T00:00:00",
        },
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())

    root = ET.fromstring(TestClient(app).get("/sitemap.xml").text)
    namespace = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    entries = {
        entry.findtext("s:loc", namespaces=namespace): entry
        for entry in root.findall("s:url", namespace)
    }
    assert entries["https://jiphyeonjeon.kr/blog/category/engineering"].findtext(
        "s:lastmod", namespaces=namespace
    ) == "2026-02-01"
    assert entries["https://jiphyeonjeon.kr/blog/category/paper-review"].findtext(
        "s:lastmod", namespaces=namespace
    ) == "2026-03-01"
    assert "https://jiphyeonjeon.kr/blog/draft-review-post" not in entries
    assert "https://jiphyeonjeon.kr/blog/category/engineering" in entries
    assert "https://jiphyeonjeon.kr/blog/category/paper-review" in entries


def test_sitemap_uses_valid_post_dates_for_easy_and_deep_views(monkeypatch) -> None:
    posts = [
        {
            **_FIXED_POSTS[0],
            "slug": "valid-updated-post",
            "created_at": "2026-01-01T00:00:00",
            "updated_at": "2026-04-05T12:00:00",
            "index_deep_view": True,
            "deep_content": "Deep version",
        },
        {
            **_FIXED_POSTS[0],
            "slug": "invalid-updated-post",
            "created_at": "2026-05-06T00:00:00",
            "updated_at": "not-a-date",
            "index_deep_view": True,
            "deep_content": "Deep version",
        },
        {
            **_FIXED_POSTS[0],
            "slug": "invalid-dates-post",
            "created_at": "2026-02-30T00:00:00",
            "updated_at": "2026-13-01T00:00:00",
            "index_deep_view": True,
            "deep_content": "Deep version",
        },
        {
            **_FIXED_POSTS[0],
            "slug": "missing-dates-post",
            "created_at": None,
            "updated_at": None,
            "index_deep_view": True,
            "deep_content": "Deep version",
        },
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())

    root = ET.fromstring(TestClient(app).get("/sitemap.xml").text)
    namespace = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    entries = {
        entry.findtext("s:loc", namespaces=namespace): entry
        for entry in root.findall("s:url", namespace)
    }
    for slug, expected_date in (
        ("valid-updated-post", "2026-04-05"),
        ("invalid-updated-post", "2026-05-06"),
    ):
        for suffix in ("", "?view=deep"):
            entry = entries[f"https://jiphyeonjeon.kr/blog/{slug}{suffix}"]
            assert entry.findtext("s:lastmod", namespaces=namespace) == expected_date
    for slug in ("invalid-dates-post", "missing-dates-post"):
        for suffix in ("", "?view=deep"):
            entry = entries[f"https://jiphyeonjeon.kr/blog/{slug}{suffix}"]
            assert entry.find("s:lastmod", namespace) is None
    for hub_url in (
        "https://jiphyeonjeon.kr/blog",
        "https://jiphyeonjeon.kr/blog/tags",
        "https://jiphyeonjeon.kr/blog/category/engineering",
    ):
        assert entries[hub_url].findtext(
            "s:lastmod", namespaces=namespace
        ) == "2026-05-06"

    # With only invalid/missing dates, neither posts nor hubs invent a date.
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts[2:])
    undated_root = ET.fromstring(TestClient(app).get("/sitemap.xml").text)
    assert undated_root.findall(".//s:lastmod", namespace) == []


def test_blog_index_omits_empty_category(client: TestClient) -> None:
    """A category with no published posts renders no section on /blog."""
    html = client.get("/blog").text
    assert "/blog/category/paper-review" not in html


def test_category_hub_renders_and_self_canonicalizes(client: TestClient) -> None:
    resp = client.get("/blog/category/engineering")
    assert resp.status_code == 200
    html = resp.text
    assert '<link rel="canonical" href="https://jiphyeonjeon.kr/blog/category/engineering">' in html
    assert "CollectionPage" in html
    assert f"/blog/{PUBLISHED_SLUG}" in html  # engineering posts listed
    assert "noindex" not in html


def test_empty_category_hub_is_noindex(client: TestClient) -> None:
    """paper-review has no posts in the fixtures, so its hub is served noindex."""
    resp = client.get("/blog/category/paper-review")
    assert resp.status_code == 200
    assert "noindex" in resp.text


def test_unknown_category_returns_404(client: TestClient) -> None:
    resp = client.get("/blog/category/totally-unknown")
    assert resp.status_code == 404
    assert "noindex" in resp.text


def test_sitemap_lists_nonempty_category_hub_only(client: TestClient) -> None:
    body = client.get("/sitemap.xml").text
    assert f"{'https://jiphyeonjeon.kr'}/blog/category/engineering" in body
    # llms.txt is discovered at its well-known root path, not via the sitemap,
    # and is not an indexable page — listing it only spent crawl budget.
    assert "https://jiphyeonjeon.kr/llms.txt" not in body
    assert "https://jiphyeonjeon.kr/llms-full.txt" not in body
    # No published paper-review posts in the fixtures -> hub omitted from sitemap.
    assert "/blog/category/paper-review" not in body


def test_deleted_slug_returns_410_noindex(client: TestClient, monkeypatch) -> None:
    deleted_slug = "deleted-post-zzzz9999"
    monkeypatch.setattr("routers.seo._load_deleted", lambda: {deleted_slug})
    resp = client.get(f"/blog/{deleted_slug}")
    assert resp.status_code == 410
    assert "noindex" in resp.text


def test_unknown_slug_still_returns_404(client: TestClient) -> None:
    resp = client.get("/blog/totally-unknown-slug-00000")
    assert resp.status_code == 404
    assert "noindex" in resp.text

def test_tags_hub_is_ssr_200_and_indexable(client: TestClient) -> None:
    """/blog/tags must not fall through to the /blog/{slug} handler (prod 404)."""
    resp = client.get("/blog/tags")
    assert resp.status_code == 200
    html = resp.text
    assert '<link rel="canonical" href="https://jiphyeonjeon.kr/blog/tags">' in html
    assert "noindex" not in html
    # Published tags are linked to the filtered list; unpublished ones are not.
    assert 'href="/blog?tag=rag"' in html
    assert f'href="/blog?tag={quote("리뷰")}"' in html
    assert "draft" not in html


def test_tags_hub_merges_case_variants(monkeypatch) -> None:
    posts = [
        {"slug": "a", "title": "A", "excerpt": "", "content": "", "tags": ["GraphRAG"],
         "published": True, "created_at": "2026-01-01T00:00:00+00:00"},
        {"slug": "b", "title": "B", "excerpt": "", "content": "", "tags": ["graphrag"],
         "published": True, "created_at": "2026-01-02T00:00:00+00:00"},
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    html = TestClient(app).get("/blog/tags").text
    assert html.count("?tag=") == 1, "case variants must collapse to one link"


def test_tags_hub_url_encodes_published_tag_values(monkeypatch) -> None:
    posts = [
        {
            "slug": "first",
            "title": "First",
            "excerpt": "",
            "content": "",
            "tags": ["GraphRAG", "R&D", "C++", "C#", "한국어&검색"],
            "published": True,
        },
        {
            "slug": "second",
            "title": "Second",
            "excerpt": "",
            "content": "",
            "tags": ["GraphRAG", "graphrag"],
            "published": True,
        },
        {
            "slug": "draft",
            "title": "Draft",
            "excerpt": "",
            "content": "",
            "tags": ["Draft Only", "Draft & Secret"],
            "published": False,
        },
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())

    class _Anchors(HTMLParser):
        def __init__(self) -> None:
            super().__init__()
            self.links: list[tuple[str, str]] = []
            self._href: str | None = None
            self._text: list[str] = []

        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            if tag == "a":
                self._href = dict(attrs).get("href")
                self._text = []

        def handle_data(self, data: str) -> None:
            if self._href is not None:
                self._text.append(data)

        def handle_endtag(self, tag: str) -> None:
            if tag == "a" and self._href is not None:
                self.links.append((self._href, "".join(self._text)))
                self._href = None

    parser = _Anchors()
    parser.feed(TestClient(app).get("/blog/tags").text)
    tag_links = {
        label: href
        for href, label in parser.links
        if urlsplit(href).path == "/blog" and "tag" in parse_qs(urlsplit(href).query)
    }
    expected_tags = {"GraphRAG", "R&D", "C++", "C#", "한국어&검색"}
    assert set(tag_links) == expected_tags
    for tag, href in tag_links.items():
        assert parse_qs(urlsplit(href).query) == {"tag": [tag]}


def test_tags_hub_head_request(client: TestClient) -> None:
    assert client.head("/blog/tags").status_code == 200


@pytest.mark.parametrize(
    ("path", "title"),
    [
        ("/blog", "AI 논문 리뷰 블로그 | 집현전"),
        ("/blog/category/engineering", "AI 연구 도구 개발 기록 | 집현전"),
        ("/blog/tags", "태그별 논문 리뷰 | 집현전"),
    ],
)
def test_blog_hubs_declare_korean(client: TestClient, path: str, title: str) -> None:
    body = client.get(path).text
    assert '<html lang="ko"' in body
    assert '<meta property="og:locale" content="ko_KR">' in body
    assert f"<title>{title}</title>" in body


def test_blog_hub_copy_matches_frontend() -> None:
    """The client rewrites the head on boot, so both sides must agree."""
    from routers import seo

    root = Path(__file__).resolve().parents[1] / "web-ui" / "src"
    hubs = " ".join((root / "seo" / "structuredData.ts").read_text(encoding="utf-8").split())
    tags = (root / "components" / "BlogTagsPage.tsx").read_text(encoding="utf-8")
    assert f"BLOG_TITLE = '{seo.BLOG_TITLE}';" in hubs
    assert f"BLOG_DESCRIPTION = '{seo.BLOG_DESCRIPTION}';" in hubs
    for category, (_label, description) in seo.BLOG_CATEGORIES.items():
        entry = f"{{ title: '{seo.CATEGORY_TITLES[category]}', description: '{description}', }}"
        assert re.search(rf"'?{category}'?: {re.escape(entry)}", hubs), category
    assert f"TAGS_TITLE = '{seo.TAGS_TITLE}';" in tags
    assert f"TAGS_DESCRIPTION = '{seo.TAGS_DESCRIPTION}';" in tags


def test_article_figures_carry_their_dimensions(monkeypatch, tmp_path) -> None:
    from PIL import Image

    (tmp_path / "figures").mkdir()
    Image.new("RGB", (800, 600)).save(tmp_path / "figures" / "a.png")
    (tmp_path / "figures" / "broken.png").write_bytes(b"not an image")
    monkeypatch.setattr("routers.blog.BLOG_DIR", tmp_path)
    figure = "/api/blog/figures/"
    post = {
        **_FIXED_POSTS[0],
        "content": f"![a]({figure}a.png)\n\n![b]({figure}broken.png)\n\n![m]({figure}missing.png)"
        f'\n\n<img src="{figure}a.png" width="300">'
        f"\n\n![v]({figure}a.png?v=2)\n\n![h](https://jiphyeonjeon.kr{figure}a.png)"
        f'\n\n<img src="{figure}nul\0.png">',
    }
    monkeypatch.setattr("routers.seo._load_posts", lambda: [post])
    monkeypatch.setattr("routers.seo._load_deleted", lambda: set())
    body = TestClient(app).get(f"/blog/{post['slug']}").text

    assert f'<img width="800" height="600" src="{figure}a.png"' in body
    assert f'<img src="{figure}broken.png"' in body
    assert f'<img src="{figure}missing.png"' in body
    assert f'<img src="{figure}a.png" width="300">' in body
    # The client re-renders the article from this payload.
    assert f'<img width="800" height="600" src="{figure}a.png?v=2"' in body
    assert f'<img width="800" height="600" src="https://jiphyeonjeon.kr{figure}a.png"' in body
    payload = json.loads(re.search(r'id="blog-bootstrap"[^>]*>(.*?)</script>', body, re.S).group(1))
    assert payload["post"]["figure_sizes"] == {
        f"{figure}a.png": [800, 600],
        f"{figure}a.png?v=2": [800, 600],
        f"https://jiphyeonjeon.kr{figure}a.png": [800, 600],
    }


def test_article_shell_holds_the_client_header_space(client: TestClient) -> None:
    body = client.get(f"/blog/{PUBLISHED_SLUG}").text
    order = ["blog-app-header", "blog-detail-layout", 'class="blog-detail-back" href="/blog"', "<h1"]
    positions = [body.index(part) for part in order]
    assert positions == sorted(positions)


def test_article_document_links_its_stylesheet(client: TestClient, monkeypatch, tmp_path) -> None:
    from routers import seo

    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "blog.css").write_text("")
    (tmp_path / "assets" / "index.css").write_text("")
    (tmp_path / "index.html").write_text('<link rel="stylesheet" href="/assets/index.css">')
    (tmp_path / "series-manifest.json").write_text(
        json.dumps({"src/components/BlogPage.tsx": {"css": ["assets/index.css", "assets/blog.css"]}})
    )
    monkeypatch.setattr(seo, "DIST_INDEX", tmp_path / "index.html")
    body = client.get(f"/blog/{PUBLISHED_SLUG}").text
    assert body.count("/assets/blog.css") == 1
    assert body.count("/assets/index.css") == 1


def test_hubs_link_the_list_stylesheet(client: TestClient, monkeypatch) -> None:
    from routers import seo

    monkeypatch.setattr(seo, "_series_stylesheets", lambda entry: f"<!--css:{entry}-->")
    for path in ("/blog", "/blog/category/paper-review", "/blog/category/unknown"):
        assert client.get(path).text.count("<!--css:src/components/BlogPage.tsx-->") == 1


def test_hero_preload_matches_the_image_the_client_requests() -> None:
    from routers import seo

    post = {"content": "![f](/api/blog/figures/a.png)"}
    assert seo._hero_preload([post, {}, {}]) == (
        '<link rel="preload" as="image" href="/api/blog/figures/a.png?w=640">'
    )
    # The client shows no hero below three posts, and resizes only blog figures.
    assert seo._hero_preload([post, {}]) == ""
    assert seo._hero_preload([{"thumbnail_url": "https://example.com/a.png"}, {}, {}]) == ""
    assert seo._hero_preload([{"content": "text"}, {}, {}]) == ""
    source = (Path(seo.__file__).parent.parent / "web-ui/src/components/BlogPage.tsx").read_text(encoding="utf-8")
    assert "src={figureSrc(post.thumbnail_url, 640)}" in source


def test_hubs_preload_their_newest_posts_figure(client: TestClient, monkeypatch) -> None:
    posts = [
        {
            "id": f"{category}-{day}",
            "slug": f"{category}-{day}",
            "title": "t",
            "excerpt": "e",
            "author": "a",
            "tags": ["RAG"],
            "category": category,
            "content": f"![f](/api/blog/figures/{category}-{day}.png)",
            "created_at": f"2026-01-{day}T00:00:00+00:00",
            "published": True,
        }
        # Newest neither first nor last, so the stored order cannot pass for sorted.
        for category, days in (("paper-review", (11, 20, 12)), ("engineering", (13, 19, 14)))
        for day in days
    ]
    monkeypatch.setattr("routers.seo._load_posts", lambda: posts)
    for path, figure in (
        ("/blog", "paper-review-20"),
        ("/blog/category/paper-review", "paper-review-20"),
        ("/blog/category/engineering", "engineering-19"),
    ):
        preloads = re.findall(r'<link rel="preload" as="image" href="([^"]+)">', client.get(path).text)
        assert preloads == [f"/api/blog/figures/{figure}.png?w=640"]
        # ?tag= narrows the client's list, so the hero may be another post.
        assert 'as="image"' not in client.get(f"{path}?tag=RAG").text
