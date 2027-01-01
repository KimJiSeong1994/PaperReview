"""
Storage helpers: bookmarks, users, papers.

Provides load/save/modify functions backed by SQLite (BookmarkDB / UserDB).
User snapshots carry authoritative account incarnations: save/modify update
existing identities only; registration and deletion use explicit lifecycle APIs.

Legacy bookmarks are imported and renamed. Legacy users have a transactional
one-time import marker and retained username history to prevent resurrection.
"""

import json
import logging
import os
import re
import threading
from collections import OrderedDict
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict

from src.storage.papers_json import papers_lock

DATA_DIR = Path(os.getenv("DATA_DIR", "data"))

logger = logging.getLogger(__name__)

# ── Review session storage (shared between reviews & bookmarks) ────────
review_sessions: Dict[str, Dict[str, Any]] = {}
review_sessions_lock = threading.Lock()
REVIEW_SESSION_CACHE_LIMIT = 500
REVIEW_METADATA_CACHE_LIMIT = 1024
_review_metadata_cache: "OrderedDict[str, tuple[tuple[int, int, int], Dict[str, Any]]]" = OrderedDict()
_review_metadata_cache_lock = threading.Lock()

# ── Workspace 기반 세션 복원 (서버 재시작 시 인메모리 세션 유실 방지) ──
WORKSPACE_DIR = DATA_DIR / "workspace"

# F-02: metadata.json 에 username 이 없는 legacy 세션은 이 sentinel 로
# 복원되어 어떤 실제 사용자도 일치시키지 못하게 한다 (= 자동 봉인).
# 재실행/삭제되기 전까지 모든 호출에서 404 를 반환한다.
_LEGACY_SESSION_OWNER_SENTINEL = "__legacy_unknown__"

_REVIEW_ID = re.compile(r"^review_[A-Za-z0-9_-]+$")
_PERSISTED_REVIEW_FIELDS = {
    "session_id", "status", "progress", "error", "report_available",
    "workspace_path", "created_at", "updated_at", "completed_at", "num_papers",
    "paper_ids", "papers_data", "username", "account_incarnation", "mode",
    "model", "num_researchers", "verification_stats", "skillopt_policy_reason",
}


def _review_workspace(session_id: str) -> Path | None:
    if not _REVIEW_ID.fullmatch(str(session_id or "")):
        return None
    path = (WORKSPACE_DIR / session_id).resolve()
    try:
        path.relative_to(WORKSPACE_DIR.resolve())
    except ValueError:
        return None
    return path


def _verification_stats_from_workspace(session_dir: Path) -> Dict[str, Any] | None:
    """Rebuild legacy summary stats from the latest persisted claim file."""
    files = sorted(
        (session_dir / "verifications").glob("claims_*.json"),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    if not files:
        return None
    try:
        claims = json.loads(files[0].read_text(encoding="utf-8")).get("claims", [])
    except (OSError, json.JSONDecodeError, AttributeError):
        return None
    claims = [claim for claim in claims if isinstance(claim, dict)]
    verifiable = [claim for claim in claims if claim.get("claim_type") != "interpretive"]
    counts = {key: 0 for key in ("verified", "partially_verified", "unverified", "contradicted")}
    methods: Dict[str, int] = {}
    for claim in verifiable:
        status = claim.get("verification_status") or "unverified"
        counts[status if status in counts else "unverified"] += 1
        method = str(claim.get("verification_method") or "legacy_unknown")
        methods[method] = methods.get(method, 0) + 1
    denominator = len(verifiable)
    return {
        "total_claims": len(claims),
        "verifiable_claims": denominator,
        "interpretive_claims": len(claims) - denominator,
        **counts,
        "verification_rate": ((counts["verified"] + counts["partially_verified"]) / denominator if denominator else 0.0),
        "verified_rate": (counts["verified"] / denominator if denominator else 0.0),
        "verification_methods": methods,
    }


def invalidate_review_metadata(session_dir: Path) -> None:
    with _review_metadata_cache_lock:
        _review_metadata_cache.pop(str((session_dir / "metadata.json").resolve()), None)


def _read_review_metadata(metadata_file: Path) -> Dict[str, Any] | None:
    """Reuse parsed metadata while the file revision is unchanged."""
    key = str(metadata_file.resolve())
    try:
        stat = metadata_file.stat()
    except OSError:
        with _review_metadata_cache_lock:
            _review_metadata_cache.pop(key, None)
        return None
    signature = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
    with _review_metadata_cache_lock:
        cached = _review_metadata_cache.get(key)
        if cached and cached[0] == signature:
            _review_metadata_cache.move_to_end(key)
            return dict(cached[1])
    try:
        metadata = json.loads(metadata_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(metadata, dict):
        return None
    with _review_metadata_cache_lock:
        _review_metadata_cache[key] = (signature, dict(metadata))
        _review_metadata_cache.move_to_end(key)
        while len(_review_metadata_cache) > REVIEW_METADATA_CACHE_LIMIT:
            _review_metadata_cache.popitem(last=False)
    return metadata


def _read_review_session(
    session_dir: Path, *, derive_verification_stats: bool = True
) -> Dict[str, Any] | None:
    metadata_file = session_dir / "metadata.json"
    metadata = _read_review_metadata(metadata_file)
    if metadata is None:
        return None
    reports = list((session_dir / "reports").glob("*.md"))
    status = str(metadata.get("status") or "unknown")
    interrupted = status in {"initialized", "processing", "analyzing"}
    if interrupted:
        status = "interrupted"
        metadata["progress"] = "서버 재시작으로 중단됨"
    if reports and metadata.get("status") in (None, "", "completed"):
        status = "completed"
    session = {key: metadata[key] for key in _PERSISTED_REVIEW_FIELDS if key in metadata}
    session.update(
        session_id=session_dir.name,
        status=status,
        workspace_path=str(session_dir),
        report_available=bool(reports) and status == "completed",
        username=metadata.get("username") or _LEGACY_SESSION_OWNER_SENTINEL,
    )
    if derive_verification_stats and not session.get("verification_stats"):
        session["verification_stats"] = _verification_stats_from_workspace(session_dir)
    return session


def persist_review_session(session_id: str, session: Dict[str, Any]) -> bool:
    """Atomically persist the small owner/state index beside review artefacts."""
    session_dir = _review_workspace(session_id)
    if session_dir is None:
        return False
    # Use the actual workspace created by the server, including an isolated
    # workspace root configured by an embedding application or a test.
    actual = Path(session.get("workspace_path") or session_dir)
    if actual.name != session_id:
        return False
    session_dir = actual
    metadata_file = session_dir / "metadata.json"
    existing: Dict[str, Any] = {}
    try:
        existing = json.loads(metadata_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        pass
    if not isinstance(existing, dict):
        existing = {}
    payload = {**existing, **{key: session[key] for key in _PERSISTED_REVIEW_FIELDS if key in session}}
    payload["session_id"] = session_id
    payload["workspace_path"] = str(session_dir)
    temporary = metadata_file.with_suffix(".json.tmp")
    # WorkspaceManager creates the directory before dispatch. A late completion
    # must never recreate a workspace removed by account cleanup.
    if not session_dir.is_dir():
        return False
    try:
        temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(metadata_file)
        invalidate_review_metadata(session_dir)
        return True
    except OSError:
        logger.exception("Failed to persist review session %s", session_id)
        return False


def load_persisted_review_session(session_id: str) -> Dict[str, Any] | None:
    session_dir = _review_workspace(session_id)
    if session_dir is None or not session_dir.is_dir():
        return None
    session = _read_review_session(session_dir)
    if session is not None:
        with review_sessions_lock:
            review_sessions[session_id] = session
            overflow = len(review_sessions) - REVIEW_SESSION_CACHE_LIMIT
            if overflow > 0:
                evictable = sorted(
                    (
                        (sid, record) for sid, record in review_sessions.items()
                        if sid != session_id and record.get("status") not in {"processing", "analyzing"}
                    ),
                    key=lambda item: str(item[1].get("updated_at") or item[1].get("created_at") or ""),
                )
                for sid, _ in evictable[:overflow]:
                    review_sessions.pop(sid, None)
    return session


def list_persisted_review_sessions() -> Dict[str, Dict[str, Any]]:
    """Return durable review indexes without retaining the whole history in memory."""
    if not WORKSPACE_DIR.exists():
        with _review_metadata_cache_lock:
            _review_metadata_cache.clear()
        return {}
    result: Dict[str, Dict[str, Any]] = {}
    for session_dir in WORKSPACE_DIR.iterdir():
        if session_dir.is_dir() and _REVIEW_ID.fullmatch(session_dir.name):
            # Listing is intentionally metadata-only. Legacy verification stats
            # are rebuilt only when that one review is opened or restored.
            session = _read_review_session(session_dir, derive_verification_stats=False)
            if session is not None:
                result[session_dir.name] = session
    return result


def _restore_sessions_from_workspace() -> int:
    """서버 시작 시 workspace 디렉토리에서 완료된 세션을 복원한다.

    각 workspace 폴더의 metadata.json과 reports/*.md를 확인하여
    review_sessions에 재등록한다. 리포트 파일이 있으면 status=completed로 복원.

    Returns:
        복원된 세션 수
    """
    if not WORKSPACE_DIR.exists():
        return 0

    restored = 0
    sessions = sorted(
        list_persisted_review_sessions().items(),
        key=lambda item: str(item[1].get("created_at") or ""),
        reverse=True,
    )[:REVIEW_SESSION_CACHE_LIMIT]
    for session_id, session in sessions:
        if session_id not in review_sessions:
            # Startup cache entries need the legacy compatibility summary once;
            # ordinary library listings remain metadata-only.
            session = _read_review_session(Path(session["workspace_path"])) or session
            review_sessions[session_id] = session
            restored += 1

    if restored > 0:
        logger.info("Restored %d review sessions from workspace", restored)

    return restored


# 모듈 로드 시 자동 복원
_restore_sessions_from_workspace()

# ── Legacy file paths (kept for test-patch compatibility) ─────────────
BOOKMARKS_FILE = DATA_DIR / "bookmarks.json"
# _bookmarks_lock is kept as a module-level name so tests can patch it.
# The SQLite layer handles its own thread-safety; this lock is a no-op stub.
_bookmarks_lock = threading.Lock()

USERS_FILE = DATA_DIR / "users.json"
_users_lock = threading.Lock()

# ── Papers file helpers (unchanged — still JSON-based) ────────────────
PAPERS_FILE = DATA_DIR / "raw" / "papers.json"
_papers_lock = papers_lock  # shared with SearchAgent, which rewrites the same file

# ── SQLite DB singletons (keyed by resolved db_path for test isolation) ──
_bookmark_dbs: Dict[str, Any] = {}
_bookmark_dbs_lock = threading.Lock()

_user_dbs: Dict[str, Any] = {}
_user_dbs_lock = threading.Lock()


def _get_bookmark_db():
    """Return a BookmarkDB instance whose path is derived from BOOKMARKS_FILE.

    Using BOOKMARKS_FILE at call-time (not import-time) ensures that test
    patches on BOOKMARKS_FILE are respected: the DB will be created in the
    same directory as the (possibly patched) JSON file.
    """
    from src.storage.bookmark_db import BookmarkDB

    db_path = Path(str(BOOKMARKS_FILE)).with_suffix(".db")
    key = str(db_path.resolve())

    with _bookmark_dbs_lock:
        if key not in _bookmark_dbs:
            db = BookmarkDB(db_path=db_path)
            # Auto-migrate JSON → SQLite on first use
            db.migrate_from_json(str(BOOKMARKS_FILE))
            _bookmark_dbs[key] = db
        return _bookmark_dbs[key]


def _get_user_db():
    """Return a UserDB instance whose path is derived from USERS_FILE."""
    from src.storage.user_db import UserDB

    db_path = Path(str(USERS_FILE)).with_suffix(".db")
    key = str(db_path.resolve())

    with _user_dbs_lock:
        if key not in _user_dbs:
            db = UserDB(db_path=db_path)
            # Auto-migrate JSON → SQLite on first use
            db.migrate_from_json(str(USERS_FILE))
            _user_dbs[key] = db
        return _user_dbs[key]


_conversation_dbs: Dict[str, Any] = {}
_conversation_dbs_lock = threading.Lock()


def _get_conversation_db():
    """Return the ConversationDB at ``DATA_DIR/conversations.db`` (resolved per call)."""
    from src.storage.conversation_db import ConversationDB

    db_path = Path(str(DATA_DIR)) / "conversations.db"
    key = str(db_path.resolve())
    with _conversation_dbs_lock:
        if key not in _conversation_dbs:
            _conversation_dbs[key] = ConversationDB(db_path)
        return _conversation_dbs[key]


_soul_dbs: Dict[str, Any] = {}
_soul_dbs_lock = threading.Lock()


def _get_soul_db():
    """Return the SoulDB at ``DATA_DIR/souls.db`` (resolved per call)."""
    from src.storage.soul_db import SoulDB

    db_path = Path(str(DATA_DIR)) / "souls.db"
    key = str(db_path.resolve())
    with _soul_dbs_lock:
        if key not in _soul_dbs:
            _soul_dbs[key] = SoulDB(db_path)
        return _soul_dbs[key]


# ── Bookmarks public API ──────────────────────────────────────────────


def load_bookmarks(include_reports: bool = True) -> dict:
    """Load bookmarks from SQLite (thread-safe).

    Returns the same ``{"bookmarks": [...]}`` structure as the former
    JSON-based implementation so all callers remain unchanged.

    Pass ``include_reports=False`` when the caller never renders a report
    body: the ``report`` column is then left unread, which is ~99% of the
    bytes a full load pulls into memory.  The returned dicts carry neither
    ``report`` nor its ``report_markdown`` alias.
    """
    db = _get_bookmark_db()
    bookmarks = db.get_all(include_reports=include_reports)
    return {"bookmarks": bookmarks}


def load_bookmarks_for_user(username: str, include_reports: bool = True) -> list:
    """Return all bookmarks for *username* using the indexed SQLite query.

    Replaces the O(N) ``load_bookmarks()`` full-scan + Python-filter
    pattern used in list and detail endpoints.  The return value is a
    plain ``list[dict]`` — identical in shape to the entries inside
    ``load_bookmarks()["bookmarks"]`` — so callers can iterate directly.

    Parameters
    ----------
    username:
        Authenticated user whose bookmarks are requested.  Validated by
        ``BookmarkDB.get_by_username`` via
        :func:`~src.events.contracts.assert_valid_username`.
    include_reports:
        Pass ``False`` for summary views: the ``report`` column is left
        unread, so the returned dicts carry neither ``report`` nor its
        ``report_markdown`` alias.

    Returns
    -------
    list[dict]
        Zero or more bookmark dicts ordered by ``created_at DESC``.
        Returns an empty list if *username* fails format validation
        (legacy / external-IdP / forged JWT subs) — preserves the old
        comparison-filter behaviour of returning 0 results rather than
        raising a 500.
    """
    import hashlib

    from src.events.contracts import assert_valid_username

    try:
        assert_valid_username(username)
    except ValueError:
        user_hash_prefix = hashlib.sha256(username.encode("utf-8")).hexdigest()[:12]
        logger.warning(
            "load_bookmarks_for_user: invalid username (hash_prefix=%s) — returning empty list",
            user_hash_prefix,
        )
        return []
    return _get_bookmark_db().get_by_username(username, include_reports=include_reports)


def save_bookmarks(data: dict) -> None:
    """Persist a full bookmarks payload to SQLite.

    Accepts the same ``{"bookmarks": [...]}`` structure as before.
    Each bookmark is upserted; bookmarks absent from *data* are NOT deleted
    (use :func:`modify_bookmarks` for read-modify-write with deletions).
    """
    db = _get_bookmark_db()
    for bm in data.get("bookmarks", []):
        db.upsert(bm)


@contextmanager
def modify_bookmarks():
    """Atomically read-modify-write bookmarks backed by SQLite.

    Preserves the original context-manager contract:

        with modify_bookmarks() as data:
            data["bookmarks"].append(new_bm)
            # auto-saved on exit

    The read and the write share one `BEGIN IMMEDIATE` transaction, so two of
    these cannot interleave. They previously could: each read the whole list,
    each wrote it back, and whichever committed second silently undid the other
    — a deleted bookmark reappearing, or a new one vanishing. Two open tabs is
    the ordinary case for a signed-in user, and production runs two uvicorn
    workers, so the two writers are not even in the same process.

    Raising from the block still aborts the write; callers depend on that to
    reject a 404 without touching the store.
    """
    db = _get_bookmark_db()
    with db.transaction() as tx:
        data: dict = {"bookmarks": tx.get_all()}
        yield data

        # Reconcile against the state read inside this same transaction:
        # anything the caller dropped from the list is deleted, the rest upserted.
        new_ids = {bm["id"] for bm in data.get("bookmarks", []) if bm.get("id")}
        for existing in tx.get_all():
            if existing.get("id") and existing["id"] not in new_ids:
                tx.delete(existing["id"])
        for bm in data.get("bookmarks", []):
            tx.upsert(bm)


# ── Users public API ─────────────────────────────────────────────────


def load_users() -> dict:
    """Load users from SQLite (thread-safe).

    Returns the same ``{username: {...}}`` dict as the former JSON
    implementation so all callers remain unchanged.
    """
    db = _get_user_db()
    return db.get_all()


def save_users(users: dict) -> None:
    """Atomically update existing account snapshots; never create identities."""
    with _get_user_db().transaction() as tx:
        for username, data in users.items():
            tx.upsert(
                username, data, expected_incarnation=data.get("account_incarnation")
            )


@contextmanager
def modify_users():
    """Update existing users in one transaction; lifecycle changes are explicit."""
    from src.storage.user_db import AccountLifecycleError

    with _get_user_db().transaction() as tx:
        users = tx.get_all()
        original = {name: user["account_incarnation"] for name, user in users.items()}
        yield users
        if users.keys() != original.keys():
            raise AccountLifecycleError("explicit_lifecycle_operation_required")
        for username, data in users.items():
            tx.upsert(username, data, expected_incarnation=original[username])
