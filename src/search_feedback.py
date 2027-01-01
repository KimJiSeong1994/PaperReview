"""First-party, opt-in graph follow-up measurements. Never store queries or paper identifiers."""

import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

POLICY = "graph-local-v2"
WINDOW = 30 * 86400
EDIT_TTL = 120
# asyncio.to_thread propagates this budget. A task whose caller already timed
# out must not start a transaction after waiting for the account authority.
_deadline = ContextVar("graph_feedback_deadline", default=float("inf"))
RELATIONS = {"similar", "citing", "references", "kci_citing", "kci_references"}
REASONS = {
    "weak",
    "exact",
    "empty",
    "both",
    "related",
    "citing",
    "references",
    "comparison",
    "recent",
    "sufficient",
}
STOPS = {
    "sufficient",
    "candidates_found",
    "no_progress",
    "unresolved_seed",
    "action_limit",
    "index_unavailable",
    "exhausted",
    "empty",
    "exact",
    "deadline",
    "cancelled",
    "failed",
}


def feedback_path():
    return Path(
        os.getenv("GRAPH_LEARNING_DB_PATH")
        or Path(os.getenv("DATA_DIR", "data")) / "graph_learning.db"
    )


def available():
    return os.getenv("JH_GRAPH_LEARNING", "1") == "1"


def index_stamp():
    """Best-effort deployment lineage, not a content digest and never a path."""
    kci = os.getenv("KCI_DB_PATH") or "data/kci.db"
    stamps = []
    for path in (
        Path("data/graph/paper_graph.pkl"),
        Path(kci),
        Path(kci + ".cites.db"),
    ):
        try:
            stat = path.stat()
            stamps.append(f"{stat.st_mtime_ns}-{stat.st_size}")
        except OSError:
            stamps.append("missing")
    return "/".join(stamps)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS consent(
 owner TEXT PRIMARY KEY, grant_id TEXT NOT NULL UNIQUE, cohort INTEGER NOT NULL, since INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS edits(
 owner TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, issued INTEGER NOT NULL, grant_id TEXT
);
CREATE INDEX IF NOT EXISTS edit_time ON edits(issued);
CREATE TABLE IF NOT EXISTS attempts(
 id TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES consent(grant_id) ON DELETE CASCADE,
 search_id TEXT NOT NULL, started INTEGER NOT NULL, surface TEXT NOT NULL, cache_hit INTEGER,
 policy TEXT NOT NULL, snapshot TEXT NOT NULL, preference TEXT, reason TEXT,
 stop TEXT NOT NULL DEFAULT 'pending', steps TEXT, elapsed_ms INTEGER,
 retained INTEGER, expanded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS attempt_owner ON attempts(grant_id,started);
CREATE INDEX IF NOT EXISTS attempt_time ON attempts(started);
CREATE TABLE IF NOT EXISTS candidates(
 attempt TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE, slot INTEGER NOT NULL,
 relation TEXT NOT NULL, position INTEGER, viewed INTEGER NOT NULL DEFAULT 0,
 opened INTEGER NOT NULL DEFAULT 0, rating INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(attempt,slot)
);
"""


class StaleFeedback(ValueError):
    pass


@contextmanager
def budget(seconds):
    token = _deadline.set(time.monotonic() + seconds)
    try:
        yield
    finally:
        _deadline.reset(token)


def _remaining():
    seconds = _deadline.get() - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("Feedback budget exhausted")
    return seconds


def _present(path):
    # Path.exists() can hide permissions errors. A failed erase must keep the
    # account in cleanup_pending so the same generation can be retried.
    try:
        path.stat()
    except FileNotFoundError:
        return False
    return True


@contextmanager
def ledger(path=None):
    path = feedback_path() if path is None else Path(path)
    _remaining()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=min(0.35, _remaining()))
    try:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript(_SCHEMA)
        # Commit expiration separately so a rejected stale event cannot undo it.
        with conn:
            now = int(time.time())
            conn.execute("DELETE FROM edits WHERE issued <= ?", (now - EDIT_TTL,))
            conn.execute("DELETE FROM attempts WHERE started <= ?", (now - WINDOW,))
            _remaining()
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            _remaining()
            yield conn
            _remaining()
    finally:
        conn.close()


def _erase(db, owner):
    db.execute("DELETE FROM edits WHERE owner=?", (owner,))
    db.execute("DELETE FROM consent WHERE owner=?", (owner,))


def erase(owner, path=None):
    path = feedback_path() if path is None else Path(path)
    if _present(path):
        with ledger(path) as db:
            _erase(db, owner)


def _grant(db, owner):
    row = db.execute("SELECT grant_id FROM consent WHERE owner=?", (owner,)).fetchone()
    return row[0] if row else None


def prepare(owner):
    """Only the most recent edit for this account generation can commit."""
    with ledger() as db:
        edit = secrets.token_hex(16)
        grant = _grant(db, owner)
        db.execute(
            """INSERT INTO edits(owner,token,issued,grant_id) VALUES(?,?,?,?)
            ON CONFLICT(owner) DO UPDATE SET token=excluded.token, issued=excluded.issued,
            grant_id=excluded.grant_id""",
            (owner, edit, int(time.time()), grant),
        )
        return {"edit": edit, "grant": grant}


def preference(db, grant):
    # One signed vote per search and relation, even after retries and multiple link opens.
    # Restrict adaptation to three net positive independent searches with a unique winner.
    leaders = db.execute(
        """
      WITH votes AS (
        SELECT a.search_id,c.relation,
               CASE WHEN sum(c.rating)>0 THEN 1 WHEN sum(c.rating)<0 THEN -1 ELSE 0 END AS score
        FROM attempts a JOIN candidates c ON a.id=c.attempt
        WHERE a.grant_id=? AND c.rating != 0 AND a.reason IN ('weak','related')
        GROUP BY a.search_id,c.relation
      )
      SELECT relation,sum(score) AS net FROM votes GROUP BY relation
      HAVING sum(score)>=3 ORDER BY net DESC LIMIT 2
    """,
        (grant,),
    ).fetchall()
    if leaders and (len(leaders) == 1 or leaders[0]["net"] > leaders[1]["net"]):
        return leaders[0]["relation"]
    return None


def settings(owner, enable=None, edit=None):
    empty = {"grant": None, "preferred": None, "votes": 0}
    if not _present(feedback_path()):
        if enable is not None:
            raise StaleFeedback()
        return empty
    with ledger() as db:
        if enable is not None:
            now = int(time.time())
            consumed = db.execute(
                """DELETE FROM edits WHERE owner=? AND token=? AND issued>? AND issued<=?
                AND grant_id IS (SELECT grant_id FROM consent WHERE owner=?)""",
                (owner, edit, now - EDIT_TTL, now, owner),
            )
            if not consumed.rowcount:
                raise StaleFeedback()
            if not enable:
                _erase(db, owner)
                return empty
            db.execute(
                "INSERT INTO consent VALUES(?,?,?,?) ON CONFLICT(owner) DO NOTHING",
                (owner, secrets.token_hex(16), secrets.randbelow(2), now),
            )
        grant = _grant(db, owner)
        if not grant:
            return empty
        n = db.execute(
            """SELECT count(DISTINCT a.search_id) FROM attempts a JOIN candidates c
                         ON a.id=c.attempt WHERE a.grant_id=? AND c.rating != 0""",
            (grant,),
        ).fetchone()[0]
        return {"grant": grant, "preferred": preference(db, grant), "votes": n}


def begin(owner, context):
    if not _present(feedback_path()):
        return None
    with ledger() as db:
        if not db.execute(
            "SELECT 1 FROM consent WHERE owner=? AND grant_id=?", (owner, context.grant)
        ).fetchone():
            return None
        pick = preference(db, context.grant)
        attempt = secrets.token_hex(16)
        db.execute(
            """INSERT INTO attempts
                   (id,grant_id,search_id,started,surface,cache_hit,policy,snapshot,preference)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                attempt,
                context.grant,
                context.search_id,
                int(time.time()),
                context.surface,
                context.cache_hit,
                POLICY,
                index_stamp(),
                pick,
            ),
        )
        return attempt, pick


def complete(owner, attempt, result, elapsed_ms):
    if not _present(feedback_path()):
        return False
    reason, stop = result.get("reason"), result.get("stop_reason")
    actions = [
        s["action"] for s in result.get("steps", [])[:3] if s["action"] in RELATIONS
    ]
    with ledger() as db:
        updated = db.execute(
            """UPDATE attempts SET reason=?, stop=?, steps=?, elapsed_ms=?
            WHERE id=? AND stop='pending' AND grant_id IN (SELECT grant_id FROM consent WHERE owner=?)""",
            (
                reason if reason in REASONS else None,
                stop if stop in STOPS else "other",
                ",".join(actions),
                elapsed_ms,
                attempt,
                owner,
            ),
        )
        if not updated.rowcount:
            return False
        for slot, paper in enumerate(result.get("additions", [])[:6], 1):
            if paper["via"] in RELATIONS:
                db.execute(
                    "INSERT INTO candidates (attempt,slot,relation) VALUES(?,?,?)",
                    (attempt, slot, paper["via"]),
                )
        return True


def observe(owner, event):
    if not _present(feedback_path()):
        raise StaleFeedback()
    with ledger() as db:
        row = db.execute(
            """SELECT a.grant_id FROM attempts a JOIN consent s ON s.grant_id=a.grant_id
            WHERE a.id=? AND s.owner=? AND a.stop NOT IN ('pending','cancelled','failed','deadline')""",
            (event.attempt, owner),
        ).fetchone()
        if row is None:
            raise StaleFeedback()
        if event.kind in {"retained", "expanded"}:
            slots = [
                x[0]
                for x in db.execute(
                    "SELECT slot FROM candidates WHERE attempt=?", (event.attempt,)
                )
            ]
            if not set(event.slots).issubset(slots):
                raise StaleFeedback()
            db.execute(
                "UPDATE attempts SET retained=?, expanded=max(expanded,?) WHERE id=?",
                (len(event.slots), int(event.kind == "expanded"), event.attempt),
            )
            db.execute(
                "UPDATE candidates SET position=NULL WHERE attempt=?", (event.attempt,)
            )
            db.executemany(
                "UPDATE candidates SET position=? WHERE attempt=? AND slot=?",
                [(i, event.attempt, slot) for i, slot in enumerate(event.slots, 1)],
            )
        else:
            # A deliberate interaction proves visibility even before the dwell timer fires.
            delta = {
                "viewed": "viewed=1",
                "opened": "opened=1,viewed=1",
                "helpful": "rating=1,viewed=1",
                "irrelevant": "rating=-1,viewed=1",
                "clear": "rating=0",
            }[event.kind]
            updated = db.execute(
                f"""UPDATE candidates SET {delta} WHERE attempt=? AND slot=?
                AND position IS NOT NULL AND EXISTS(SELECT 1 FROM attempts WHERE id=? AND expanded=1)""",
                (event.attempt, event.slot, event.attempt),
            )
            if not updated.rowcount:
                raise StaleFeedback()
        return {"preferred": preference(db, row[0])}
