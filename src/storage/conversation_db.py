"""SQLite storage for home-assistant conversations and their turns.

Ownership is the exact (username, account_incarnation) pair: a re-registered
account with the same username never sees the previous account's history.
"""

import json
import logging
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from uuid import uuid4

from .research_benchmarks import SCHEMA as BENCHMARK_SCHEMA, register_replay
from .manuscripts import SCHEMA as MANUSCRIPT_SCHEMA
from .research_runs import SCHEMA as RUN_SCHEMA

logger = logging.getLogger(__name__)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id                  TEXT PRIMARY KEY,
    username            TEXT NOT NULL,
    account_incarnation TEXT NOT NULL,
    title               TEXT NOT NULL,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL,
    archived            INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS research_projects (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    account_incarnation TEXT NOT NULL,
    document TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_owner
    ON research_projects(username, account_incarnation, updated_at DESC);
-- Separate optimistic revision: older project writers know nothing about the evidence notebook.
CREATE TABLE IF NOT EXISTS project_workspaces (
    project_id TEXT PRIMARY KEY REFERENCES research_projects(id) ON DELETE CASCADE,
    document TEXT NOT NULL,
    revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS argument_checks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    details TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checks_project ON argument_checks(project_id,created_at);
CREATE TABLE IF NOT EXISTS research_proposals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    project_revision INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('review','replay')),
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL,
    details TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proposals_project ON research_proposals(project_id, status, created_at);
CREATE TABLE IF NOT EXISTS turns (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content         TEXT NOT NULL DEFAULT '',
    blocks_json     TEXT NOT NULL DEFAULT '[]',
    intent          TEXT,
    status          TEXT NOT NULL DEFAULT 'done',
    model           TEXT,
    latency_ms      INTEGER,
    created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
    id                  TEXT PRIMARY KEY,
    username            TEXT NOT NULL,
    account_incarnation TEXT NOT NULL,
    title               TEXT NOT NULL,
    pages_json          TEXT NOT NULL,
    page_count          INTEGER NOT NULL,
    char_count          INTEGER NOT NULL,
    created_at          TEXT NOT NULL,
    last_used_at        TEXT NOT NULL
);
-- Conversations the user named. A table of its own: a new column on conversations
-- would break the positional INSERT of an older release after a rollback.
CREATE TABLE IF NOT EXISTS named_conversations (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_documents_owner
    ON documents (username, account_incarnation, last_used_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_owner
    ON conversations (username, account_incarnation, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_turns_conversation ON turns (conversation_id, seq);
CREATE INDEX IF NOT EXISTS idx_turns_created ON turns (created_at);
"""

# The text of a user's own PDF is kept this long after its last use (promised in the UI).
DOCUMENT_TTL = timedelta(days=30)

# Content of an assistant turn superseded by a new user message (routers/conversations.py);
# the admin stats tell a cancel apart from a failure by this text.
CANCELLED_TEXT = "중단됨"

# Outcome of an assistant turn. status='error' mixes three cases: a real failure
# (latency recorded), a cancel (CANCELLED_TEXT) and a turn cut off by a restart.
_OUTCOME_SQL = """CASE WHEN t.status = 'running' THEN 'running'
     WHEN t.status = 'done' THEN 'done'
     WHEN t.latency_ms IS NOT NULL THEN 'failed'
     WHEN t.content = :cancel_text THEN 'cancelled'
     ELSE 'interrupted' END"""


def _now() -> str:
    """Return the current UTC time as an ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()


def _document_cutoff() -> str:
    """Documents last used before this are expired."""
    return (datetime.now(timezone.utc) - DOCUMENT_TTL).isoformat()


def _turn_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    """Convert a ``turns`` row to a dict with ``blocks`` decoded."""
    turn = dict(row)
    blocks = json.loads(turn.pop("blocks_json") or "[]")
    # The last block may hold private turn pointers, never a UI block. Older
    # rows need no migration. The API selects only the public turn fields.
    if blocks and blocks[-1].get("type") == "_answer_context":
        turn["answer_context"] = blocks.pop()["state"]
    turn["blocks"] = blocks
    return turn


class _ComparisonEvidence:
    """SQLite aggregate. Only anonymous counts leave the connection, never answers or IDs."""

    def __init__(self):
        self.whole = dict(answers=0, requested_papers=0, supplied_papers=0, papers_with_text=0,
                          all_supplied_answers=0)
        self.mixed = dict(answers=0, fully_cited=0, missing_source=0, missing_search_papers=0)

    def step(self, intent: str, raw_blocks: str, content: Optional[str]) -> None:
        try:
            values = json.loads(raw_blocks)
        except (ValueError, TypeError):
            return
        if not isinstance(values, list):
            return
        blocks = {b["type"]: b for b in values if isinstance(b, dict) and isinstance(b.get("type"), str)}
        scope = blocks.get("evidence_scope", {})
        total = scope.get("total")
        if type(total) is not int or total < 1 or not isinstance(scope.get("paper_indices"), list):
            return

        def ranks(key: str) -> set[int]:
            items = scope.get(key)
            return {n for n in items if type(n) is int and 1 <= n <= total} if isinstance(items, list) else set()

        selected = ranks("paper_indices")
        if intent == "answer" and scope.get("scope") == "all":
            self.whole["answers"] += 1
            self.whole["requested_papers"] += total
            readable = selected & (ranks("abstract_indices") | ranks("full_text_indices"))
            # An entirely title-only set produces a local notice. No prompt goes to a writer.
            if readable:
                self.whole["supplied_papers"] += len(selected)
                self.whole["papers_with_text"] += len(readable)
                self.whole["all_supplied_answers"] += int(len(selected) == total)
            return
        if scope.get("scope") != "selection" or not selected:
            return

        marker = {"answer_from_bookmarks": "B1", "answer_from_review": "R1", "answer_from_document": "P"}.get(intent)
        if not marker:
            return

        # Use the same link, code span and page rules as streamed answers.
        from app.assistant.evidence import CitationStream

        allowed = {str(n) for n in selected}
        if marker == "B1" and blocks.get("bookmark_refs", {}).get("bookmarks"):
            allowed.add(marker)
        elif marker == "R1" and blocks.get("review_ref", {}).get("session_id"):
            allowed.add(marker)
        elif marker == "P":
            document = blocks.get("document_ref", {})
            read, partial = document.get("read_pages"), document.get("partial_page")
            if type(read) is int:
                allowed.update(f"P{n}" for n in range(1, min(read, 999) + 1))
            if type(partial) is int and 1 <= partial <= 999:
                allowed.add(f"P{partial}")
        guard = CitationStream(lambda _: None, allowed, [marker, *selected])
        guard.feed(content or "")
        guard.finish()
        self.mixed["answers"] += 1
        self.mixed["fully_cited"] += int(not guard.missing)
        self.mixed["missing_source"] += int(marker in guard.missing)
        self.mixed["missing_search_papers"] += int(bool(guard.missing - {marker}))

    def finalize(self) -> str:
        whole, mixed = self.whole, self.mixed
        return json.dumps({
            "whole": {**whole, "text_coverage_ratio": round(whole["papers_with_text"] / whole["requested_papers"], 3)
                      if whole["requested_papers"] else None},
            "mixed": {**mixed, "all_cited_ratio": round(mixed["fully_cited"] / mixed["answers"], 3)
                      if mixed["answers"] else None},
        })


class ConversationDB:
    """Thread-safe SQLite store for conversations (BookmarkDB pattern)."""

    def __init__(self, db_path: Path) -> None:
        self._db_path = Path(db_path)
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        """Open a WAL-mode connection with foreign keys and Row factory."""
        conn = sqlite3.connect(str(self._db_path), check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA busy_timeout = 10000")
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA secure_delete = ON")  # deleted PDF text must not linger in free pages
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        """Create the schema and fail turns orphaned by a previous process."""
        with self._lock:
            conn = self._connect()
            try:
                conn.executescript(_SCHEMA + RUN_SCHEMA + BENCHMARK_SCHEMA + MANUSCRIPT_SCHEMA)
                # ponytail: assumes a single server process owns the DB; a turn
                # still `running` at startup was cut off by a restart. Move to
                # a heartbeat column if the server ever runs multiple workers.
                conn.execute("UPDATE turns SET status = 'error' WHERE status = 'running'")
                conn.commit()
            finally:
                conn.close()

    def create_conversation(self, username: str, incarnation: str, title: str) -> Dict[str, Any]:
        """Create an empty conversation owned by (username, incarnation)."""
        now = _now()
        conv = {
            "id": uuid4().hex,
            "username": username,
            "account_incarnation": incarnation,
            "title": title,
            "created_at": now,
            "updated_at": now,
            "archived": 0,
        }
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    "INSERT INTO conversations VALUES (:id, :username, :account_incarnation,"
                    " :title, :created_at, :updated_at, :archived)",
                    conv,
                )
                conn.commit()
            finally:
                conn.close()
        return conv

    def start_project_thread(
        self, username: str, incarnation: str, project_id: Optional[str], revision: int,
        document: dict, message: str, mode: str,
    ) -> Optional[dict]:
        """Bind the first question and the history link in one revision-checked commit."""
        now = _now()
        cid, tid = uuid4().hex, uuid4().hex
        pid = project_id or uuid4().hex
        title = message[:60].strip()
        payload = json.dumps({**document, "entries": [
            *document["entries"], {"kind": "history", "id": cid},
        ]}, ensure_ascii=False)
        blocks = json.dumps([{"type": "project_thread", "project_id": pid, "mode": mode}])
        with self._lock:
            conn = self._connect()
            try:
                with conn:
                    if project_id:
                        changed = conn.execute(
                            """UPDATE research_projects SET document=?, revision=revision+1, updated_at=?
                               WHERE id=? AND username=? AND account_incarnation=? AND revision=?""",
                            (payload, now, pid, username, incarnation, revision),
                        ).rowcount
                        if not changed:
                            return None
                    else:
                        conn.execute(
                            """INSERT INTO research_projects
                               (id, username, account_incarnation, document, revision, updated_at)
                               VALUES (?, ?, ?, ?, 1, ?)""", (pid, username, incarnation, payload, now),
                        )
                    conn.execute(
                        """INSERT INTO conversations
                           (id, username, account_incarnation, title, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?)""", (cid, username, incarnation, title, now, now),
                    )
                    conn.execute(
                        """INSERT INTO turns (id, conversation_id, seq, role, content, blocks_json, created_at)
                           VALUES (?, ?, 1, 'user', ?, ?, ?)""", (tid, cid, message, blocks, now),
                    )
            finally:
                conn.close()
        return {"id": cid, "turn_id": tid, "title": title, "project_id": pid, "project_revision": revision + 1}

    def owned_project(self, project_id: str, username: str, incarnation: str) -> Optional[dict]:
        rows = self._read(
            """SELECT document, revision FROM research_projects
               WHERE id=? AND username=? AND account_incarnation=?""", (project_id, username, incarnation),
        )
        if rows:
            return {**json.loads(rows[0]["document"]), "revision": rows[0]["revision"]}
        return None

    def list_conversations(
        self,
        username: str,
        incarnation: str,
        limit: int = 20,
        *,
        offset: int = 0,
        include_links: bool = False,
    ) -> List[Dict[str, Any]]:
        """Return non-archived conversations, newest first, with turn stats.

        ``include_links`` is an opt-in library projection. It reads only the
        latest user question and the small block types that carry explicit
        bookmark/review identities. Search-result and graph payloads stay in
        the conversation detail endpoint.
        """
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    """
                    SELECT c.id, c.title, c.updated_at,
                           (SELECT COUNT(*) FROM turns t WHERE t.conversation_id = c.id) AS turn_count,
                           (SELECT t.intent FROM turns t
                             WHERE t.conversation_id = c.id AND t.intent IS NOT NULL
                             ORDER BY t.seq DESC LIMIT 1) AS last_intent
                      FROM conversations c
                     WHERE c.username = ? AND c.account_incarnation = ? AND c.archived = 0
                     ORDER BY c.updated_at DESC, c.id DESC
                     LIMIT ? OFFSET ?
                    """,
                    (username, incarnation, limit, offset),
                ).fetchall()
                result = [dict(row) for row in rows]
                if include_links and result:
                    self._add_library_links(conn, result)
            finally:
                conn.close()
        return result

    def titles(self, ids: List[str], username: str, incarnation: str) -> Dict[str, str]:
        """``{id: title}`` of this account's conversations among *ids*, archived ones included."""
        rows = self._read(
            f"SELECT id, title FROM conversations WHERE username = ? AND account_incarnation = ?"
            f" AND id IN ({','.join('?' * len(ids))})",
            (username, incarnation, *ids),
        )
        return {row["id"]: row["title"] for row in rows}

    def owns_active(self, conversation_id: str, username: str, incarnation: str) -> bool:
        """Whether *conversation_id* is an active conversation of this account."""
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    """SELECT 1 FROM conversations
                         WHERE id = ? AND username = ? AND account_incarnation = ?
                           AND archived = 0""",
                    (conversation_id, username, incarnation),
                ).fetchone()
            finally:
                conn.close()
        return row is not None

    @staticmethod
    def _strong_paper_key(value: object) -> Optional[str]:
        key = str(value or "").strip()
        return key if key.startswith(("doi:", "arxiv:", "provider:")) else None

    @classmethod
    def _add_library_links(
        cls, conn: sqlite3.Connection, conversations: List[Dict[str, Any]]
    ) -> None:
        """Attach explicit library relations with two owner-bounded batch reads."""
        ids = [row["id"] for row in conversations]
        placeholders = ",".join("?" for _ in ids)
        questions = conn.execute(
            f"""
            SELECT conversation_id, content
              FROM (
                    SELECT conversation_id, content,
                           ROW_NUMBER() OVER (
                               PARTITION BY conversation_id ORDER BY seq DESC
                           ) AS position
                      FROM turns
                     WHERE role = 'user' AND conversation_id IN ({placeholders})
                   )
             WHERE position = 1
            """,
            ids,
        ).fetchall()
        last_questions = {
            row["conversation_id"]: " ".join(str(row["content"] or "").split())[:160]
            for row in questions
        }

        blocks = conn.execute(
            f"""
            SELECT t.conversation_id, b.value AS block_json
              FROM turns t JOIN json_each(CASE WHEN json_valid(t.blocks_json)
                                             THEN t.blocks_json ELSE '[]' END) b
             WHERE t.conversation_id IN ({placeholders}) AND t.role = 'assistant'
               AND t.blocks_json <> '[]'
               AND (instr(t.blocks_json, '"bookmark_refs"') OR instr(t.blocks_json, '"review_started"')
                    OR instr(t.blocks_json, '"review_ref"')
                    OR instr(t.blocks_json, '"bookmark_id"'))
               AND CASE WHEN b.type = 'object' THEN json_extract(b.value, '$.type') END IN (
                   'bookmark_refs', 'review_started', 'review_ref', 'paper_pdf', 'pdf_highlights'
               )
             ORDER BY t.conversation_id, t.seq, CAST(b.key AS INTEGER)
            """,
            ids,
        ).fetchall()
        relations: Dict[str, Dict[str, Any]] = {
            conversation_id: {"bookmark_ids": [], "reviews": {}}
            for conversation_id in ids
        }

        def add_bookmark(relation: Dict[str, Any], value: object) -> Optional[str]:
            bookmark_id = str(value or "").strip()
            if bookmark_id and bookmark_id not in relation["bookmark_ids"]:
                relation["bookmark_ids"].append(bookmark_id)
            return bookmark_id or None

        def add_review(
            relation: Dict[str, Any], session: object, *,
            bookmark_id: object = None, paper_key: object = None,
        ) -> None:
            session_id = str(session or "").strip()
            if not session_id:
                return
            reviews = relation["reviews"]
            if session_id not in reviews:
                reviews[session_id] = {"session_id": session_id}
            review = reviews[session_id]
            bookmark = add_bookmark(relation, bookmark_id)
            if bookmark and "bookmark_id" not in review:
                review["bookmark_id"] = bookmark
            strong_key = cls._strong_paper_key(paper_key)
            if strong_key and "paper_key" not in review:
                review["paper_key"] = strong_key

        for row in blocks:
            block = json.loads(row["block_json"])
            relation = relations[row["conversation_id"]]
            block_type = block.get("type")
            if block_type == "bookmark_refs":
                for bookmark in block.get("bookmarks") or []:
                    if not isinstance(bookmark, dict):
                        continue
                    bookmark_id = add_bookmark(relation, bookmark.get("id"))
                    add_review(
                        relation, bookmark.get("session_id"), bookmark_id=bookmark_id,
                        paper_key=bookmark.get("paper_key"),
                    )
                continue
            bookmark_id = block.get("bookmark_id") if block.get("source") == "bookmark" else None
            if bookmark_id:
                add_bookmark(relation, bookmark_id)
            if block_type == "review_started":
                add_review(
                    relation, block.get("session_id"), bookmark_id=bookmark_id,
                    paper_key=block.get("paper_key"),
                )
            elif block_type == "review_ref":
                add_review(relation, block.get("session_id"))

        for conversation in conversations:
            relation = relations[conversation["id"]]
            conversation["last_question"] = last_questions.get(conversation["id"], "")
            conversation["bookmark_ids"] = relation["bookmark_ids"]
            conversation["review_links"] = list(relation["reviews"].values())

    def get_conversation(self, conversation_id: str, username: str, incarnation: str) -> Optional[Dict[str, Any]]:
        """Return the conversation with ordered turns, or None if not the caller's."""
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT * FROM conversations WHERE id = ? AND username = ? AND account_incarnation = ?",
                    (conversation_id, username, incarnation),
                ).fetchone()
                if row is None:
                    return None
                turns = conn.execute(
                    "SELECT * FROM turns WHERE conversation_id = ? ORDER BY seq", (conversation_id,)
                ).fetchall()
            finally:
                conn.close()
        conv = dict(row)
        conv["turns"] = [_turn_to_dict(t) for t in turns]
        return conv

    def append_turn(
        self,
        conversation_id: str,
        role: str,
        content: str,
        blocks: Optional[list] = None,
        intent: Optional[str] = None,
        status: str = "done",
        model: Optional[str] = None,
        latency_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Append a turn at the next ``seq`` and bump the conversation's ``updated_at``."""
        now = _now()
        turn = {
            "id": uuid4().hex,
            "conversation_id": conversation_id,
            "role": role,
            "content": content,
            "blocks_json": json.dumps(blocks or [], ensure_ascii=False),
            "intent": intent,
            "status": status,
            "model": model,
            "latency_ms": latency_ms,
            "created_at": now,
        }
        with self._lock:
            conn = self._connect()
            try:
                turn["seq"] = conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) + 1 FROM turns WHERE conversation_id = ?",
                    (conversation_id,),
                ).fetchone()[0]
                conn.execute(
                    "INSERT INTO turns (id, conversation_id, seq, role, content, blocks_json, intent,"
                    " status, model, latency_ms, created_at) VALUES (:id, :conversation_id, :seq,"
                    " :role, :content, :blocks_json, :intent, :status, :model, :latency_ms, :created_at)",
                    turn,
                )
                conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conversation_id)
                )
                conn.commit()
            finally:
                conn.close()
        turn["blocks"] = json.loads(turn.pop("blocks_json"))
        return turn

    def finish_turn(
        self,
        turn_id: str,
        content: str,
        blocks: list,
        intent: Optional[str],
        status: str,
        model: Optional[str],
        latency_ms: Optional[int],
        *,
        answer_context: Optional[dict] = None,
    ) -> None:
        """Atomically save the displayed content and its conversation-local references."""
        if answer_context:
            blocks = [*blocks, {"type": "_answer_context", "state": answer_context}]
        now = _now()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    "UPDATE turns SET content = ?, blocks_json = ?, intent = ?, status = ?,"
                    " model = ?, latency_ms = ? WHERE id = ?",
                    (content, json.dumps(blocks, ensure_ascii=False), intent, status, model, latency_ms, turn_id),
                )
                conn.execute(
                    "UPDATE conversations SET updated_at = ?"
                    " WHERE id = (SELECT conversation_id FROM turns WHERE id = ?)",
                    (now, turn_id),
                )
                conn.commit()
            finally:
                conn.close()

    def set_title(self, conversation_id: str, title: str) -> bool:
        """Apply the router's title; False when the user has already named the conversation."""
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "UPDATE conversations SET title = ? WHERE id = ?"
                    " AND id NOT IN (SELECT conversation_id FROM named_conversations)",
                    (title, conversation_id),
                )
                conn.commit()
            finally:
                conn.close()
        return cur.rowcount > 0

    def rename(self, conversation_id: str, title: str, username: str, incarnation: str) -> bool:
        """Set the caller's own title for good; False when not theirs. Leaves ``updated_at`` (the list order) alone."""
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "UPDATE conversations SET title = ? WHERE id = ? AND username = ? AND account_incarnation = ?",
                    (title, conversation_id, username, incarnation),
                )
                if cur.rowcount:
                    conn.execute("INSERT OR IGNORE INTO named_conversations VALUES (?)", (conversation_id,))
                conn.commit()
            finally:
                conn.close()
        return cur.rowcount > 0

    def delete(self, conversation_id: str, username: str, incarnation: str) -> bool:
        """Permanently delete the caller's conversation and, by cascade, its turns."""
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "DELETE FROM conversations WHERE id = ? AND username = ? AND account_incarnation = ?",
                    (conversation_id, username, incarnation),
                )
                conn.commit()
            finally:
                conn.close()
        return cur.rowcount > 0

    def archive(self, conversation_id: str, username: str, incarnation: str) -> bool:
        """Hide a conversation from listings; False when not the caller's."""
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "UPDATE conversations SET archived = 1"
                    " WHERE id = ? AND username = ? AND account_incarnation = ?",
                    (conversation_id, username, incarnation),
                )
                conn.commit()
            finally:
                conn.close()
        return cur.rowcount > 0

    # ── Admin aggregates: counts, timestamps and enum values only; never content, title or blocks ──

    def _read(self, sql: str, params: Any = ()) -> List[sqlite3.Row]:
        with self._lock:
            conn = self._connect()
            try:
                return conn.execute(sql, params).fetchall()
            finally:
                conn.close()

    def admin_turn_stats(self, since: str) -> Dict[str, Any]:
        """Aggregates only: totals, outcome×intent counts, done-turn latencies by intent, KST daily rows.

        Never returns content, title or blocks (content is only compared to CANCELLED_TEXT in SQL).
        """
        params = {"since": since, "cancel_text": CANCELLED_TEXT}
        totals = self._read(
            """
            SELECT (SELECT COUNT(*) FROM conversations WHERE created_at >= :since) AS conversations,
                   (SELECT COUNT(*) FROM turns WHERE role = 'user' AND created_at >= :since) AS user_turns,
                   (SELECT COUNT(DISTINCT c.username || '|' || c.account_incarnation)
                      FROM turns t JOIN conversations c ON c.id = t.conversation_id
                     WHERE t.role = 'user' AND t.created_at >= :since) AS active_users
            """,
            params,
        )[0]
        outcomes = self._read(
            f"""
            SELECT t.intent AS intent, {_OUTCOME_SQL} AS outcome, COUNT(*) AS n
              FROM turns t WHERE t.role = 'assistant' AND t.created_at >= :since
             GROUP BY 1, 2
            """,
            params,
        )
        latencies = self._read(
            """
            SELECT intent, latency_ms FROM turns
             WHERE role = 'assistant' AND status = 'done' AND latency_ms IS NOT NULL
               AND intent IS NOT NULL AND created_at >= :since
            """,
            params,
        )
        daily = self._read(
            f"""
            SELECT date(t.created_at, '+9 hours') AS date,
                   COUNT(DISTINCT CASE WHEN t.role = 'user' THEN t.conversation_id END) AS conversations,
                   SUM(t.role = 'user') AS user_turns,
                   COUNT(DISTINCT CASE WHEN t.role = 'user'
                                       THEN c.username || '|' || c.account_incarnation END) AS active_users,
                   SUM(t.role = 'assistant' AND {_OUTCOME_SQL} IN ('failed', 'interrupted')) AS failed
              FROM turns t JOIN conversations c ON c.id = t.conversation_id
             WHERE t.created_at >= :since
             GROUP BY 1
            """,
            params,
        )
        return {
            "conversations": totals["conversations"],
            "user_turns": totals["user_turns"],
            "active_users": totals["active_users"],
            "outcomes": [(r["intent"], r["outcome"], r["n"]) for r in outcomes],
            "latencies": [(r["intent"], r["latency_ms"]) for r in latencies],
            "daily": [dict(r) for r in daily],
        }

    def review_starts_since(self, since: str) -> List[Dict[str, Optional[str]]]:
        """[{session_id, mode}] from review_started blocks of assistant turns created since *since*."""
        rows = self._read(
            """
            SELECT json_extract(b.value, '$.session_id') AS session_id, json_extract(b.value, '$.mode') AS mode
              FROM turns t, json_each(t.blocks_json) b
             WHERE t.role = 'assistant' AND t.created_at >= ?
               AND json_extract(b.value, '$.type') = 'review_started'
            """,
            (since,),
        )
        return [dict(r) for r in rows]

    def _comparison_evidence_since(self, since: str) -> Dict[str, Any]:
        # A read-only WAL snapshot keeps the per-answer citation scan off the write lock.
        conn = self._connect()
        try:
            conn.create_aggregate("comparison_evidence", 3, _ComparisonEvidence)
            result = conn.execute(
                """
                SELECT comparison_evidence(intent, blocks_json, CASE WHEN intent != 'answer' THEN content END)
                  FROM turns
                 WHERE created_at >= ? AND role = 'assistant' AND status = 'done'
                   AND intent IN ('answer', 'answer_from_bookmarks', 'answer_from_review', 'answer_from_document')
                   AND instr(blocks_json, '"evidence_scope"') > 0
                """,
                (since,),
            ).fetchone()[0]
            return json.loads(result or _ComparisonEvidence().finalize())
        finally:
            conn.close()

    def research_quality_since(self, since: str) -> Dict[str, Any]:
        """Privacy-safe continuity counters from structured turn blocks.

        IDs are compared inside SQLite and never leave this method. These
        aggregates prove identity continuity, not the meaning of model prose.
        """
        source_rows = self._read(
            """
            WITH refs AS (
              SELECT u.conversation_id, u.seq,
                     json_extract(ref.value, '$.kind') AS kind,
                     json_extract(ref.value, '$.id') AS ref_id,
                     (SELECT a.id FROM turns a
                       WHERE a.conversation_id = u.conversation_id
                         AND a.role = 'assistant' AND a.seq > u.seq
                         AND NOT EXISTS (
                           SELECT 1 FROM turns n WHERE n.conversation_id = u.conversation_id
                             AND n.role = 'user' AND n.seq > u.seq AND n.seq < a.seq
                         )
                       ORDER BY a.seq DESC LIMIT 1) AS assistant_id
                FROM turns u,
                     json_each(CASE WHEN json_valid(u.blocks_json)
                                    THEN u.blocks_json ELSE '[]' END) ref
               WHERE u.role = 'user' AND u.created_at >= :since
                 AND ref.type = 'object'
                 AND json_extract(ref.value, '$.type') = 'research_ref'
                 AND json_extract(ref.value, '$.kind') IN ('bookmark', 'review')
                 AND length(trim(COALESCE(json_extract(ref.value, '$.id'), ''))) > 0
            ), checked AS (
              SELECT r.kind, a.status,
                     CASE WHEN r.kind = 'review' THEN EXISTS (
                       SELECT 1 FROM json_each(CASE WHEN json_valid(a.blocks_json)
                                                   THEN a.blocks_json ELSE '[]' END) b
                        WHERE b.type = 'object'
                          AND json_extract(b.value, '$.type') = 'review_ref'
                          AND json_extract(b.value, '$.session_id') = r.ref_id
                     ) ELSE EXISTS (
                       SELECT 1
                         FROM json_each(CASE WHEN json_valid(a.blocks_json)
                                            THEN a.blocks_json ELSE '[]' END) b,
                              json_each(CASE WHEN b.type = 'object'
                                                  AND json_type(b.value, '$.bookmarks') = 'array'
                                THEN json_extract(b.value, '$.bookmarks') ELSE '[]' END) bm
                        WHERE b.type = 'object'
                          AND bm.type = 'object'
                          AND json_extract(b.value, '$.type') = 'bookmark_refs'
                          AND json_extract(bm.value, '$.id') = r.ref_id
                     ) END AS exact_match
                FROM refs r LEFT JOIN turns a ON a.id = r.assistant_id
            )
            SELECT kind, COUNT(*) AS requests,
                   SUM(status = 'done') AS completed_answers,
                   SUM(status = 'done' AND exact_match) AS exact_matches
              FROM checked GROUP BY kind ORDER BY kind
            """,
            {"since": since},
        )
        source = {
            "requests": 0, "completed_answers": 0, "exact_matches": 0,
            "by_kind": {kind: {"requests": 0, "exact_matches": 0}
                        for kind in ("bookmark", "review")},
        }
        for row in source_rows:
            kind = row["kind"]
            requests = int(row["requests"] or 0)
            matched = int(row["exact_matches"] or 0)
            source["requests"] += requests
            source["completed_answers"] += int(row["completed_answers"] or 0)
            source["exact_matches"] += matched
            source["by_kind"][kind] = {"requests": requests, "exact_matches": matched}
        source["unresolved"] = source["requests"] - source["exact_matches"]
        source["exact_match_ratio"] = (
            round(source["exact_matches"] / source["requests"], 3)
            if source["requests"] else None
        )

        fit = self._read(
            """
            WITH fit_searches AS (
              SELECT t.conversation_id, t.seq, b.value AS block_json
                FROM turns t,
                     json_each(CASE WHEN json_valid(t.blocks_json)
                                    THEN t.blocks_json ELSE '[]' END) b
               WHERE t.role = 'assistant' AND t.status = 'done'
                 AND t.created_at >= :since
                 AND b.type = 'object'
                 AND json_extract(b.value, '$.type') = 'search_results'
                 AND json_type(b.value, '$.fit_verdicts') = 'object'
                 AND json_type(b.value, '$.summary_paper_indices') = 'array'
            )
            SELECT COUNT(*) AS searches,
                   COALESCE(SUM(json_array_length(block_json, '$.summary_paper_indices')), 0) AS selected_papers,
                   COALESCE(SUM((SELECT COUNT(*) FROM json_each(s.block_json, '$.summary_paper_indices') chosen
                     JOIN json_each(s.block_json, '$.fit_verdicts') verdict
                       ON CAST(verdict.key AS INTEGER) = CAST(chosen.value AS INTEGER)
                    WHERE verdict.value = 'yes')), 0) AS selected_yes,
                   COALESCE(SUM((SELECT COUNT(*) FROM json_each(s.block_json, '$.summary_paper_indices') chosen
                     JOIN json_each(s.block_json, '$.fit_verdicts') verdict
                       ON CAST(verdict.key AS INTEGER) = CAST(chosen.value AS INTEGER)
                    WHERE verdict.value = 'partial')), 0) AS selected_partial,
                   COALESCE(SUM((SELECT COUNT(*) FROM json_each(s.block_json, '$.summary_paper_indices') chosen
                     JOIN json_each(s.block_json, '$.fit_verdicts') verdict
                       ON CAST(verdict.key AS INTEGER) = CAST(chosen.value AS INTEGER)
                    WHERE verdict.value = 'no')), 0) AS selected_no,
                   COALESCE(SUM(EXISTS (
                     SELECT 1 FROM turns a WHERE a.conversation_id = s.conversation_id
                       AND a.role = 'assistant' AND a.seq > s.seq
                       AND a.seq = (SELECT MIN(n.seq) FROM turns n
                         WHERE n.conversation_id = s.conversation_id
                           AND n.role = 'assistant' AND n.seq > s.seq)
                       AND a.status = 'done' AND a.intent = 'answer'
                   )), 0) AS followup_answers
              FROM fit_searches s
            """,
            {"since": since},
        )[0]
        qualified = {key: int(fit[key] or 0) for key in (
            "searches", "selected_papers", "selected_yes", "selected_partial",
            "selected_no", "followup_answers",
        )}
        supported = qualified["selected_yes"] + qualified["selected_partial"]
        qualified["selection_supported_ratio"] = (
            round(supported / qualified["selected_papers"], 3)
            if qualified["selected_papers"] else None
        )
        return {"source_continuity": source, "qualified_searches": qualified,
                "comparison_evidence": self._comparison_evidence_since(since)}

    def project_counts_by_owner(self) -> Dict[Tuple[str, str], int]:
        """Current research-project count per account incarnation."""
        rows = self._read(
            """SELECT username, account_incarnation, COUNT(*) AS n
                 FROM research_projects GROUP BY username, account_incarnation"""
        )
        return {(row["username"], row["account_incarnation"]): row["n"] for row in rows}

    def active_workspaces_by_owner(self, start: str, end: str) -> Dict[Tuple[str, str], int]:
        """One count per retained project with evidence activity in this trailing window."""
        rows = self._read(
            """SELECT p.username, p.account_incarnation, COUNT(*) AS n
               FROM project_workspaces w JOIN research_projects p ON p.id=w.project_id
               WHERE julianday(json_extract(w.document, '$.evidence_saved_at'))
                     BETWEEN julianday(?) AND julianday(?)
               GROUP BY p.username, p.account_incarnation""", (start, end)
        )
        return {(r["username"], r["account_incarnation"]): r["n"] for r in rows}

    def user_activity_days(self, until: str) -> List[Dict[str, Any]]:
        """Retained user-message activity per owner/KST day, without message text.

        Read history before the window too: otherwise existing users would be
        mistaken for newly activated accounts when the window changes.
        """
        rows = self._read(
            """
            SELECT c.username, c.account_incarnation,
                   date(t.created_at, '+9 hours') AS date,
                   MIN(julianday(t.created_at)) AS first_jd,
                   COUNT(*) AS messages
              FROM turns t JOIN conversations c ON c.id = t.conversation_id
             WHERE t.role = 'user' AND julianday(t.created_at) <= julianday(?)
             GROUP BY c.username, c.account_incarnation, date(t.created_at, '+9 hours')
            """,
            (until,),
        )
        return [dict(row) for row in rows]

    def first_conversation_by_owner(self) -> Dict[Tuple[str, str], str]:
        """(username, incarnation) -> MIN(created_at)."""
        rows = self._read(
            "SELECT username, account_incarnation, MIN(created_at) FROM conversations GROUP BY 1, 2"
        )
        return {(r[0], r[1]): r[2] for r in rows}

    def counts_by_owner(self) -> Dict[Tuple[str, str], Tuple[int, str]]:
        """(username, incarnation) -> (conversation_count, MAX(updated_at)); archived included."""
        rows = self._read(
            "SELECT username, account_incarnation, COUNT(*), MAX(updated_at) FROM conversations GROUP BY 1, 2"
        )
        return {(r[0], r[1]): (r[2], r[3]) for r in rows}

    def list_projects(self, username: str, incarnation: str) -> List[Dict[str, Any]]:
        rows = self._read(
            """SELECT id, document, revision, updated_at FROM research_projects
               WHERE username=? AND account_incarnation=? ORDER BY updated_at DESC, id""",
            (username, incarnation),
        )
        return [
            {**json.loads(r["document"]), "id": r["id"], "revision": r["revision"], "updated_at": r["updated_at"]}
            for r in rows
        ]

    def read_workspace(self, project_id: str, username: str, incarnation: str) -> Optional[dict]:
        rows = self._read(
            """SELECT p.document AS project, p.revision AS project_revision,
                      w.document, COALESCE(w.revision, 0) AS revision
               FROM research_projects p LEFT JOIN project_workspaces w ON p.id = w.project_id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=?""",
            (project_id, username, incarnation),
        )
        if not rows:
            return None
        row = rows[0]
        return {
            "entries": json.loads(row["project"])["entries"],
            "project_revision": row["project_revision"],
            "revision": row["revision"],
            "data": json.loads(row["document"] or "{}"),
        }

    def list_proposals(self, project_id: str, username: str, incarnation: str) -> list[dict]:
        rows = self._read(
            """SELECT a.id,a.kind,a.status,a.revision,a.created_at,a.details
               FROM research_proposals a JOIN research_projects p ON p.id=a.project_id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=?
               ORDER BY a.created_at DESC, a.rowid DESC""",
            (project_id, username, incarnation),
        )
        return [{**row, "details": json.loads(row["details"])} for row in rows]

    def create_proposal(self, project_id: str, username: str, incarnation: str,
                        project_revision: int, revision: int, kind: str, details: dict, *,
                        replay_ids: Optional[list[str]] = None) -> Optional[dict]:
        """Stage a proposal without changing the editable notebook or its revision."""
        payload = json.dumps(details, ensure_ascii=False, sort_keys=True)
        with self._lock:
            conn = self._connect()
            try:
                with conn:
                    conn.execute("BEGIN IMMEDIATE")
                    current = conn.execute(
                        """SELECT 1 FROM research_projects p LEFT JOIN project_workspaces w ON w.project_id=p.id
                           WHERE p.id=? AND p.username=? AND p.account_incarnation=?
                           AND p.revision=? AND COALESCE(w.revision,0)=?""",
                        (project_id, username, incarnation, project_revision, revision),
                    ).fetchone()
                    if current is None:
                        return None
                    if replay_ids:
                        register_replay(conn, project_id, replay_ids)
                    pending = conn.execute(
                        """SELECT id,created_at FROM research_proposals WHERE project_id=? AND project_revision=?
                           AND revision=? AND kind=? AND status='pending' AND details=?""",
                        (project_id, project_revision, revision, kind, payload),
                    ).fetchone()
                    if pending:
                        proposal_id, created = pending
                    else:
                        count = conn.execute(
                            "SELECT COUNT(*) FROM research_proposals WHERE project_id=? AND status='pending'",
                            (project_id,),
                        ).fetchone()[0]
                        if count >= 20:
                            raise ValueError("검토 대기 중인 제안 20건 중 사용하지 않을 제안을 먼저 반려하세요.")
                        proposal_id, created = uuid4().hex, _now()
                        conn.execute(
                            """INSERT INTO research_proposals
                               (id,project_id,project_revision,revision,kind,status,created_at,details)
                               VALUES (?,?,?,?,?,'pending',?,?)""",
                            (proposal_id, project_id, project_revision, revision, kind, created, payload),
                        )
                    return {"id": proposal_id, "revision": revision, "created_at": created,
                            "kind": kind, "status": "pending", "details": details}
            finally:
                conn.close()

    def reject_proposal(self, project_id: str, username: str, incarnation: str, proposal_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                with conn:
                    changed = conn.execute(
                        """UPDATE research_proposals SET status='rejected'
                           WHERE id=? AND project_id=? AND status='pending' AND EXISTS
                           (SELECT 1 FROM research_projects WHERE id=? AND username=? AND account_incarnation=?)""",
                        (proposal_id, project_id, project_id, username, incarnation),
                    )
                    if not changed.rowcount:
                        return False
                    conn.execute(
                        """DELETE FROM research_proposals WHERE id IN (
                             SELECT id FROM research_proposals WHERE project_id=? AND status='rejected'
                             ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET 20)""",
                        (project_id,),
                    )
                    return True
            finally:
                conn.close()

    def write_workspace(
        self, project_id: str, username: str, incarnation: str, project_revision: int,
        revision: int, data: dict, *, approval_id: Optional[str] = None,
    ) -> bool:
        """Check both linked-source membership and notebook revision in one transaction."""
        payload = json.dumps(data, ensure_ascii=False)
        with self._lock:
            conn = self._connect()
            try:
                with conn:
                    conn.execute("BEGIN IMMEDIATE")
                    owner = conn.execute(
                        """SELECT 1 FROM research_projects WHERE id=? AND username=?
                           AND account_incarnation=? AND revision=?""",
                        (project_id, username, incarnation, project_revision),
                    ).fetchone()
                    if owner is None:
                        return False
                    if revision == 0:
                        result = conn.execute(
                            """INSERT INTO project_workspaces (project_id, document, revision)
                               VALUES (?, ?, 1) ON CONFLICT(project_id) DO NOTHING""",
                            (project_id, payload),
                        )
                    else:
                        result = conn.execute(
                            """UPDATE project_workspaces SET document=?, revision=revision+1
                               WHERE project_id=? AND revision=?""",
                            (payload, project_id, revision),
                        )
                    if result.rowcount == 1 and approval_id is not None:
                        applied = conn.execute(
                            """UPDATE research_proposals SET status='approved'
                               WHERE project_id=? AND id=? AND project_revision=? AND revision=? AND status='pending'""",
                            (project_id, approval_id, project_revision, revision),
                        )
                        if not applied.rowcount:
                            conn.rollback()
                            return False
                    return result.rowcount == 1
            finally:
                conn.close()

    def write_project(
        self, username: str, incarnation: str, document: Dict[str, Any],
        project_id: Optional[str] = None, revision: int = 0,
    ) -> Optional[Dict[str, Any]]:
        now = _now()
        payload = json.dumps(document, ensure_ascii=False)
        with self._lock:
            conn = self._connect()
            try:
                if project_id is None:
                    project_id = uuid4().hex
                    conn.execute(
                        """INSERT INTO research_projects
                           (id, username, account_incarnation, document, revision, updated_at)
                           VALUES (?, ?, ?, ?, 1, ?)""",
                        (project_id, username, incarnation, payload, now),
                    )
                else:
                    changed = conn.execute(
                        """UPDATE research_projects SET document=?, revision=revision+1, updated_at=?
                           WHERE id=? AND username=? AND account_incarnation=? AND revision=?""",
                        (payload, now, project_id, username, incarnation, revision),
                    ).rowcount
                    if not changed:
                        return None
                conn.commit()
            finally:
                conn.close()
        return {**document, "id": project_id, "revision": revision + 1, "updated_at": now}

    def remove_project(self, username: str, incarnation: str, project_id: str, revision: int) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                changed = conn.execute(
                    """DELETE FROM research_projects
                       WHERE id=? AND username=? AND account_incarnation=? AND revision=?""",
                    (project_id, username, incarnation, revision),
                ).rowcount
                conn.commit()
                return bool(changed)
            finally:
                conn.close()

    # ── Documents: page texts of a user's own PDF ──

    def add_document(
        self, username: str, incarnation: str, title: str, pages: List[str], page_count: int,
        *, max_documents: int,
    ) -> Optional[Dict[str, Any]]:
        """Store the page texts; None when the account already keeps *max_documents*."""
        self.purge_documents()
        now = _now()
        doc = {
            "id": uuid4().hex, "title": title, "page_count": page_count,
            "char_count": sum(map(len, pages)), "created_at": now, "last_used_at": now,
        }
        with self._lock:
            conn = self._connect()
            try:
                stored = conn.execute(
                    "SELECT COUNT(*) FROM documents WHERE username = ? AND account_incarnation = ?",
                    (username, incarnation),
                ).fetchone()[0]
                if stored >= max_documents:
                    return None
                conn.execute(
                    "INSERT INTO documents (id, username, account_incarnation, title, pages_json, page_count,"
                    " char_count, created_at, last_used_at) VALUES (:id, :username, :incarnation, :title,"
                    " :pages, :page_count, :char_count, :created_at, :last_used_at)",
                    {**doc, "username": username, "incarnation": incarnation,
                     "pages": json.dumps(pages, ensure_ascii=False)},
                )
                conn.commit()
            finally:
                conn.close()
        return doc

    def use_document(self, document_id: str, username: str, incarnation: str) -> Optional[Dict[str, Any]]:
        """The caller's unexpired document with its ``pages``; restarts its retention period."""
        owner = (document_id, username, incarnation, _document_cutoff())
        where = "id = ? AND username = ? AND account_incarnation = ? AND last_used_at >= ?"
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    f"SELECT id, title, pages_json, page_count FROM documents WHERE {where}", owner
                ).fetchone()
                if row is None:
                    return None
                conn.execute(f"UPDATE documents SET last_used_at = ? WHERE {where}", (_now(), *owner))
                conn.commit()
            finally:
                conn.close()
        doc = dict(row)
        doc["pages"] = json.loads(doc.pop("pages_json"))
        return doc

    def list_documents(self, username: str, incarnation: str) -> List[Dict[str, Any]]:
        """The caller's unexpired documents without their text, last used first."""
        return [dict(row) for row in self._read(
            """SELECT id, title, page_count, char_count, created_at, last_used_at FROM documents
                WHERE username = ? AND account_incarnation = ? AND last_used_at >= ?
                ORDER BY last_used_at DESC, id""",
            (username, incarnation, _document_cutoff()),
        )]

    def _delete_documents(self, where: str, params: Tuple[Any, ...]) -> int:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(f"DELETE FROM documents WHERE {where}", params)
                conn.commit()
            finally:
                conn.close()
        return cur.rowcount

    def delete_document(self, document_id: str, username: str, incarnation: str) -> bool:
        return self._delete_documents(
            "id = ? AND username = ? AND account_incarnation = ?", (document_id, username, incarnation)
        ) > 0

    def purge_documents(self) -> int:
        """Delete every account's expired documents; returns the count."""
        return self._delete_documents("last_used_at < ?", (_document_cutoff(),))

    def delete_by_username(self, username: str) -> int:
        """Delete every conversation (all incarnations) of *username*; returns the count."""
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM research_projects WHERE username = ?", (username,))
                conn.execute("DELETE FROM documents WHERE username = ?", (username,))
                cur = conn.execute("DELETE FROM conversations WHERE username = ?", (username,))
                conn.commit()
            finally:
                conn.close()
        return cur.rowcount
