"""
Blog endpoints:
  GET    /api/blog/posts          — List published posts (public, paginated, ?q= search)
  GET    /api/blog/posts/{slug}   — Get single post by slug (public)
  POST   /api/blog/posts          — Create post (admin only)
  PUT    /api/blog/posts/{id}     — Update post (admin only)
  DELETE /api/blog/posts/{id}     — Delete post (admin only)
  GET    /api/blog/tags           — List tags with post counts (public, paginated, ?sort=name|count)
"""

import json
import logging
import math
import os
import re
import unicodedata
import uuid
from collections import Counter
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal, Optional

# Post categories. "engineering" is the default so legacy posts and
# admin-authored product/dev writeups fall here; paper reviews are opt-in.
BlogCategory = Literal["paper-review", "engineering"]
DEFAULT_CATEGORY: str = "engineering"
VALID_CATEGORIES: frozenset[str] = frozenset({"paper-review", "engineering"})

from fastapi import APIRouter, Depends, HTTPException, Query
from filelock import FileLock
from pydantic import (
    BaseModel,
    Field,
    SerializerFunctionWrapHandler,
    ValidationError,
    field_validator,
    model_serializer,
    model_validator,
)

from .deps import get_admin_user, get_optional_user
from .indexnow import post_url as _indexnow_post_url, submit_async as _indexnow_submit_async

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/blog", tags=["blog"])

# Hangul, Kana, and CJK ideographs — scripts written without spaces.
_CJK_RE = re.compile(r"[가-힣぀-ヿ一-鿿]")

# Content root: posts.json + figures/. Defaults to the in-repo copy; production
# points BLOG_CONTENT_DIR at the jiphyeonjeon-content checkout kept current by
# scripts/sync_blog_content.py (see docs/content-repo-sync.md).
BLOG_DIR = Path(os.environ.get("BLOG_CONTENT_DIR") or "data/blog")

# Posts without a real cover carry this placeholder; the list page prefers a
# neutral ground over 37 identical images, so it is treated as "no thumbnail".
PLACEHOLDER_THUMBNAIL = "/og-default.jpg"
# First inline figure in the markdown body, used as the fallback cover.
_FIGURE_URL_RE = re.compile(r"/api/blog/figures/[^)\s\"']+")
# The same URL as an <img src> may spell it, site host included.
_FIGURE_SRC_RE = re.compile(r"(?:https://jiphyeonjeon\.kr)?" + _FIGURE_URL_RE.pattern)
# Widths the figure endpoint will resize to. 456 is the 2x asset for a 228px box.
_FIGURE_WIDTHS = frozenset({228, 456, 640})

POSTS_FILE = BLOG_DIR / "posts.json"
DELETED_FILE = BLOG_DIR / "deleted.json"
_posts_lock = FileLock(str(POSTS_FILE) + ".lock")


# ── Helpers ───────────────────────────────────────────────────────────


def _ensure_blog_dir() -> None:
    """Create data/blog/ directory if it does not exist."""
    BLOG_DIR.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=4096)
def _read_figure_size(path: str, mtime_ns: int) -> Optional[tuple[int, int]]:
    """Read pixel dimensions from an image header. ``mtime_ns`` keys the cache."""
    try:
        from PIL import Image

        with Image.open(path) as img:
            return img.size
    except Exception:
        logger.warning("figure size unreadable: %s", path, exc_info=True)
        return None


def figure_sizes(*bodies: Optional[str]) -> dict[str, tuple[int, int]]:
    """Map each local figure URL used in ``bodies`` to its ``(width, height)``.

    Both renderers put these on ``<img>`` so the browser reserves the space
    before the file arrives. Missing or unreadable figures are left out.
    """
    root = BLOG_DIR / "figures"
    sizes: dict[str, tuple[int, int]] = {}
    for url in {u for body in bodies for u in _FIGURE_SRC_RE.findall(body or "")}:
        name = url.split("/figures/", 1)[1].split("?", 1)[0]
        # Same one-segment rule as get_figure: never stat outside figures/.
        if "/" in name or "\\" in name or ".." in name:
            continue
        path = root / name
        try:
            size = _read_figure_size(str(path), path.stat().st_mtime_ns)
        except (OSError, ValueError):  # ValueError: NUL in the name
            continue
        if size:
            sizes[url] = size
    return sizes


def _effective_thumbnail(post: dict) -> Optional[str]:
    """Cover image for a post: own thumbnail > first inline figure > None.

    The stored ``thumbnail_url`` is often the ``/og-default.jpg`` placeholder,
    which would render as dozens of identical covers, so it is ignored in
    favour of the first figure the body already embeds.
    """
    own = (post.get("thumbnail_url") or "").strip()
    if own and own != PLACEHOLDER_THUMBNAIL:
        return own
    match = _FIGURE_URL_RE.search(post.get("content") or "")
    return match.group(0) if match else None


def _load_posts() -> list[dict]:
    """Load all posts from posts.json. Caller must hold _posts_lock."""
    if not POSTS_FILE.exists():
        return []
    try:
        with open(POSTS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data.get("posts", [])
    except (json.JSONDecodeError, UnicodeDecodeError):
        logger.error("Corrupted posts.json, returning empty list")
        return []


def _sort_posts_by_publication(posts: list[dict]) -> list[dict]:
    """Return newest publications first with deterministic same-time ordering.

    ``posts.json`` is append-oriented, so a later list position represents a
    later publication when two posts share the same ``created_at`` value. This
    tie-break keeps category/index views aligned with actual publishing order
    without affecting the explicit chapter order defined by blog series.
    """

    def _key(indexed_post: tuple[int, dict]) -> tuple[float, int]:
        index, post = indexed_post
        raw = str(post.get("created_at") or "")
        try:
            published_at = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if published_at.tzinfo is None:
                published_at = published_at.replace(tzinfo=timezone.utc)
            timestamp = published_at.timestamp()
        except (TypeError, ValueError, OverflowError):
            timestamp = float("-inf")
        return timestamp, index

    return [post for _, post in sorted(enumerate(posts), key=_key, reverse=True)]


def _require_local_content() -> None:
    """Refuse admin writes when the content-repo checkout is the source of truth.

    With ``BLOG_CONTENT_DIR`` set, posts.json is regenerated by the next content
    sync, so anything written here would be lost. Publish via jiphyeonjeon-content.
    """
    if os.environ.get("BLOG_CONTENT_DIR"):
        raise HTTPException(
            status_code=409,
            detail="블로그 콘텐츠는 jiphyeonjeon-content 저장소 PR 로 발행합니다. 이 서버의 posts.json 은 동기화로 덮어써집니다.",
        )


def _save_posts(posts: list[dict]) -> None:
    """Save posts to posts.json (atomic write). Caller must hold _posts_lock."""
    _ensure_blog_dir()
    tmp = POSTS_FILE.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"posts": posts}, f, ensure_ascii=False, indent=2)
    tmp.replace(POSTS_FILE)


def _load_deleted() -> set[str]:
    """Load the set of deleted (tombstoned) slugs. Caller must hold _posts_lock.

    Returns an empty set when the tombstone file is missing or corrupt.
    """
    if not DELETED_FILE.exists():
        return set()
    try:
        with open(DELETED_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return set(data.get("slugs", []))
    except (json.JSONDecodeError, UnicodeDecodeError):
        logger.error("Corrupted deleted.json, returning empty set")
        return set()


def _record_deleted(slug: str) -> None:
    """Add a slug to the deleted tombstone (atomic write).

    Caller must hold _posts_lock. Deduplicates and persists the slug set.
    """
    _ensure_blog_dir()
    slugs = _load_deleted()
    slugs.add(slug)
    tmp = DELETED_FILE.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"slugs": sorted(slugs)}, f, ensure_ascii=False, indent=2)
    tmp.replace(DELETED_FILE)


def _generate_slug(title: str, post_id: str) -> str:
    """Generate a readable URL-safe slug without a UUID suffix.

    ASCII-compatible titles become stable human-readable slugs, e.g.
    ``"SkillOpt Search Policy Training 2026"`` ->
    ``"skillopt-search-policy-training"``. A trailing 4-digit year is
    removed so evergreen paper-review URLs stay clean. Non-ASCII dominant
    titles still fall back to a short id because this backend does not
    transliterate Korean.
    Uniqueness is handled separately by :func:`_unique_slug`, which appends
    ``-2``, ``-3`` only when a collision actually exists.
    """
    # Normalize unicode, strip accents
    normalized = unicodedata.normalize("NFKD", title)
    ascii_part = normalized.encode("ascii", "ignore").decode("ascii").strip().lower()
    # Replace non-alphanumeric with hyphens, collapse multiples
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_part).strip("-")
    slug = re.sub(r"-+", "-", slug)
    # Drop trailing year suffixes such as ``-2026`` from generated canonical URLs.
    slug = re.sub(r"-(?:19|20)\d{2}$", "", slug)
    slug = slug[:80].strip("-")

    if slug and len(slug) >= 3:
        return slug
    # Non-ASCII dominant title: use id-based fallback
    return post_id[:8]


def _unique_slug(base_slug: str, posts: list[dict], *, current_post_id: str | None = None) -> str:
    """Return ``base_slug`` unless another post already owns it.

    Keeps SEO-friendly URLs clean by avoiding random suffixes. If a title is
    reused, suffixes are deterministic and readable: ``slug``, ``slug-2``,
    ``slug-3``. ``current_post_id`` lets updates keep their existing slug.
    """
    taken = {
        p.get("slug")
        for p in posts
        if p.get("slug") and (current_post_id is None or p.get("id") != current_post_id)
    }
    if base_slug not in taken:
        return base_slug

    i = 2
    while f"{base_slug}-{i}" in taken:
        i += 1
    return f"{base_slug}-{i}"


def _estimate_reading_time(content: str) -> int:
    """Estimate reading time in minutes (approx 200 words/min).

    Counts whitespace-separated tokens (for English) plus CJK characters at
    2.5 chars per word-equivalent (~500 CJK chars/min), so mixed Korean and
    English content is estimated on one scale. CJK characters are removed
    before the whitespace pass so a mixed run is not counted twice.
    """
    if not content:
        return 1
    # CJK runs carry no spaces, so content.split() alone undercounts Korean
    # posts several-fold. Count CJK characters separately and drop them from
    # the whitespace pass so mixed Korean/English text is not counted twice.
    cjk_count = len(_CJK_RE.findall(content))
    word_count = len(_CJK_RE.sub(" ", content).split())
    minutes = max(1, math.ceil((word_count + cjk_count / 2.5) / 200))
    return minutes


def _normalize_deep_content(content: Optional[str]) -> Optional[str]:
    """Preserve a detailed body verbatim, while treating blank input as clear."""
    return content if content and content.strip() else None


# Search is a linear scan over every post: ``str.find`` first, then a
# left-boundary regex only where the substring already hit (ASCII tokens only).
# The prefilter matters — a bare lookbehind regex defeats CPython's literal
# fast path and costs 3-5x more on the body scan. Over 66 posts / 1.3M chars
# matching costs ~4ms for a rare token and ~16ms for one in nearly every post;
# end-to-end is 13-33ms including the 2.1MB posts.json load.
# ponytail: linear scan, add an index if the corpus outgrows ~10MB.
_MAX_SEARCH_TOKENS = 8
_SNIPPET_WIDTH = 160


def _snippet_around(content: str, match_pos: int) -> str:
    """Return ~160 chars of body text centred on the first match.

    Whitespace and newlines are collapsed so markdown blocks read as one line;
    no markdown parsing beyond that, since the frontend renders it as plain text.
    """
    start = max(0, match_pos - _SNIPPET_WIDTH // 2)
    end = min(len(content), start + _SNIPPET_WIDTH)
    body = " ".join(content[start:end].split())
    return f"{'…' if start > 0 else ''}{body}{'…' if end < len(content) else ''}"


def _compile_tokens(tokens: list[str]) -> list[tuple[str, Optional[re.Pattern]]]:
    """Pair each token with its matcher, once per request rather than per post.

    ASCII tokens need a left word boundary, or "gat" matches "aggregation" and
    "ai" matches "training" — on an AI-research blog those are the first
    queries typed. It is a left boundary and not ``\b`` on both sides so
    prefix search still works: "embed" must find "embedding".
    Korean tokens stay plain substrings: Hangul are word characters, so a
    boundary assertion would stop "검색" matching "검색을" or "논문검색", and
    that agglutinative matching is the whole reason body search works here.
    """
    return [
        (token, re.compile(r"(?<![A-Za-z0-9])" + re.escape(token)) if token.isascii() else None)
        for token in tokens
    ]


def _find(token: str, pattern: Optional[re.Pattern], haystack: str) -> int:
    """Index of the first boundary-respecting hit, or ``-1``.

    ``str.find`` runs first as a prefilter: the plain substring is a strict
    superset of the boundary match, so a miss here is a miss for the regex too,
    and it is several times cheaper. Korean tokens carry no pattern — for them
    the substring test is already the answer.
    """
    pos = haystack.find(token)
    if pos < 0 or pattern is None:
        return pos
    # The substring hit may be mid-word, so take the position from the regex.
    hit = pattern.search(haystack)
    return hit.start() if hit is not None else -1


def _match_post(
    post: dict, patterns: list[tuple[str, Optional[re.Pattern]]]
) -> Optional[tuple[int, Optional[str]]]:
    """Return ``(score, snippet)`` when every token matches, else ``None``.

    Tokens are ANDed, each matching anywhere in title/tags/excerpt/content.
    A token scores by the strongest field it hits (title 3 / tag 2 / excerpt 1
    / body 0) so a title match outranks a body-only match. The snippet is built
    only for body matches — otherwise the stored excerpt already shows why the
    post matched.
    """
    title = (post.get("title") or "").lower()
    tags = " ".join(post.get("tags") or []).lower()
    excerpt = (post.get("excerpt") or "").lower()
    raw_content = post.get("content") or ""
    deep_content = _normalize_deep_content(post.get("deep_content"))
    searchable_content = (
        f"{raw_content}\n\n{deep_content}" if deep_content else raw_content
    )
    content = searchable_content.lower()

    score = 0
    body_pos = -1
    for token, pattern in patterns:
        if _find(token, pattern, title) >= 0:
            score += 3
        elif _find(token, pattern, tags) >= 0:
            score += 2
        elif _find(token, pattern, excerpt) >= 0:
            score += 1
        elif (pos := _find(token, pattern, content)) >= 0:
            if body_pos < 0:
                body_pos = pos
        else:
            return None

    snippet = _snippet_around(searchable_content, body_pos) if body_pos >= 0 else None
    return score, snippet


# ── Pydantic models ──────────────────────────────────────────────────


class PostCreateRequest(BaseModel):
    """Request body for creating a new blog post."""
    title: str = Field(..., min_length=1, max_length=300)
    content: str = Field(..., min_length=1)
    deep_content: Optional[str] = None
    index_deep_view: bool = False
    excerpt: str = Field("", max_length=500)
    tags: list[str] = Field(default_factory=list)
    thumbnail_url: Optional[str] = Field(None, max_length=2000)
    slug: Optional[str] = Field(
        None,
        min_length=3,
        max_length=120,
        description="Optional URL slug. If omitted, generated from title without a random suffix.",
    )
    published: bool = True
    category: BlogCategory = Field(
        DEFAULT_CATEGORY,
        description="Content type: 'paper-review' (deep review of a paper) "
        "or 'engineering' (product / dev writeup).",
    )


class PostUpdateRequest(BaseModel):
    """Request body for updating a blog post. All fields optional."""
    title: Optional[str] = Field(None, min_length=1, max_length=300)
    content: Optional[str] = Field(None, min_length=1)
    deep_content: Optional[str] = None
    index_deep_view: Optional[bool] = None
    excerpt: Optional[str] = Field(None, max_length=500)
    tags: Optional[list[str]] = None
    thumbnail_url: Optional[str] = Field(None, max_length=2000)
    slug: Optional[str] = Field(None, min_length=3, max_length=120)
    published: Optional[bool] = None
    category: Optional[BlogCategory] = None


class PostSummary(BaseModel):
    """Post summary returned in list responses (no full content)."""
    id: str
    title: str
    slug: str
    excerpt: str
    author: str
    tags: list[str]
    category: str = DEFAULT_CATEGORY
    has_thumbnail: bool = False
    # In list responses this is the effective cover (see _effective_thumbnail);
    # PostDetail inherits the field and returns the stored value verbatim.
    thumbnail_url: Optional[str] = None
    created_at: str
    updated_at: Optional[str]
    published: bool
    index_deep_view: bool = False
    reading_time_min: int
    # Body excerpt around a search hit; None unless ?q= matched the body.
    snippet: Optional[str] = None


class PostVideo(BaseModel):
    """A YouTube explainer video linked from a post (content-repo ``videos``)."""
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{11}$")
    kind: Literal["video", "short"]
    title: str = Field(min_length=1)
    description: Optional[str] = None
    published_at: Optional[str] = None
    duration_s: Optional[int] = Field(None, ge=0, strict=True)

    @field_validator("title", mode="before")
    @classmethod
    def _one_line_title(cls, value: object) -> object:
        """Collapse whitespace: a newline in a title would start a new line in the markdown."""
        return " ".join(value.split()) if isinstance(value, str) else value


def valid_post_videos(value: object) -> list[dict]:
    """Return the entries of a post's ``videos`` that validate as PostVideo.

    Invalid entries (bad id, unknown kind, missing title) are dropped rather
    than failing the whole post, so one typo in the content repo cannot 500
    the page.
    """
    videos: list[dict] = []
    for item in value if isinstance(value, list) else []:
        try:
            videos.append(PostVideo.model_validate(item).model_dump())
        except ValidationError:
            continue
    return videos


class PostDetail(PostSummary):
    """Full post including markdown content and thumbnail."""
    content: str
    deep_content: Optional[str] = None
    deep_reading_time_min: Optional[int] = None
    videos: Optional[list[PostVideo]] = None
    # Derived from the stored bodies, never accepted from them.
    figure_sizes: dict[str, tuple[int, int]] = Field(default_factory=dict)

    @model_serializer(mode="wrap")
    def _omit_absent_videos(self, handler: SerializerFunctionWrapHandler):  # noqa: ANN202
        """Leave ``videos`` out when a post has none.

        Posts without videos then serialize exactly as before; the SSR
        bootstrap payload embeds this dump. A wrap serializer rather than
        ``Field(exclude_if=...)``, which needs pydantic >= 2.11 — requirements.txt
        does not pin pydantic, so the host may run an older 2.x.

        No return annotation on purpose: with one, pydantic documents the
        response as a bare object and OpenAPI loses every PostDetail field.
        """
        data: dict[str, Any] = handler(self)
        if data.get("videos") is None:
            data.pop("videos", None)
        if not data.get("figure_sizes"):
            data.pop("figure_sizes", None)
        return data

    @field_validator("videos", mode="before")
    @classmethod
    def _drop_invalid_videos(cls, value: object) -> list[dict] | None:
        """Keep only valid video entries; none left means no ``videos`` key."""
        return valid_post_videos(value) or None

    @model_validator(mode="after")
    def _derive_has_thumbnail(self) -> "PostDetail":
        """Keep ``has_thumbnail`` in step with ``thumbnail_url``.

        Detail responses are built straight from the stored post dict, which
        has no ``has_thumbnail`` key, so the field fell back to its ``False``
        default and contradicted the list endpoint (which computes it). Derive
        it here so every construction site agrees.
        """
        self.has_thumbnail = bool(self.thumbnail_url)
        deep_content = (self.deep_content or "").strip()
        self.deep_reading_time_min = (
            _estimate_reading_time(deep_content) if deep_content else None
        )
        self.figure_sizes = figure_sizes(self.content, self.deep_content)
        return self


class PostListResponse(BaseModel):
    """Paginated post list response."""
    posts: list[PostSummary]
    total: int
    page: int
    pages: int


class TagCount(BaseModel):
    """Tag with its associated post count."""
    tag: str
    count: int


class TagListResponse(BaseModel):
    """Paginated tag list response."""
    tags: list[TagCount]
    total: int
    page: int
    pages: int


# ── Endpoints ─────────────────────────────────────────────────────────


@router.get("/thumbnail/{post_id}")
async def get_thumbnail(post_id: str):
    """Serve thumbnail image for a blog post."""
    from fastapi.responses import FileResponse

    # Path traversal 방지: post_id에서 경로 구분자 차단
    if "/" in post_id or "\\" in post_id or ".." in post_id:
        raise HTTPException(status_code=400, detail="Invalid post_id")
    thumb_path = (BLOG_DIR / "thumbnails" / f"{post_id}.png").resolve()
    allowed_dir = (BLOG_DIR / "thumbnails").resolve()
    if not str(thumb_path).startswith(str(allowed_dir)):
        raise HTTPException(status_code=403, detail="Access denied")
    if not thumb_path.exists():
        raise HTTPException(status_code=404, detail="Thumbnail not found")
    return FileResponse(thumb_path, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


def _resized_figure(fig_path: Path, width: int) -> Path:
    """Return a ``width``-wide copy of ``fig_path``, cached under ``.cache/``.

    Falls back to the original path when the source is already narrower (never
    upscale) or is not a decodable image — a broken file must not 500 a request
    that would otherwise have served its bytes.
    """
    cached = BLOG_DIR / "figures" / ".cache" / str(width) / fig_path.name
    # Keyed on name alone: replacing a figure in place, under the same name,
    # keeps serving the old cached copy. Figures are written once and referenced
    # by post content, so that has not come up; delete .cache/ to force a rebuild.
    if cached.is_file():
        return cached
    tmp: Optional[Path] = None
    try:
        from PIL import Image

        with Image.open(fig_path) as img:
            if img.width <= width:
                return fig_path
            fmt = img.format
            img.thumbnail((width, img.height), Image.LANCZOS)
            cached.parent.mkdir(parents=True, exist_ok=True)
            # Same format as the source, so the header sniffing below still
            # reports the right content type for mislabelled files.
            tmp = cached.with_name(f"{cached.name}.{os.getpid()}.tmp")
            img.save(tmp, format=fmt)
        os.replace(tmp, cached)
    except Exception:
        # A half-written temp file would otherwise accumulate on every retry.
        if tmp is not None:
            tmp.unlink(missing_ok=True)
        logger.warning("figure resize failed, serving original: %s", fig_path.name, exc_info=True)
        return fig_path
    return cached


@router.get("/figures/{filename}")
async def get_figure(
    filename: str,
    w: Optional[int] = Query(None, description=f"Downscale to this width. One of {sorted(_FIGURE_WIDTHS)}."),
):
    """Serve blog figure images, optionally downscaled to a fixed width."""
    from fastapi.responses import FileResponse

    # Path traversal 방지: filename에서 경로 구분자 차단
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    if w is not None and w not in _FIGURE_WIDTHS:
        raise HTTPException(status_code=400, detail=f"w must be one of {sorted(_FIGURE_WIDTHS)}")
    fig_path = (BLOG_DIR / "figures" / filename).resolve()
    allowed_dir = (BLOG_DIR / "figures").resolve()
    if not str(fig_path).startswith(str(allowed_dir)):
        raise HTTPException(status_code=403, detail="Access denied")
    # is_file(), not exists(): ".cache" is a directory under figures/ and must
    # not be servable as a figure.
    if not fig_path.is_file():
        raise HTTPException(status_code=404, detail="Figure not found")
    serve_path = _resized_figure(fig_path, w) if w else fig_path
    import mimetypes
    media_type = mimetypes.guess_type(str(serve_path))[0] or "application/octet-stream"
    # .png 확장자지만 실제 JPEG인 경우 처리
    try:
        with open(serve_path, "rb") as f:
            header = f.read(3)
        if header[:2] == b'\xff\xd8':
            media_type = "image/jpeg"
        elif header[:3] == b'\x89PN':
            media_type = "image/png"
    except Exception:
        pass
    return FileResponse(serve_path, media_type=media_type, headers={"Cache-Control": "public, max-age=86400"})


@router.get("/posts", response_model=PostListResponse)
async def list_posts(
    tag: Optional[str] = Query(None, max_length=100, description="Filter by tag"),
    category: Optional[str] = Query(
        None, max_length=32, description="Filter by category: 'paper-review' or 'engineering'"
    ),
    q: Optional[str] = Query(
        None, max_length=100, description="Full-text search over title, tags, excerpt and body"
    ),
    page: int = Query(1, ge=1, description="Page number"),
    limit: int = Query(10, ge=1, le=100, description="Posts per page"),
    current_user: Optional[str] = Depends(get_optional_user),
) -> PostListResponse:
    """List blog posts, sorted by created_at descending.

    Public users see only published posts.
    Admin users see all posts (published and drafts).
    With ``q``, results are restricted to posts matching every token and sorted
    by match relevance first, falling back to the same recency order for ties.
    """
    with _posts_lock:
        all_posts = _load_posts()

    # TODO: admin check via JWT role — for now, public always sees published only
    posts = [p for p in all_posts if p.get("published")]

    # Filter by tag
    if tag:
        tag_lower = tag.lower()
        posts = [p for p in posts if tag_lower in [t.lower() for t in p.get("tags", [])]]

    # Filter by category (posts missing the field fall back to the default)
    if category:
        posts = [p for p in posts if p.get("category", DEFAULT_CATEGORY) == category]

    # Full-text search: filter after the cheap metadata filters, before sorting.
    tokens = (q or "").lower().split()[:_MAX_SEARCH_TOKENS]
    scores: dict[str, int] = {}
    snippets: dict[str, str] = {}
    if tokens:
        patterns = _compile_tokens(tokens)
        matched = []
        for p in posts:
            hit = _match_post(p, patterns)
            if hit is None:
                continue
            score, snippet = hit
            matched.append(p)
            scores[p.get("id")] = score
            if snippet:
                snippets[p.get("id")] = snippet
        posts = matched

    posts = _sort_posts_by_publication(posts)
    if tokens:
        # Stable sort keeps the recency order above as the tie-break for
        # equally-scored posts, so date parsing is not reimplemented here.
        posts.sort(key=lambda p: scores.get(p.get("id"), 0), reverse=True)

    # Pagination
    total = len(posts)
    pages = max(1, math.ceil(total / limit))
    start = (page - 1) * limit
    end = start + limit
    page_posts = posts[start:end]

    # Strip content and heavy thumbnail from list responses
    summaries = []
    for p in page_posts:
        summary = {
            k: v
            for k, v in p.items()
            if k not in ("content", "deep_content", "thumbnail_url")
        }
        summary["has_thumbnail"] = bool(p.get("thumbnail_url"))
        summary["thumbnail_url"] = _effective_thumbnail(p)
        summary["snippet"] = snippets.get(p.get("id"))
        summaries.append(summary)

    return PostListResponse(
        posts=[PostSummary(**s) for s in summaries],
        total=total,
        page=page,
        pages=pages,
    )


@router.get("/posts/{slug}", response_model=PostDetail)
async def get_post(
    slug: str,
    current_user: Optional[str] = Depends(get_optional_user),
) -> PostDetail:
    """Get a single post by slug. Returns 404 if not found or unpublished."""
    with _posts_lock:
        all_posts = _load_posts()

    post = next((p for p in all_posts if p.get("slug") == slug), None)
    if not post:
        raise HTTPException(status_code=404, detail="Post not found")

    # Non-admin users cannot view unpublished posts
    if not post.get("published"):
        raise HTTPException(status_code=404, detail="Post not found")

    return PostDetail(**post)


@router.post("/posts", response_model=PostDetail, status_code=201)
async def create_post(
    request: PostCreateRequest,
    admin: str = Depends(get_admin_user),
) -> PostDetail:
    """Create a new blog post. Admin only."""
    _require_local_content()
    post_id = uuid.uuid4().hex
    now = datetime.now(timezone.utc).isoformat()
    base_slug = _generate_slug(request.slug or request.title, post_id)

    # Sanitize tags: strip whitespace, lowercase, deduplicate
    tags = list(dict.fromkeys(t.strip() for t in request.tags if t.strip()))

    post = {
        "id": post_id,
        "title": request.title.strip(),
        "slug": base_slug,
        "excerpt": request.excerpt.strip() if request.excerpt else "",
        "content": request.content,
        "deep_content": _normalize_deep_content(request.deep_content),
        "index_deep_view": request.index_deep_view,
        "author": admin,
        "tags": tags,
        "category": request.category,
        "thumbnail_url": request.thumbnail_url,
        "created_at": now,
        "updated_at": None,
        "published": request.published,
        "reading_time_min": _estimate_reading_time(request.content),
    }

    with _posts_lock:
        posts = _load_posts()
        post["slug"] = _unique_slug(base_slug, posts)
        posts.append(post)
        _save_posts(posts)

    logger.info("Blog post created: id=%s slug=%s author=%s", post_id, post["slug"], admin)
    if post["published"]:
        url = _indexnow_post_url(post["slug"])
        urls = [url]
        if post["index_deep_view"] and post["deep_content"]:
            urls.append(f"{url}?view=deep")
        _indexnow_submit_async(urls)
    return PostDetail(**post)


@router.put("/posts/{post_id}", response_model=PostDetail)
async def update_post(
    post_id: str,
    request: PostUpdateRequest,
    admin: str = Depends(get_admin_user),
) -> PostDetail:
    """Update an existing blog post (partial update). Admin only."""
    _require_local_content()
    with _posts_lock:
        posts = _load_posts()
        post = next((p for p in posts if p.get("id") == post_id), None)
        if not post:
            raise HTTPException(status_code=404, detail="Post not found")

        old_slug = post["slug"]
        old_deep_indexed = bool(
            post.get("published") and post.get("index_deep_view")
            and (post.get("deep_content") or "").strip()
        )

        # Apply partial updates
        update_data = request.model_dump(exclude_unset=True)
        if not update_data:
            raise HTTPException(status_code=400, detail="No fields to update")

        for key, value in update_data.items():
            if key == "title" and value is not None:
                post["title"] = value.strip()
                if "slug" not in update_data:
                    base_slug = _generate_slug(value, post["id"])
                    post["slug"] = _unique_slug(base_slug, posts, current_post_id=post["id"])
            elif key == "slug" and value is not None:
                base_slug = _generate_slug(value, post["id"])
                post["slug"] = _unique_slug(base_slug, posts, current_post_id=post["id"])
            elif key == "content" and value is not None:
                post["content"] = value
                post["reading_time_min"] = _estimate_reading_time(value)
            elif key == "deep_content":
                post["deep_content"] = _normalize_deep_content(value)
            elif key == "index_deep_view":
                post["index_deep_view"] = bool(value)
            elif key == "tags" and value is not None:
                post["tags"] = list(dict.fromkeys(t.strip() for t in value if t.strip()))
            elif key == "excerpt" and value is not None:
                post["excerpt"] = value.strip()
            else:
                post[key] = value

        post["updated_at"] = datetime.now(timezone.utc).isoformat()
        _save_posts(posts)

    logger.info("Blog post updated: id=%s by=%s", post_id, admin)
    urls = []
    if post.get("published"):
        url = _indexnow_post_url(post["slug"])
        urls.append(url)
        if post.get("index_deep_view") and (post.get("deep_content") or "").strip():
            urls.append(f"{url}?view=deep")
    if old_deep_indexed and (
        not post.get("published") or not post.get("index_deep_view")
        or not (post.get("deep_content") or "").strip() or old_slug != post["slug"]
    ):
        if not post.get("published") or old_slug != post["slug"]:
            urls.append(_indexnow_post_url(old_slug))
        urls.append(f"{_indexnow_post_url(old_slug)}?view=deep")
    if urls:
        _indexnow_submit_async(list(dict.fromkeys(urls)))
    return PostDetail(**post)


@router.delete("/posts/{post_id}")
async def delete_post(
    post_id: str,
    admin: str = Depends(get_admin_user),
) -> dict:
    """Delete a blog post. Admin only.

    Records the deleted slug in the tombstone so the SSR layer can serve a
    410 Gone for its URL afterwards.
    """
    _require_local_content()
    with _posts_lock:
        posts = _load_posts()
        target = next((p for p in posts if p.get("id") == post_id), None)
        if target is None:
            raise HTTPException(status_code=404, detail="Post not found")

        target_slug = target.get("slug")
        posts = [p for p in posts if p.get("id") != post_id]
        _save_posts(posts)

        if target_slug:
            _record_deleted(target_slug)

    logger.info("Blog post deleted: id=%s by=%s", post_id, admin)
    if (
        target_slug and target.get("published") and target.get("index_deep_view")
        and (target.get("deep_content") or "").strip()
    ):
        url = _indexnow_post_url(target_slug)
        _indexnow_submit_async([url, f"{url}?view=deep"])
    return {"success": True, "deleted": post_id}


def _merged_tag_counts(posts: list[dict]) -> list[tuple[str, int]]:
    """Return ``(tag, count)`` for published posts, merged across casing.

    Tags differing only by case collapse into one entry (counts summed,
    displayed with the casing used most often). Takes ``posts`` rather than
    loading them so the SEO tag hub — which patches its own ``_load_posts``
    in tests — can share it without a second loader.
    """
    # Group by lowercase tag, tracking how often each original casing appears.
    variants: dict[str, Counter[str]] = {}
    for post in posts:
        if not post.get("published"):
            continue
        for tag in post.get("tags", []):
            variants.setdefault(tag.lower(), Counter())[tag] += 1
    return [
        # Most-used casing wins; ties broken by the lexicographically first.
        (min(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0], sum(counts.values()))
        for counts in variants.values()
    ]


@router.get("/tags", response_model=TagListResponse)
async def list_tags(
    page: int = Query(1, ge=1, description="Page number"),
    limit: int = Query(60, ge=1, le=300, description="Tags per page"),
    sort: Literal["name", "count"] = Query(
        "name", description="'name' = alphabetical, 'count' = most-used first"
    ),
) -> TagListResponse:
    """List unique tags from published posts with their post counts.

    Tags differing only by case are merged into one entry (counts summed,
    displayed with the casing used most often) so the tag index never shows
    two chips for the same tag. ``?tag=`` on /posts is case-insensitive, so
    the merged casing still links correctly.
    """
    with _posts_lock:
        all_posts = _load_posts()

    merged = _merged_tag_counts(all_posts)

    if sort == "count":
        merged.sort(key=lambda tc: (-tc[1], tc[0].casefold()))
    else:
        merged.sort(key=lambda tc: tc[0].casefold())

    total = len(merged)
    start = (page - 1) * limit
    return TagListResponse(
        tags=[TagCount(tag=t, count=c) for t, c in merged[start : start + limit]],
        total=total,
        page=page,
        pages=max(1, math.ceil(total / limit)),
    )
