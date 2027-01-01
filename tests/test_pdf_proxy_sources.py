"""The proxy serves PDFs only, and the resolver names the right paper."""

import asyncio
import gzip
import inspect

import httpx
import pytest
from fastapi import FastAPI

from routers import papers, pdf_proxy

PDF = b"%PDF-1.5\n" + b"x" * 3000
ARXIV_FEED = """<feed><title>arXiv Query</title><id>https://arxiv.org/api/q</id>
<entry><id>http://arxiv.org/abs/2004.09984v3</id><title>BERT-ATTACK: Adversarial Attack
 Against BERT Using BERT</title></entry>
<entry><id>http://arxiv.org/abs/1810.04805v2</id><title>BERT &amp; Friends</title></entry></feed>"""


@pytest.fixture
def upstream(monkeypatch):
    """Answer the proxy's outgoing requests from a {url: response} map; yields a caller."""
    replies, seen = {}, []

    def handler(request):
        seen.append(request)
        reply = replies.get(str(request.url).split("?")[0], httpx.Response(404))
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr(pdf_proxy, "_is_private_ip", lambda host: host.startswith("10."))
    monkeypatch.setattr(pdf_proxy, "_resolve_cache", {})
    monkeypatch.setattr(pdf_proxy, "_runtime_allowed_domains", set())
    monkeypatch.setattr(pdf_proxy.limiter, "enabled", False)
    app = FastAPI()
    app.include_router(pdf_proxy.router)
    app.state.limiter = pdf_proxy.limiter

    def call(path, method="GET", headers=None, **params):
        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as outgoing:
                async def get_client():
                    return outgoing
                monkeypatch.setattr(pdf_proxy, "_get_http_client", get_client)
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app), base_url="http://test"
                ) as client:
                    return await client.request(method, f"/api/pdf/{path}", params=params, headers=headers)
        return asyncio.run(run())

    call.replies, call.seen = replies, seen
    return call


def test_pdf_streams_whole_after_an_allowed_redirect(upstream):
    upstream.replies["https://www.mdpi.com/1/pdf"] = httpx.Response(302, headers={"location": "https://mdpi-res.com/1.pdf"})
    upstream.replies["https://mdpi-res.com/1.pdf"] = httpx.Response(200, content=PDF, headers={"content-type": "application/octet-stream"})
    response = upstream("proxy", url="https://www.mdpi.com/1/pdf")
    assert (response.status_code, response.content) == (200, PDF)
    assert response.headers["content-type"] == "application/pdf"
    assert [r.method for r in upstream.seen] == ["GET", "GET"]


def test_web_page_is_refused_instead_of_served_from_our_origin(upstream):
    page = httpx.Response(200, html="<script>alert(document.domain)</script>")
    upstream.replies["https://huggingface.co/x"] = page
    assert upstream("proxy", url="https://huggingface.co/x").status_code == 502


@pytest.mark.parametrize("status", [206, 416])
def test_unsniffed_range_replies_can_never_render_as_html(upstream, status):
    upstream.replies["https://arxiv.org/p"] = httpx.Response(
        status, content=b"<script>", headers={"content-type": "text/html", "content-range": "bytes 9-16/99"}
    )
    response = upstream("proxy", url="https://arxiv.org/p", headers={"Range": "bytes=9-16"})
    assert response.status_code == status
    assert upstream.seen[0].headers["range"] == "bytes=9-16"
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("target", ["http://10.0.0.1/a.pdf", "https://evil.example/a.pdf"])
def test_redirect_out_of_the_allowlist_is_blocked(upstream, target):
    upstream.replies["https://arxiv.org/p"] = httpx.Response(302, headers={"location": target})
    assert upstream("proxy", url="https://arxiv.org/p").status_code == 403
    assert len(upstream.seen) == 1


def test_upstream_timeout_and_refusal_are_reported(upstream):
    upstream.replies["https://arxiv.org/slow"] = httpx.ReadTimeout("slow")
    upstream.replies["https://arxiv.org/no"] = httpx.Response(403)
    assert upstream("proxy", url="https://arxiv.org/slow").status_code == 504
    assert upstream("proxy", url="https://arxiv.org/no").status_code == 502


@pytest.mark.parametrize("address, private", [
    ("127.0.0.1", True), ("10.1.1.1", True), ("169.254.169.254", True), ("100.64.0.1", True),
    ("::1", True), ("::ffff:10.0.0.1", True), ("224.0.0.1", True), ("151.101.3.42", False),
])
def test_only_public_addresses_are_reachable(monkeypatch, address, private):
    monkeypatch.setattr(pdf_proxy.socket, "getaddrinfo", lambda *_: [(0, 0, 0, "", (address, 0))])
    assert pdf_proxy._is_private_ip("host") is private


def test_title_lookup_returns_the_same_paper_or_nothing(upstream):
    upstream.replies["https://export.arxiv.org/api/query"] = httpx.Response(200, text=ARXIV_FEED)
    assert upstream("resolve", title="BERT").json()["pdf_url"] is None
    assert upstream("resolve", title="Bert & friends").json()["pdf_url"] == "https://arxiv.org/pdf/1810.04805v2.pdf"


def test_excluded_links_fall_through_to_the_next_source(upstream, monkeypatch):
    monkeypatch.setattr(pdf_proxy, "_UNPAYWALL_EMAIL", "ops@service.test")
    closed, open_copy = "https://publisher.example/a.pdf", "https://repo.example/a.pdf"
    upstream.replies["https://api.unpaywall.org/v2/10.1/x"] = httpx.Response(200, json={
        "best_oa_location": {"url_for_pdf": closed}, "oa_locations": [{"url_for_pdf": closed}, {"url_for_pdf": open_copy}],
    })
    upstream.replies["https://api.semanticscholar.org/graph/v1/paper/DOI:10.1/x"] = httpx.Response(
        200, json={"title": "T", "externalIds": {"ArXiv": "1234.56789"}}
    )
    ask = lambda *exclude: upstream("resolve", title="T", doi="https://doi.org/10.1/X", exclude=list(exclude)).json()["pdf_url"]
    assert ask() == closed
    assert ask(closed) == open_copy  # the cached answer is the one that failed
    assert ask(closed, open_copy) == "https://arxiv.org/pdf/1234.56789.pdf"
    monkeypatch.setattr(pdf_proxy, "_resolve_cache", {})
    assert ask(closed) == open_copy
    assert ask() == closed  # one reader's failure does not change everyone's source


def test_doi_unknown_to_semantic_scholar_still_gets_a_title_search(upstream):
    upstream.replies["https://api.semanticscholar.org/graph/v1/paper/search"] = httpx.Response(200, json={
        "data": [{"title": "Other"}, {"title": "My Paper", "externalIds": {"ArXiv": "1234.56789"}}],
    })
    assert upstream("resolve", title="My paper", doi="10.1/x").json()["pdf_url"].endswith("/1234.56789.pdf")


def test_compressed_upstream_body_is_sent_without_the_compressed_length(upstream):
    upstream.replies["https://arxiv.org/p"] = httpx.Response(
        200, content=gzip.compress(PDF), headers={"content-encoding": "gzip"}
    )
    response = upstream("proxy", url="https://arxiv.org/p")
    assert response.content == PDF and "content-length" not in response.headers


@pytest.mark.parametrize("given, expected", [
    ("arXiv:1706.03762v7", "1706.03762"), ("solv-int/9901001", "solv-int/9901001"),
])
def test_arxiv_ids_keep_their_archive_name(upstream, given, expected):
    assert upstream("resolve", title="T", arxiv_id=given).json()["pdf_url"] == f"https://arxiv.org/pdf/{expected}.pdf"


def test_slow_library_handlers_run_off_the_event_loop():
    slow = {"/api/save", "/api/collect-references", "/api/paper-references", "/api/paper-code-repos",
            "/api/batch-references", "/api/extract-texts", "/api/enrich-papers"}
    found = {r.path: inspect.iscoroutinefunction(r.endpoint) for r in papers.router.routes if r.path in slow}
    assert found == dict.fromkeys(slow, False)
