"""Opening the paper viewer calls /api/s2/reader-url; it must not stall the server."""

import asyncio
import time

import httpx
from fastapi import FastAPI

from routers import exploration, exploration_service


def test_slow_semantic_scholar_lookup_does_not_block_other_requests(monkeypatch):
    def slow_lookup(_paper, _client):
        time.sleep(1)  # Semantic Scholar backing off after a 429

    monkeypatch.setattr(exploration_service, "_resolve_paper", slow_lookup)
    app = FastAPI()
    app.include_router(exploration.router)
    app.state.limiter = exploration.limiter

    @app.get("/ping")
    async def ping():
        return {}

    async def scenario():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            lookup = asyncio.create_task(client.get("/api/s2/reader-url", params={"title": "x"}))
            await asyncio.sleep(0.1)
            assert (await client.get("/ping")).status_code == 200
            assert not lookup.done(), "the ping waited for the Semantic Scholar lookup"
            response = await lookup
        assert response.json() == {"reader_url": None, "paper_id": None, "pdf_url": None}

    asyncio.run(scenario())


def test_reader_link_is_dropped_when_semantic_scholar_returns_another_paper(monkeypatch):
    monkeypatch.setattr(exploration_service, "_resolve_paper", lambda *_: {"paperId": "p1", "url": ""})
    monkeypatch.setattr(
        exploration.SemanticScholarClient,
        "request_with_retry",
        lambda *_args, **_kwargs: httpx.Response(200, json={
            "title": "BERT-ATTACK: Adversarial Attack Against BERT Using BERT",
            "externalIds": {"ArXiv": "2004.09984", "DOI": "10.1/Attack"},
            "openAccessPdf": {"url": "https://arxiv.org/pdf/2004.09984.pdf"},
        }),
    )
    lookup = exploration.get_s2_reader_url.__wrapped__

    assert lookup(None, title="BERT", doi="", arxiv_id="", _username=None)["pdf_url"] is None
    same = "BERT-Attack: Adversarial attack against BERT using BERT"
    assert lookup(None, title=same, doi="", arxiv_id="", _username=None)["paper_id"] == "p1"
    for known in ({"doi": "https://doi.org/10.1/attack", "arxiv_id": ""}, {"doi": "", "arxiv_id": "arXiv:2004.09984v3"}):
        assert lookup(None, title="A shortened title", _username=None, **known)["paper_id"] == "p1"
