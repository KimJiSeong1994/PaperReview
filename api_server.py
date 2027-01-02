"""
FastAPI backend server for Paper Review Agent.
Provides REST API for React frontend.

All endpoint logic lives in the routers/ package.
This file handles app creation, middleware, and router registration.
"""

import logging
import os
import re
import subprocess
import threading
import traceback
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from src.middleware import TimingSecurityHeadersMiddleware
from src.analytics.mcp_context import McpUsageMiddleware, drain_measurements

# ── Logging setup ─────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.DeepAgent.poster.result_contract import (
    CODE_RATE_LIMITED,
    new_generation_id,
)

# Importing routers triggers deps.py which sets up SSL, env, agents, etc.
from routers import (
    auth_router,
    analytics_router,
    search_router,
    papers_router,
    reviews_router,
    bookmarks_router,
    paper_reviews_router,
    chat_router,
    lightrag_router,
    admin_router,
    admin_analytics_router,
    exploration_router,
    share_router,
    curriculum_router,
    pdf_proxy_router,
    autofigure_router,
    blog_router,
    topology_router,
    me_router,
    recommendations_router,
    seo_router,
)
from routers.deps import api_key, limiter
from routers.indexnow import (
    INDEXNOW_ENABLED,
    published_urls as indexnow_published_urls,
    router as indexnow_router,
    submit_async as indexnow_submit_async,
)
from routers.graph_learning import router as graph_learning_router
from routers.search import (
    start_search_background_workers,
    stop_search_background_workers,
)
from app.SearchAgent.graph_research import followup_enabled, graph_enabled

# ── App setup ──────────────────────────────────────────────────────────

logger = logging.getLogger(__name__)


def _deployment_revision() -> str:
    """Capture code identity at import, not the mutable checkout on each probe."""
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=Path(__file__).resolve().parent,
            capture_output=True,
            text=True,
            timeout=2,
            check=True,
        )
        revision = result.stdout.strip()
        return revision if re.fullmatch(r"[0-9a-f]{40}", revision) else "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


_DEPLOYMENT_REVISION = _deployment_revision()


def _ensure_faiss_index():
    """Rebuild FAISS index from JSON if the index file is missing."""
    embeddings_dir = Path(os.getenv("DATA_DIR", "data")) / "embeddings"
    index_path = embeddings_dir / "paper_embeddings.index"
    json_path = embeddings_dir / "embeddings.json"

    if index_path.exists():
        logger.info("FAISS index already exists: %s", index_path)
        return

    if not json_path.exists():
        logger.warning(
            "No embeddings JSON found at %s — skipping FAISS rebuild", json_path
        )
        return

    try:
        from src.graph.embedding_generator import EmbeddingGenerator

        ok = EmbeddingGenerator.rebuild_faiss_from_json(
            json_path=str(json_path),
            output_dir=str(json_path.parent),
        )
        if ok:
            logger.info("FAISS index rebuilt successfully from %s", json_path)
        else:
            logger.warning("FAISS index rebuild returned False")
    except Exception as exc:
        logger.warning("Failed to rebuild FAISS index: %s", exc)


def _warm_cross_encoder() -> None:
    """Pre-load cross-encoder model to avoid HF download on first /api/search.

    Without this, the first search call takes ~49s (30s cross-encoder download
    inside relevance_filter's 30s budget → TimeoutError → fallback to unfiltered).
    After warmup, first search is ~15-20s (dominated by external API latency).

    LocalRelevanceScorer stores the model as a class-level singleton via
    ``get_model()``; calling it here populates ``LocalRelevanceScorer._model``
    so subsequent calls in the request handler find the model already loaded.
    """
    try:
        from app.QueryAgent.relevance_filter import LocalRelevanceScorer
        from transformers.utils.logging import (
            disable_progress_bar,
            enable_progress_bar,
            is_progress_bar_enabled,
        )

        # get_model() triggers lazy singleton init (downloads model on first call)
        progress_bars_were_enabled = is_progress_bar_enabled()
        try:
            disable_progress_bar()
            model = LocalRelevanceScorer.get_model()
        finally:
            if progress_bars_were_enabled:
                enable_progress_bar()
            else:
                disable_progress_bar()

        if model is not None:
            logger.info("Cross-encoder model warmed up successfully")
        else:
            logger.warning(
                "Cross-encoder warmup: get_model() returned None "
                "(sentence-transformers may not be installed)"
            )
    except Exception as exc:
        logger.warning(
            "Failed to warm cross-encoder: %s — first search may be slow (~30s)",
            exc,
        )


from contextlib import asynccontextmanager
import asyncio


def _warm_cross_encoder_background() -> None:
    """Warm optional search ranking without delaying public API readiness."""
    try:
        _warm_cross_encoder()
    except Exception as exc:
        logger.warning("Optional cross-encoder warmup failed: %s", exc)


def _initialize_account_authority() -> None:
    """Provision authority and policy identity before authenticated traffic."""
    from routers.deps.storage import _get_user_db
    from src.recommendation_state import RecommendationState

    authority = _get_user_db()
    authority.get_all()
    events_path = Path(
        os.getenv(
            "EVENTS_DB_PATH", str(Path(os.getenv("DATA_DIR", "data")) / "events.db")
        )
    )
    RecommendationState.initialize(events_path, authority=authority)


async def _purge_expired_documents():
    """Delete PDF texts unused for 30 days, at startup and daily: their owner may never come back."""
    from routers.deps.storage import _get_conversation_db

    while True:
        try:
            removed = await asyncio.to_thread(lambda: _get_conversation_db().purge_documents())
            if removed:
                logger.info("expired PDF texts removed: %d", removed)
        except Exception:
            logger.exception("expired PDF text purge failed")
        await asyncio.sleep(86_400)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Startup / shutdown lifecycle.

    On shutdown, the event bus is drained (US-007) with a bounded
    timeout so any batched-but-not-yet-persisted events are flushed to
    SQLite before the ASGI server exits. This guarantees zero event
    loss on SIGTERM for the gunicorn/uvicorn graceful shutdown path.
    """
    app.state.account_authority_ready = False
    await asyncio.to_thread(_initialize_account_authority)
    app.state.account_authority_ready = True
    from src.analytics.mcp_usage import initialize_mcp_usage

    await asyncio.to_thread(initialize_mcp_usage)
    _ensure_faiss_index()

    # Register the running event loop with the event bus so sync
    # endpoints running in the threadpool can emit events via
    # ``run_coroutine_threadsafe`` (see ``src/events/emit.py`` path (b)).
    # ``register_main_loop`` also starts the background batch flusher
    # that replaces per-event INSERTs with ``executemany`` batches.
    try:
        from src.events.event_bus import get_event_bus
        from routers.deps.storage import _get_user_db

        bus = get_event_bus()
        bus.bind_account_authority(_get_user_db())
        bus.register_main_loop(asyncio.get_running_loop())
    except RuntimeError:
        logger.warning(
            "event bus not initialized at lifespan startup; "
            "sync-path event emits will fall back to persist_only",
        )
    except Exception:
        logger.exception("failed to register main loop with event bus")

    document_purge = None
    research_worker = None
    try:
        # Notify IndexNow (Bing/Yandex/…) of public URLs on startup/deploy so
        # git-based blog edits get picked up without an API call.
        if INDEXNOW_ENABLED:
            indexnow_submit_async(indexnow_published_urls())

        start_search_background_workers()
        # Public articles must not wait for optional model loading or a Hub
        # download. get_model() already serializes concurrent lazy loads.
        # A stuck optional model download must not hold executor shutdown open.
        # This daemon owns no durable application state; required workers and
        # analytics still drain below before the process may exit.
        warmup_thread = threading.Thread(
            target=_warm_cross_encoder_background,
            name="cross-encoder-warmup",
            daemon=True,
        )
        warmup_thread.start()
        from routers.research_runs import run_worker

        document_purge = asyncio.create_task(_purge_expired_documents())
        app.state.research_wake = asyncio.Event()
        research_worker = asyncio.create_task(run_worker(app.state.research_wake))
        yield
    finally:
        if research_worker is not None:
            research_worker.cancel()
            await asyncio.gather(research_worker, return_exceptions=True)
        if document_purge is not None:
            document_purge.cancel()
        await drain_measurements()
        from app.assistant.semantic_runtime import runtime as semantic_runtime
        await asyncio.to_thread(semantic_runtime.close)
        try:
            if not stop_search_background_workers():
                logger.warning("search background workers did not stop before timeout")
        except Exception:
            logger.exception("search background worker shutdown failed")

        # Shutdown: drain batched events before process exit (US-007).
        try:
            from src.events.event_bus import get_event_bus

            await get_event_bus().wait_for_drain(timeout=5.0)
        except RuntimeError:
            # Bus was never initialized — nothing to drain.
            pass
        except Exception:
            logger.exception("event bus drain failed at shutdown")

        # Shutdown: close the module-level httpx.AsyncClient singleton so the
        # TCP connection pool and keepalive sockets are released before the
        # ASGI server exits (F-35).  Without this, SIGTERM on a rolling deploy
        # leaks file descriptors until the interpreter is reaped.
        try:
            from routers.pdf_proxy import close_http_client

            await close_http_client()
        except Exception:
            logger.exception("http client close failed at shutdown")


app = FastAPI(
    title="Paper Review Agent API",
    description="AI-based academic paper search, review, and analysis system",
    version="1.1.0",
    lifespan=lifespan,
)


def _is_poster_rate_limited_path(path: str) -> bool:
    return (
        path.startswith("/api/deep-review/visualize/")
        or path == "/api/deep-review/visualize-direct"
        or path == "/api/deep-review/poster-pdf"
        or path == "/api/autofigure/generate-poster-figures"
    )


async def poster_aware_rate_limit_handler(
    request: Request,
    exc: RateLimitExceeded,
):
    path = request.url.path
    if not _is_poster_rate_limited_path(path):
        response = _rate_limit_exceeded_handler(request, exc)
        response.headers.update(exc.headers or {})  # `no-store` from PrivateAgentRoute
        return response

    return JSONResponse(
        status_code=429,
        content={
            "detail": {
                "poster_status": "failed",
                "status": "failed",
                "success": False,
                "error_code": CODE_RATE_LIMITED,
                "retryable": True,
                "generation_id": new_generation_id(),
            }
        },
    )


# Rate limiting
app.state.limiter = limiter
app.state.deployment_revision = _DEPLOYMENT_REVISION
app.add_exception_handler(RateLimitExceeded, poster_aware_rate_limit_handler)

# CORS middleware - configurable via environment.
# Production default only allows the public domain; local dev servers must
# be explicitly opted in via CORS_ORIGINS (e.g. in .env:
#   CORS_ORIGINS=https://jiphyeonjeon.kr,http://localhost:5173
# ).
_DEFAULT_ORIGINS = "https://jiphyeonjeon.kr,https://www.jiphyeonjeon.kr"
ALLOWED_ORIGINS = os.getenv("CORS_ORIGINS", _DEFAULT_ORIGINS).split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-API-Key"],
    # 포스터 PDF 다운로드가 서버가 정한 파일명을 쓰려면 필요하다. safelist에
    # 없는 헤더라 노출하지 않으면 교차 출처에서 조용히 'poster.pdf'로 폴백한다.
    # X-Poster-Html-Sha256은 응답에 계속 실리지만 읽는 브라우저 코드가 없어
    # 노출 목록에는 넣지 않는다 (같은 값의 앞 12자가 파일명에 들어 있다).
    expose_headers=["Content-Disposition"],
)


# ── Global exception handler ──────────────────────────────────────────


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error(
        "Unhandled exception on %s %s:\n%s",
        request.method,
        request.url.path,
        traceback.format_exc(),
    )
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


# ── Request logging / security headers middleware ────────────────────
# Implemented in src/middleware.py as pure ASGI (NOT BaseHTTPMiddleware) so SSE
# streams are not buffered through anyio memory streams. Added AFTER CORS so
# CORSMiddleware remains the outermost wrapper (Starlette middleware is LIFO).
app.add_middleware(TimingSecurityHeadersMiddleware)
app.add_middleware(McpUsageMiddleware)


# ── Root & health endpoints ──────────────────────────────────────────


@app.get("/")
async def root():
    return {"message": "Paper Review Agent API", "version": "1.1.0"}


# ── MCP capability negotiation ────────────────────────────────────────
from pydantic import BaseModel


class VersionResponse(BaseModel):
    """Server version + capability map consumed by the Jiphyeonjeon MCP server.

    The MCP server calls GET /api/version at startup and registers only the
    tools whose capability appears in ``capabilities``. Older 집현전 servers
    that pre-date this endpoint return 404 and the MCP server falls back to
    its baseline tool set.
    """

    version: str
    capabilities: list[str]
    mcp_min_client: str = "0.1.0"


_API_VERSION = "1.1.0"
_API_CAPABILITIES: list[str] = [
    "search",
    "papers",
    "deep_review",
    "bookmarks",
    "curriculum",
    "explore",
    "autofigure",
    "blog",
    "recommendations",
    "research_projects",
    "project_evidence",
    "research_agent",
    "research_search",
    "research_validation",
    "research_logic",
    "research_discovery",
    "research_workflow",
    "research_manuscript",
]


@app.get("/api/version", response_model=VersionResponse)
async def get_api_version() -> VersionResponse:
    """Return server version + capability flags for MCP/agent clients."""
    extra = ["graph_agentic"] if graph_enabled() else []
    if followup_enabled():
        extra.extend(["graph_followup", "graph_learning"])
    else:
        # A search shutdown must not remove the account's withdrawal control.
        extra.append("graph_learning_settings")
    return VersionResponse(version=_API_VERSION, capabilities=_API_CAPABILITIES + extra)


@app.get("/health")
async def health_check():
    """Health check endpoint for monitoring."""
    checks = {
        "api": "ok",
        "account_authority": "ok"
        if getattr(app.state, "account_authority_ready", False)
        else "not_initialized",
        "openai_key": "configured" if api_key else "missing",
        "data_dir": "ok" if Path(os.getenv("DATA_DIR", "data")).exists() else "missing",
        "jwt_secret": "configured" if os.getenv("JWT_SECRET") else "random-fallback",
    }
    # "random-fallback" is acceptable in dev but should trigger warnings in prod monitoring
    _acceptable = ("ok", "configured", "random-fallback")
    status = "healthy" if all(v in _acceptable for v in checks.values()) else "degraded"
    return {
        "status": status,
        "checks": checks,
        "deployment_revision": _DEPLOYMENT_REVISION,
        "process_id": os.getpid(),
    }


# ── Register routers ──────────────────────────────────────────────────
app.include_router(auth_router)
app.include_router(analytics_router)
app.include_router(search_router)
app.include_router(graph_learning_router)
app.include_router(papers_router)
app.include_router(reviews_router)
app.include_router(bookmarks_router)
app.include_router(paper_reviews_router)
app.include_router(chat_router)
app.include_router(lightrag_router)
app.include_router(admin_router)
app.include_router(admin_analytics_router)
from routers.admin_assistant import router as admin_assistant_router

app.include_router(admin_assistant_router)
from routers.admin_growth import router as admin_growth_router

app.include_router(admin_growth_router)
from routers.mcp_telemetry import router as mcp_telemetry_router

app.include_router(mcp_telemetry_router)
app.include_router(exploration_router)
app.include_router(share_router)
app.include_router(curriculum_router)
app.include_router(pdf_proxy_router)
app.include_router(autofigure_router)
app.include_router(blog_router)
app.include_router(indexnow_router)
app.include_router(topology_router)
app.include_router(me_router)
app.include_router(recommendations_router)
app.include_router(seo_router)
from routers.conversations import router as conversations_router

app.include_router(conversations_router)
from routers.documents import router as documents_router

app.include_router(documents_router)
from routers.soul import memory_router, profile_router as research_profile_router, router as soul_router

app.include_router(soul_router)
app.include_router(memory_router)
app.include_router(research_profile_router)
from routers.samples import router as samples_router

app.include_router(samples_router)
from routers.trends import router as trends_router

app.include_router(trends_router)


# ── Entrypoint ─────────────────────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8000,
        timeout_keep_alive=120,
        timeout_graceful_shutdown=30,
    )
