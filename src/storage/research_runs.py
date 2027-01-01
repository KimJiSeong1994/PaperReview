"""Project-owned offline runs. One bounded local scoring step per SQLite transaction."""
from __future__ import annotations

from contextlib import closing, contextmanager
from datetime import datetime, timezone
import hashlib
import json
from uuid import uuid4

SCHEMA = """
CREATE TABLE IF NOT EXISTS research_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    project_revision INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires REAL NOT NULL,
    details TEXT NOT NULL,
    exploration TEXT,
    confirmation TEXT,
    sample_keys TEXT
);
CREATE INDEX IF NOT EXISTS idx_research_runs_queue ON research_runs(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_research_runs_project ON research_runs(project_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_research_run ON research_runs(project_id)
    WHERE status IN ('queued','running','paused');
CREATE TABLE IF NOT EXISTS research_sample_usage (
    project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    sample TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('explore','confirm')),
    PRIMARY KEY(project_id, sample)
);
"""
ACTIVE = ("queued", "running", "paused")
TERMINAL = ("completed", "stopped", "expired", "failed")
_PUBLIC = "r.id,r.revision,r.status,r.created_at,r.updated_at,r.details"
_JOIN = """FROM research_runs r JOIN research_projects p ON r.project_id=p.id
           LEFT JOIN project_workspaces w ON w.project_id=p.id"""


class Conflict(ValueError):
    """A requested transition was not valid for the current stored state."""


def stamp(now):
    return datetime.fromtimestamp(now, timezone.utc).isoformat()


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


@contextmanager
def write(db):
    # Non-reentrant. No network, models, subprocess calls or user-provided code inside this lock.
    with db._lock, closing(db._connect()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        yield conn


def public(row):
    return {**{key: row[key] for key in ("id", "revision", "status", "created_at", "updated_at")},
            "details": json.loads(row["details"])}


def listing(db, project, owner):
    rows = db._read(
        f"""SELECT {_PUBLIC} {_JOIN}
            WHERE p.id=? AND p.username=? AND p.account_incarnation=?
            ORDER BY CASE WHEN r.status IN ('queued','running','paused') THEN 0
                          WHEN r.status='draft' THEN 1 ELSE 2 END, r.created_at DESC,r.rowid DESC LIMIT 100""", (project, *owner),
    )
    records = []
    for row in rows:
        try:
            item = public(row)
            if isinstance(item["details"].get("program"), dict) and isinstance(item["details"].get("manifest"), dict):
                records.append(item)
        except (ValueError, AttributeError, TypeError, RecursionError):
            # Corrupt rows are quarantined by the worker. Keep other projects readable.
            continue
    return records


def fetch(conn, project, owner, run_id):
    return conn.execute(
        f"""SELECT {_PUBLIC},r.expires,r.project_id,r.project_revision,
                   p.revision AS current_project,COALESCE(w.revision,0) AS current_workspace
            {_JOIN} WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND r.id=?""",
        (project, *owner, run_id),
    ).fetchone()


def create(db, project, owner, state, program, manifest, payload, now):
    revision = state["revision"]
    with write(db) as conn:
        if not conn.execute(
            """SELECT 1 FROM research_projects p LEFT JOIN project_workspaces w ON p.id=w.project_id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND p.revision=?
               AND COALESCE(w.revision,0)=?""", (project, *owner, state["project_revision"], revision),
        ).fetchone():
            raise Conflict("프로젝트가 변경되었습니다. 다시 불러오세요.")
        rows = conn.execute(
            f"SELECT {_PUBLIC},r.project_revision,r.expires FROM research_runs r WHERE project_id=? AND status='draft'",
            (project,),
        ).fetchall()
        for row in rows:
            try:
                old = public(row)
            except (ValueError, TypeError, RecursionError):
                continue
            if (row["expires"] > now and old["revision"] == revision and row["project_revision"] == state["project_revision"]
                    and isinstance(old["details"], dict) and old["details"].get("program") == program
                    and old["details"].get("manifest") == manifest):
                return old
        if len(rows) >= 5:
            raise Conflict("실행 전인 초안은 최대 5건입니다. 불필요한 초안을 중단하세요.")
        run_id = uuid4().hex
        expires = now + 86400
        details = {
            "program": program, "manifest": manifest, "version": 1, "trials": [], "confirmation": None,
            "best_threshold": None, "evaluated_rows": 0, "non_improvements": 0, "phase": "explore",
            "reason": "", "recorded": False, "started_at": None, "deadline_at": None,
            "draft_expires_at": stamp(expires), "evaluator": "offline-routing-v1",
            "events": [{"at": stamp(now), "action": "draft"}],
        }
        # Only project-scoped pseudonyms are needed to reject reuse of an independent sample.
        keys = {part: [hashlib.sha256((project + ":" + k).encode()).hexdigest()
                       for k in payload[part + "_ids"]] for part in ("explore", "confirm")}
        conn.execute(
            """INSERT INTO research_runs
               (id,project_id,project_revision,revision,status,created_at,updated_at,expires,
                details,exploration,confirmation,sample_keys) VALUES (?,?,?,?,'draft',?,?,?,?,?,?,?)""",
            (run_id, project, state["project_revision"], revision, stamp(now), stamp(now), expires,
             encode(details), encode(payload["explore"]), encode(payload["confirm"]), encode(keys)),
        )
        return public(fetch(conn, project, owner, run_id))


def samples(conn, run_id):
    return json.loads(conn.execute("SELECT sample_keys FROM research_runs WHERE id=?", (run_id,)).fetchone()[0])


def check_samples(conn, row):
    project = row["project_id"]
    keys = samples(conn, row["id"])
    for role, group in keys.items():
        for start in range(0, len(group), 400):
            batch = group[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            conflict = conn.execute(
                f"""SELECT 1 FROM research_sample_usage WHERE project_id=? AND sample IN ({placeholders})
                    AND (role='confirm' OR ?='confirm') LIMIT 1""", (project, *batch, role),
            ).fetchone()
            if conflict:
                raise Conflict("이전에 확인한 질문을 재사용하거나 탐색 질문을 확인용으로 바꿀 수 없습니다. 새 확인 표본을 준비하세요.")


def mark_samples(conn, row, role):
    conn.executemany(
        "INSERT OR IGNORE INTO research_sample_usage(project_id,sample,role) VALUES (?,?,?)",
        ((row["project_id"], sample, role) for sample in samples(conn, row["id"])[role]),
    )


def update(conn, row, details, status, now, *, expires=None):
    conn.execute(
        """UPDATE research_runs SET status=?,updated_at=?,details=?,expires=? WHERE id=?""",
        (status, stamp(now), encode(details), row["expires"] if expires is None else expires, row["id"]),
    )
    if status in TERMINAL:
        conn.execute(
            "UPDATE research_runs SET exploration=NULL,confirmation=NULL,sample_keys=NULL WHERE id=?",
            (row["id"],),
        )


def next_job(db, now):
    rows = db._read(
        """SELECT r.project_id,r.id,p.username,p.account_incarnation FROM research_runs r
           JOIN research_projects p ON r.project_id=p.id WHERE r.status IN ('queued','running')
           OR (r.status IN ('draft','paused') AND r.expires<=?)
           ORDER BY r.updated_at,r.rowid LIMIT 1""", (now,),
    )
    return rows[0] if rows else None
