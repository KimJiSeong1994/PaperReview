import json
import re
from pathlib import Path

from routers.seo import _organization_node


ROOT = Path(__file__).resolve().parents[1]
INTRO_SOURCE = ROOT / "web-ui" / "src" / "components" / "IntroducePage.tsx"
LANDING_SOURCE = ROOT / "web-ui" / "src" / "components" / "LandingSections.tsx"
FAQ_SOURCE = ROOT / "web-ui" / "src" / "seo" / "introduceFaq.ts"
STATIC_ROUTE_SOURCE = ROOT / "web-ui" / "scripts" / "create-static-routes.mjs"
POSTS_SOURCE = ROOT / "data" / "blog" / "posts.json"


def test_introduce_does_not_display_a_volatile_public_review_count() -> None:
    source = "\n".join(
        path.read_text(encoding="utf-8")
        for path in (INTRO_SOURCE, LANDING_SOURCE)
    )
    assert "PUBLISHED_REVIEWS" not in source
    assert re.search(r"공개(?:된)? 리뷰[^\n]{0,30}\d+편", source) is None
    assert re.search(r"\b\d+\s+(?:public\s+)?(?:paper\s+)?reviews?\b", source, re.I) is None


def test_introduce_avoids_unmeasured_review_duration_claims() -> None:
    source = "\n".join(path.read_text(encoding="utf-8") for path in (LANDING_SOURCE, FAQ_SOURCE, STATIC_ROUTE_SOURCE))
    for phrase in ("몇 분", "takes minutes", "within minutes"):
        assert phrase not in source
    assert "4~5분" not in source
    assert "4-5분" not in source
    assert "4–5 minutes" not in source
    assert "4-5 minutes" not in source


def test_introduce_maintains_english_and_korean_copy() -> None:
    source = "\n".join(
        path.read_text(encoding="utf-8")
        for path in (INTRO_SOURCE, LANDING_SOURCE, FAQ_SOURCE)
    )
    assert "Find the papers." in source
    assert "논문을 찾은 뒤," in source
    assert "What kind of AI paper search tool is Jiphyeonjeon?" in source
    assert "집현전은 어떤 AI 논문 검색 도구인가요?" in source


def test_introduce_blog_links_resolve_to_published_posts() -> None:
    source = LANDING_SOURCE.read_text(encoding="utf-8")
    paths = set(re.findall(r'(?:to:\s*\'|to=")(/blog/[^\'"]+)', source))
    post_paths = {path for path in paths if not path.startswith("/blog/category/")}

    posts = json.loads(POSTS_SOURCE.read_text(encoding="utf-8"))["posts"]
    published_slugs = {
        post["slug"]
        for post in posts
        if post.get("published") is True and post.get("slug")
    }

    assert post_paths
    assert {path.removeprefix("/blog/") for path in post_paths} <= published_slugs


def test_introduce_static_route_exposes_search_content_without_javascript() -> None:
    source = STATIC_ROUTE_SOURCE.read_text(encoding="utf-8")
    assert 'data-static-route="introduce"' in source
    assert 'data-static-route="introduce-ko"' in source
    assert "What happens in one conversation" in source
    assert "대화 한 번에 일어나는 일" in source
    assert "How are claims in an AI paper review verified?" in source
    assert "FAQPage" in source
    assert "AboutPage" in source
    assert "BreadcrumbList" in source
    assert 'https://jiphyeonjeon.kr/ko/introduce/' in source
    assert 'hreflang="en"' in source
    assert 'hreflang="ko"' in source


def test_introduce_static_route_explains_optional_claude_access() -> None:
    """Claude crawlers can distinguish the public web app from its extension."""
    source = STATIC_ROUTE_SOURCE.read_text(encoding="utf-8")

    assert "Use Jiphyeonjeon with Claude" in source
    assert "optional open-source extension installed separately" in source
    assert "https://github.com/KimJiSeong1994/jiphyeonjeon-agent" in source


def test_introduce_does_not_claim_signed_out_search_or_unconditional_verification() -> None:
    """Search needs sign-in, and claim verification happens only in a full review."""
    sources = [
        path.read_text(encoding="utf-8")
        for path in (INTRO_SOURCE, LANDING_SOURCE, FAQ_SOURCE, STATIC_ROUTE_SOURCE)
    ]
    for source in sources:
        assert "검색은 바로 시작할 수 있습니다" not in source
        assert "Search immediately" not in source
        assert "국내 논문 검색" not in source
    faq = FAQ_SOURCE.read_text(encoding="utf-8")
    assert "정밀 리뷰에서 검증합니다" in faq
    assert "In a full review." in faq


def test_introduce_drops_hard_coded_extension_counts() -> None:
    source = LANDING_SOURCE.read_text(encoding="utf-8")
    assert "RESEARCH_SKILL_COUNT" not in source
    assert "MCP_TOOL_COUNT" not in source
    assert re.search(r"\d+\s*개\s*(?:MCP|연구 스킬)", source) is None
    assert re.search(r"\b\d+\s+(?:MCP tools|research skills)\b", source) is None


def test_introduce_names_its_maker_identically_in_page_static_copy_and_schema() -> None:
    """The visible line, its static mirror and the Organization founder are one claim."""
    page = (ROOT / "web-ui" / "src" / "components" / "LandingSections.tsx").read_text(encoding="utf-8")
    static = STATIC_ROUTE_SOURCE.read_text(encoding="utf-8")
    for line in (
        "Built and run by Jiseong (AI Researcher @ BIGVALUE)",
        "만들고 운영하는 사람: Jiseong (AI Researcher @ BIGVALUE)",
    ):
        assert line in page
        assert f'<p id="maker">{line}' in static
    organization = _organization_node()
    founder = organization["founder"]
    assert (founder["name"], founder["jobTitle"], founder["worksFor"]["name"]) == (
        "Jiseong", "AI Researcher", "BIGVALUE"
    )
    assert founder["@id"] == "https://jiphyeonjeon.kr/introduce/#maker"
    # The static lines type the profile links by hand; the React line imports them.
    static_lines = re.findall(r'<p id="maker">.*?</p>', static, re.S)
    assert len(static_lines) == 2
    for line in static_lines:
        assert re.findall(r'<a href="([^"]+)"', line) == founder["sameAs"]
    # One entity per page: the person's profiles are not also the Organization's.
    assert not set(founder["sameAs"]) & set(organization["sameAs"])


def test_introduce_static_route_keeps_claude_anchor_and_avoids_sample_links() -> None:
    """llms.txt links /introduce/#claude; /samples full loads need the nginx route first."""
    source = STATIC_ROUTE_SOURCE.read_text(encoding="utf-8")
    assert source.count('<section id="claude">') == 2
    assert 'href="/samples' not in source


def test_intro_preview_matches_first_answer_and_cited_papers() -> None:
    """Keep the small browser excerpt in sync without bundling the conversation graph."""
    sample = json.loads((ROOT / "data/samples/conversations/graphrag-vs-rag.json").read_text(encoding="utf-8"))
    preview = json.loads((FAQ_SOURCE.parent / "introduceSample.json").read_text(encoding="utf-8"))
    answer = sample["turns"][1]
    results = next(block for block in answer["blocks"] if block["type"] == "search_results")
    citations = [int(n) for n in re.findall(r"\[(\d+)\]", answer["content"])]
    assert preview["asof"] == sample["asof"]
    assert preview["ko"]["question"] == sample["question"]
    assert preview["total"] == len(results["papers"])
    assert preview["cited"] == len(set(citations))
    first_pair = re.search(r"\[(\d+)\]\[(\d+)\]", answer["content"])
    assert first_pair and [paper["rank"] for paper in preview["papers"]] == list(map(int, first_pair.groups()))
    for paper in preview["papers"]:
        actual = results["papers"][paper["rank"] - 1]
        assert paper["author"] == actual["authors"][0]
        for field in ("title", "url", "venue", "year"):
            assert paper[field] == actual[field]


def test_static_intro_readers_can_reach_the_example_without_scripts() -> None:
    source = STATIC_ROUTE_SOURCE.read_text(encoding="utf-8")
    assert source.count('href="#sample"') >= 2
    assert 'id="sample"' in source
    assert 'introduceSample.json' in source
    assert "https://arxiv.org/pdf/2602.05143v2#page=4" in source
