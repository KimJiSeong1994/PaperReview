"""
PDF proxy and resolver endpoints:
  GET  /api/pdf/proxy     - Proxy PDF downloads from allowed academic domains
  GET  /api/pdf/resolve   - Resolve a paper title/DOI to a PDF URL
  POST /api/pdf/resolve-batch - Batch resolve multiple papers
"""

import asyncio
import html
import ipaddress
import logging
import os
import re
import socket
import time
from contextlib import aclosing
from typing import AsyncIterator, Collection, Dict, List, Optional, Tuple
from urllib.parse import quote, urljoin, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel

from src.utils.paper_utils import normalize_doi, normalize_title

from .deps import limiter

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["pdf"])

# ── Constants ─────────────────────────────────────────────────────────

ALLOWED_DOMAINS: set[str] = {
    # Preprints
    "arxiv.org",
    "export.arxiv.org",
    "biorxiv.org",
    "medrxiv.org",
    # Publishers
    "ieeexplore.ieee.org",
    "dl.acm.org",
    "link.springer.com",
    "openaccess.thecvf.com",
    "proceedings.mlr.press",
    "proceedings.neurips.cc",
    "papers.nips.cc",
    "aclanthology.org",
    "www.nature.com",
    "www.science.org",
    "pnas.org",
    "journals.aps.org",
    "iopscience.iop.org",
    "www.mdpi.com",
    "www.frontiersin.org",
    "onlinelibrary.wiley.com",
    "www.sciencedirect.com",
    "academic.oup.com",
    "royalsocietypublishing.org",
    "journals.plos.org",
    "www.cell.com",
    "www.jmlr.org",
    "openreview.net",
    "eprint.iacr.org",
    "www.cambridge.org",
    "journals.sagepub.com",
    "www.tandfonline.com",
    "www.annualreviews.org",
    # Aggregators
    "ncbi.nlm.nih.gov",
    "europepmc.org",
    "core.ac.uk",
    "semanticscholar.org",
    "unpaywall.org",
    "pdfs.semanticscholar.org",
    "huggingface.co",
    "cdn-lfs.huggingface.co",
    # Hosts of PDFs the searchers actually return, and where those redirect.
    "aclweb.org",
    "atlantis-press.com",
    "biomedcentral.com",
    "copernicus.org",
    "drops.dagstuhl.de",
    "engrxiv.org",
    "hal.science",
    "ijcai.org",
    "lrec-conf.org",
    "mdpi-res.com",
    "nature.com",
    "ojs.aaai.org",
    "preprints.org",
    "researchsquare.com",
    "springer.com",
    # Korean societies and institutes
    "jcoseik.or.kr",
    "jdfr.or.kr",
    "jkma.org",
    "jksdh.or.kr",
    "jksmea.org",
    "journal.cg-korea.org",
    "kcti.re.kr",
    "ksesjournal.co.kr",
    "static-edge.apub.kr",
}

# Personal hosting entries are scoped to the named host. Unlike the academic
# domains above, their subdomains must not inherit proxy access.
EXACT_ALLOWED_DOMAINS: set[str] = {
    "yifanzhang-pro.github.io",
}

_ARXIV_ID_RE = re.compile(r"(\d{4}\.\d{4,5})(v\d+)?")
_HTTPX_TIMEOUT = 30.0
# Unpaywall answers 422 to placeholder addresses, so without one it is skipped.
_UNPAYWALL_EMAIL = os.getenv("UNPAYWALL_EMAIL", "")
# Names this service. Several publishers refuse or divert the httpx default and
# "Mozilla/5.0 (compatible; …)" but serve open PDFs to a client that says who it is.
_USER_AGENT = "jiphyeonjeon/1.0 (+https://jiphyeonjeon.kr)"

_MAX_REDIRECTS = 5

# ── SSRF protection ──────────────────────────────────────────────────

def _is_private_ip(hostname: str) -> bool:
    """Return True if *hostname* resolves to any address off the public internet."""
    try:
        addr_infos = socket.getaddrinfo(hostname, None)
        for family, _type, _proto, _canonname, sockaddr in addr_infos:
            ip = ipaddress.ip_address(sockaddr[0])
            if not ip.is_global or ip.is_multicast:
                return True
    except (socket.gaierror, ValueError, OSError):
        # If we cannot resolve the hostname, treat it as blocked.
        return True
    return False


# ── Pydantic models ──────────────────────────────────────────────────

class PdfResolveResponse(BaseModel):
    pdf_url: Optional[str] = None
    source: Optional[str] = None


class PaperResolveRequest(BaseModel):
    title: str
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None


class BatchResolveRequest(BaseModel):
    papers: List[PaperResolveRequest]


class BatchResolveResponse(BaseModel):
    results: List[PdfResolveResponse]


# ── TTL Cache for resolve results ────────────────────────────────────

_RESOLVE_CACHE_MAXSIZE = 2000
_RESOLVE_CACHE_TTL = 6 * 3600  # 6 hours in seconds
_resolve_cache: Dict[str, Tuple[PdfResolveResponse, float]] = {}
_resolve_cache_lock = asyncio.Lock()


def _cache_key(title: str, doi: Optional[str]) -> str:
    """Build a normalised cache key from title and optional DOI."""
    key = title.strip().lower()
    if doi:
        key += "|" + doi.strip().lower()
    return key


async def _cache_get(title: str, doi: Optional[str]) -> Optional[PdfResolveResponse]:
    """Return a cached result if it exists and is still valid."""
    key = _cache_key(title, doi)
    async with _resolve_cache_lock:
        entry = _resolve_cache.get(key)
        if entry is None:
            return None
        result, ts = entry
        if time.monotonic() - ts > _RESOLVE_CACHE_TTL:
            del _resolve_cache[key]
            return None
        return result


async def _cache_put(title: str, doi: Optional[str], result: PdfResolveResponse) -> None:
    """Store a successful result in the cache, evicting oldest if full."""
    key = _cache_key(title, doi)
    async with _resolve_cache_lock:
        # Evict expired entries if we are at capacity
        if len(_resolve_cache) >= _RESOLVE_CACHE_MAXSIZE and key not in _resolve_cache:
            now = time.monotonic()
            expired_keys = [
                k for k, (_, ts) in _resolve_cache.items()
                if now - ts > _RESOLVE_CACHE_TTL
            ]
            for k in expired_keys:
                del _resolve_cache[k]
            # If still full, evict the oldest entry
            if len(_resolve_cache) >= _RESOLVE_CACHE_MAXSIZE:
                oldest_key = min(_resolve_cache, key=lambda k: _resolve_cache[k][1])
                del _resolve_cache[oldest_key]
        _resolve_cache[key] = (result, time.monotonic())


# ── Singleton httpx.AsyncClient (H-2) ────────────────────────────────

_http_client: Optional[httpx.AsyncClient] = None
_http_client_lock = asyncio.Lock()


async def _get_http_client() -> httpx.AsyncClient:
    """Return the module-level singleton AsyncClient, creating it on first call."""
    global _http_client
    if _http_client is None or _http_client.is_closed:
        async with _http_client_lock:
            # Double-check after acquiring the lock
            if _http_client is None or _http_client.is_closed:
                _http_client = httpx.AsyncClient(
                    follow_redirects=False,
                    timeout=_HTTPX_TIMEOUT,
                    headers={"User-Agent": _USER_AGENT},
                    limits=httpx.Limits(
                        max_connections=20,
                        max_keepalive_connections=10,
                    ),
                )
    return _http_client


async def close_http_client() -> None:
    """Close the singleton client. Call during application shutdown."""
    global _http_client
    if _http_client is not None and not _http_client.is_closed:
        await _http_client.aclose()
        _http_client = None


# ── Helpers ───────────────────────────────────────────────────────────

_runtime_allowed_domains: set[str] = set()


def allow_domain_at_runtime(url: str) -> None:
    """Register a domain discovered via trusted resolve APIs (Unpaywall, S2)."""
    try:
        hostname = urlparse(url).hostname
        if hostname and not _is_private_ip(hostname):
            _runtime_allowed_domains.add(hostname)
    except Exception:
        pass


def _is_allowed_url(url: str) -> bool:
    """Return True if *url* has a safe scheme, non-private IP, and an allowed domain.

    Domains are allowed if they are in the static ALLOWED_DOMAINS set or were
    dynamically registered via ``allow_domain_at_runtime`` (i.e. URLs that our
    own resolve pipeline discovered from trusted academic APIs).
    """
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            return False
        hostname = parsed.hostname or ""
        inherited_domains = (
            ALLOWED_DOMAINS | _runtime_allowed_domains
        ) - EXACT_ALLOWED_DOMAINS
        if hostname not in EXACT_ALLOWED_DOMAINS and not any(
            hostname == domain or hostname.endswith(f".{domain}")
            for domain in inherited_domains
        ):
            return False
        if _is_private_ip(hostname):
            return False
        return True
    except Exception:
        return False


def _extract_arxiv_id(text: str) -> Optional[str]:
    """Extract an arXiv ID (e.g. 2301.12345) from a string, or return None."""
    match = _ARXIV_ID_RE.search(text)
    if match:
        return match.group(0)
    return None


async def _open_following_redirects(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    headers: dict[str, str],
) -> httpx.Response:
    """Open *url* as a stream, re-validating SSRF at each redirect hop.

    The caller closes the response. The address check does DNS, so it runs off
    the event loop.
    """
    for _ in range(_MAX_REDIRECTS + 1):
        resp = await client.send(client.build_request(method, url, headers=headers), stream=True)
        if not resp.has_redirect_location:
            return resp
        location = urljoin(str(resp.url), resp.headers["location"])
        await resp.aclose()
        if not await asyncio.to_thread(_is_allowed_url, location):
            logger.warning("Blocked redirect to disallowed URL: %s", location)
            raise HTTPException(
                status_code=403,
                detail="Redirect target is not in the allowed domain list",
            )
        url = location
    raise HTTPException(status_code=502, detail="Too many redirects")


def _same_title(left: str, right: str) -> bool:
    """Search engines return their nearest hit; only the same title is the same paper."""
    return bool(normalize_title(left)) and normalize_title(left) == normalize_title(right)


async def _pdf_candidates(
    client: httpx.AsyncClient,
    title: str,
    doi: Optional[str],
    arxiv_id: Optional[str],
) -> AsyncIterator[Tuple[str, str]]:
    """Yield (pdf_url, source) from the most to the least certain lookup."""
    # ── 0/1. Explicit arXiv ID, or one written in the title ──────────
    known_id = re.sub(r"^arxiv:\s*|v\d+$", "", arxiv_id.strip(), flags=re.I) if arxiv_id else None
    known_id = known_id or _extract_arxiv_id(title)
    if known_id:
        yield f"https://arxiv.org/pdf/{known_id}.pdf", "arxiv"

    doi = normalize_doi(doi or "")

    # ── 2. Unpaywall (requires DOI) ──────────────────────────────────
    if doi and _UNPAYWALL_EMAIL:
        try:
            resp = await client.get(
                f"https://api.unpaywall.org/v2/{quote(doi)}", params={"email": _UNPAYWALL_EMAIL}
            )
            if resp.status_code == 200:
                body = resp.json()
                # Not "url": that is often a landing page, and the viewer tries only three links.
                for location in [body.get("best_oa_location"), *(body.get("oa_locations") or [])]:
                    if location and location.get("url_for_pdf"):
                        yield location["url_for_pdf"], "unpaywall"
        except (httpx.RequestError, ValueError) as exc:
            logger.debug("Unpaywall request failed for DOI '%s': %s", doi, exc)

    # ── 3. Semantic Scholar (by DOI, then by title) ──────────────────
    base = "https://api.semanticscholar.org/graph/v1/paper"
    fields = "title,openAccessPdf,externalIds"
    s2_key = os.getenv("S2_API_KEY")
    lookups = [(f"{base}/DOI:{quote(doi)}", {"fields": fields})] if doi else []
    lookups.append((f"{base}/search", {"query": title, "fields": fields, "limit": "3"}))
    for url, params in lookups:
        try:
            resp = await client.get(url, params=params, headers={"x-api-key": s2_key} if s2_key else None)
            if resp.status_code != 200:
                continue
            body = resp.json()
        except (httpx.RequestError, ValueError) as exc:
            logger.debug("Semantic Scholar request failed for '%s': %s", title[:50], exc)
            continue
        hits = [
            hit for hit in body.get("data") or [] if _same_title(hit.get("title") or "", title)
        ] if url.endswith("/search") else [body]
        for hit in hits:
            if s2_pdf := (hit.get("openAccessPdf") or {}).get("url"):
                yield s2_pdf, "semantic_scholar"
            if s2_arxiv_id := (hit.get("externalIds") or {}).get("ArXiv"):
                yield f"https://arxiv.org/pdf/{s2_arxiv_id}.pdf", "arxiv"

    # ── 4. arXiv API title search (fallback) ─────────────────────────
    try:
        phrase = title.replace('"', " ")
        resp = await client.get(
            "https://export.arxiv.org/api/query",
            params={"search_query": f'ti:"{phrase}"', "max_results": "5"},
        )
        if resp.status_code == 200:
            for found_id, found_title in re.findall(
                r"<entry>.*?<id>https?://arxiv\.org/abs/([^<]+)</id>.*?<title>(.*?)</title>",
                resp.text, re.S,
            ):
                if _same_title(html.unescape(found_title), title):
                    yield f"https://arxiv.org/pdf/{found_id.strip()}.pdf", "arxiv"
    except httpx.RequestError as exc:
        logger.debug("arXiv API request failed for '%s': %s", title[:50], exc)


async def _resolve_single(
    client: httpx.AsyncClient,
    title: str,
    doi: Optional[str] = None,
    arxiv_id: Optional[str] = None,
    exclude: Collection[str] = (),
) -> PdfResolveResponse:
    """Core resolution logic shared by single and batch endpoints.

    *exclude* holds URLs the viewer has already failed to open.
    """
    async with aclosing(_pdf_candidates(client, title, doi, arxiv_id)) as candidates:
        async for pdf_url, source in candidates:
            if pdf_url in exclude:
                continue
            if source != "arxiv":
                await asyncio.to_thread(allow_domain_at_runtime, pdf_url)
            return PdfResolveResponse(pdf_url=pdf_url, source=source)
    return PdfResolveResponse(pdf_url=None, source=None)


# ── Endpoints ─────────────────────────────────────────────────────────

def _pdf_proxy_response_headers(upstream_headers: httpx.Headers) -> dict[str, str]:
    """Copy PDF/range headers that pdf.js depends on, excluding hop-by-hop headers."""
    response_headers: dict[str, str] = {
        "Content-Disposition": "inline",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
    }
    for source_name, target_name in (
        ("content-length", "Content-Length"),
        ("content-range", "Content-Range"),
        ("accept-ranges", "Accept-Ranges"),
        ("etag", "ETag"),
        ("last-modified", "Last-Modified"),
    ):
        value = upstream_headers.get(source_name)
        if source_name == "content-length" and upstream_headers.get("content-encoding"):
            continue  # counts the compressed body; ours is sent decoded
        if value:
            response_headers[target_name] = value
    response_headers.setdefault("Accept-Ranges", "bytes")
    return response_headers


async def _proxy_pdf_response(request: Request, url: str, *, include_body: bool) -> Response | StreamingResponse:
    """Proxy a PDF response, preserving Range requests for pdf.js."""
    if not await asyncio.to_thread(_is_allowed_url, url):
        raise HTTPException(
            status_code=400,
            detail="URL domain is not in the allowed list",
        )

    logger.info("Proxying PDF request: %s", url)

    client = await _get_http_client()
    # Content-Length is passed on, so the body must arrive in the same encoding.
    upstream_headers = {"Accept": "application/pdf,*/*;q=0.8", "Accept-Encoding": "identity"}
    range_header = request.headers.get("range")
    if range_header:
        upstream_headers["Range"] = range_header

    resp: Optional[httpx.Response] = None
    try:
        resp = await _open_following_redirects(
            client, "GET" if include_body else "HEAD", url, upstream_headers
        )
        if resp.status_code == 404:
            raise HTTPException(status_code=404, detail="PDF not found at the given URL")
        if resp.status_code >= 400 and resp.status_code != 416:
            logger.warning("Upstream returned %d for %s", resp.status_code, url)
            raise HTTPException(
                status_code=502,
                detail=f"Upstream server returned HTTP {resp.status_code}",
            )
        chunks = resp.aiter_bytes(chunk_size=64 * 1024)
        head = b""
        if include_body and resp.status_code == 200:
            # Publishers answer 200 with a login or cookie page. The header may
            # follow some leading bytes; PDF readers accept it in the first 1 KB.
            async for chunk in chunks:
                head += chunk
                if len(head) >= 1024:
                    break
            if b"%PDF-" not in head[:1024]:
                logger.warning("Upstream sent something other than a PDF: %s", url)
                raise HTTPException(status_code=502, detail="Upstream did not return a PDF")
    except httpx.TimeoutException:
        if resp is not None:
            await resp.aclose()
        logger.warning("Timeout while opening PDF: %s", url)
        raise HTTPException(status_code=504, detail="Upstream PDF server timed out")
    except httpx.RequestError as exc:
        if resp is not None:
            await resp.aclose()
        logger.error("Request error while opening PDF: %s - %s", url, exc)
        raise HTTPException(status_code=502, detail="Failed to reach the PDF server")
    except BaseException:
        if resp is not None:
            await resp.aclose()
        raise

    # Always application/pdf: an upstream text/html would run as a page of this origin.
    headers = _pdf_proxy_response_headers(resp.headers)
    if not include_body:
        await resp.aclose()
        return Response(status_code=resp.status_code, media_type="application/pdf", headers=headers)

    async def _stream_pdf():
        try:
            if head:
                yield head
            async for chunk in chunks:
                yield chunk
        except httpx.TimeoutException:
            logger.warning("Timeout while streaming PDF: %s", url)
        except httpx.RequestError as exc:
            logger.error("Streaming error for %s: %s", url, exc)
        finally:
            await resp.aclose()

    return StreamingResponse(
        _stream_pdf(),
        status_code=resp.status_code,
        media_type="application/pdf",
        headers=headers,
    )


@router.get("/pdf/proxy")
@limiter.limit("30/minute")
async def proxy_pdf(
    request: Request,
    url: str = Query(..., description="PDF URL to proxy"),
) -> StreamingResponse:
    """Proxy a PDF download from an allowed academic domain."""
    return await _proxy_pdf_response(request, url, include_body=True)


@router.head("/pdf/proxy")
@limiter.limit("30/minute")
async def head_proxy_pdf(
    request: Request,
    url: str = Query(..., description="PDF URL to proxy"),
) -> Response:
    """Return proxied PDF headers for clients that probe before streaming."""
    return await _proxy_pdf_response(request, url, include_body=False)


@router.get("/pdf/resolve", response_model=PdfResolveResponse)
@limiter.limit("20/minute")
async def resolve_pdf(
    request: Request,
    title: str = Query(..., description="Paper title to search for"),
    doi: Optional[str] = Query(None, description="DOI of the paper"),
    arxiv_id: Optional[str] = Query(None, description="arXiv ID of the paper"),
    exclude: List[str] = Query([], max_length=5, description="PDF URLs that failed to open"),
) -> PdfResolveResponse:
    """Try to find an open-access PDF URL for a paper."""
    # H-3: Check cache first
    cached = await _cache_get(title, doi)
    if cached is not None and cached.pdf_url not in exclude:
        logger.debug("Cache hit for resolve('%s')", title[:50])
        return cached

    client = await _get_http_client()
    result = await _resolve_single(client, title, doi, arxiv_id=arxiv_id, exclude=exclude)

    if result.pdf_url:
        logger.info("Resolved PDF for '%s': %s (%s)", title[:50], result.pdf_url, result.source)
        # Only cache successful results, and not one reader's second choice
        if not exclude:
            await _cache_put(title, doi, result)
    else:
        logger.info("Could not resolve PDF for '%s'", title[:50])
    return result


@router.post("/pdf/resolve-batch", response_model=BatchResolveResponse)
@limiter.limit("10/minute")
async def resolve_pdf_batch(
    request: Request,
    body: BatchResolveRequest,
) -> BatchResolveResponse:
    """Batch resolve PDF URLs for multiple papers.

    Runs up to 5 concurrent lookups. Each paper goes through the same
    resolution chain as the single endpoint (arXiv ID -> Unpaywall -> S2 -> arXiv search).
    """
    papers = body.papers[:20]  # Cap at 20 papers per batch
    semaphore = asyncio.Semaphore(5)
    client = await _get_http_client()

    # H-3: Check cache first, only resolve cache misses
    cached_results: Dict[int, PdfResolveResponse] = {}
    papers_to_resolve: List[Tuple[int, PaperResolveRequest]] = []

    for i, paper in enumerate(papers):
        cached = await _cache_get(paper.title, paper.doi)
        if cached is not None:
            cached_results[i] = cached
        else:
            papers_to_resolve.append((i, paper))

    if cached_results:
        logger.debug(
            "Batch resolve: %d/%d cache hits", len(cached_results), len(papers)
        )

    async def resolve_with_limit(paper: PaperResolveRequest) -> PdfResolveResponse:
        async with semaphore:
            return await _resolve_single(client, paper.title, paper.doi, arxiv_id=paper.arxiv_id)

    # Resolve only cache misses
    if papers_to_resolve:
        fetch_results = await asyncio.gather(
            *(resolve_with_limit(p) for _, p in papers_to_resolve),
            return_exceptions=True,
        )
    else:
        fetch_results = []

    # Merge cached and freshly resolved results
    resolved: List[PdfResolveResponse] = [PdfResolveResponse()] * len(papers)
    for i, result in cached_results.items():
        resolved[i] = result

    for (idx, paper), r in zip(papers_to_resolve, fetch_results):
        if isinstance(r, Exception):
            logger.warning("Batch resolve error for '%s': %s", paper.title[:50], r)
            resolved[idx] = PdfResolveResponse(pdf_url=None, source=None)
        else:
            resolved[idx] = r
            # Only cache successful results
            if r.pdf_url:
                await _cache_put(paper.title, paper.doi, r)

    found = sum(1 for r in resolved if r.pdf_url)
    logger.info("Batch resolve: %d/%d papers found PDF URLs", found, len(papers))
    return BatchResolveResponse(results=resolved)
