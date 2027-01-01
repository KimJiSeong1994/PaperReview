"""Durable reservations for paired retrieval. No raw query, document or prediction columns."""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import time
import unicodedata
from uuid import uuid4

from .research_runs import Conflict, encode, stamp, write

SCHEMA = """
CREATE TABLE IF NOT EXISTS retrieval_benchmarks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    project_revision INTEGER NOT NULL,
    quote_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deadline REAL NOT NULL,
    details TEXT NOT NULL,
    UNIQUE(project_id,quote_id)
);
CREATE INDEX IF NOT EXISTS benchmark_active ON retrieval_benchmarks(status,deadline);
CREATE INDEX IF NOT EXISTS benchmark_history ON retrieval_benchmarks(project_id,created_at);
CREATE TABLE IF NOT EXISTS retrieval_case_reviews (
    benchmark_id TEXT PRIMARY KEY REFERENCES retrieval_benchmarks(id) ON DELETE CASCADE,
    cases TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS retrieval_daily_budget (
    day TEXT PRIMARY KEY, reserved_microusd INTEGER NOT NULL CHECK(reserved_microusd >= 0)
);
"""


def daily_cap() -> int:
    try:
        value = int(os.getenv("RESEARCH_DAILY_MICROUSD", "0"))
    except ValueError:
        return 0
    return value if 0 < value <= 10**12 else 0


def _public(row):
    return {**{k: row[k] for k in ("id", "revision", "status", "created_at", "updated_at")},
            "details": json.loads(row["details"])}


def listing(db, project_id, owner):
    rows = db._read(
        """SELECT b.* FROM retrieval_benchmarks b JOIN research_projects p ON p.id=b.project_id
           WHERE b.project_id=? AND p.username=? AND p.account_incarnation=?
           ORDER BY (b.status='running') DESC,b.created_at DESC LIMIT 50""", (project_id, *owner),
    )
    results = []
    for row in rows:
        try:
            item = _public(row)
            d = item["details"]
            if (d["protocol"] in ("paired-top1-v1", "paired-top1-v2", "paired-top1-v3") and d["program"]["title"]
                    and isinstance(d["usage"], dict) and isinstance(d["budget"], dict)):
                results.append(item)
        except (ValueError, TypeError, KeyError, RecursionError):
            # Bad persisted rows cannot take down the rest of the project's results.
            continue
    return results


def fetch(conn, project_id, owner, benchmark_id):
    row = conn.execute(
        """SELECT b.*,p.revision AS current_project, COALESCE(w.revision,0) AS current_workspace
           FROM retrieval_benchmarks b JOIN research_projects p ON p.id=b.project_id
           LEFT JOIN project_workspaces w ON w.project_id=p.id
           WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND b.id=?""",
        (project_id, *owner, benchmark_id),
    ).fetchone()
    if not row:
        raise LookupError("실측 기록을 찾을 수 없습니다.")
    return row


def stale(row):
    return row["current_project"] != row["project_revision"] or row["current_workspace"] != row["revision"]


def scoped_id(project, digest):
    return hashlib.sha256((project + ":" + digest).encode()).hexdigest()


def sample_keys(project_id, queries):
    # Old ledgers did not normalize decomposed Hangul or trailing question punctuation.
    from app.assistant.research_replay import query_id_digests

    for identity, text, _, _ in queries:
        for digest in query_id_digests(identity):
            yield scoped_id(project_id, digest)
        raw = " ".join(unicodedata.normalize("NFKC", text).casefold().split())
        for value in dict.fromkeys([raw.rstrip(" ?!.。…"), raw]):
            yield scoped_id(project_id, hashlib.sha256(("query-text\x00" + value).encode()).hexdigest())


def register_replay(conn, project, identities):
    """P1 sees labels. Never let those same questions become a fresh P2/P3 holdout."""
    from app.assistant.research_replay import query_id_digests

    if conn.execute("SELECT 1 FROM research_runs WHERE project_id=? AND status IN ('queued','running','paused')",
                    (project,)).fetchone():
        raise Conflict("반복 실험이 진행 중입니다. 종료 후 파일을 재평가하세요.")
    samples = [scoped_id(project, digest) for key in identities for digest in query_id_digests(key)]
    for start in range(0, len(samples), 400):
        batch = samples[start:start + 400]
        marks = ",".join("?" for _ in batch)
        if conn.execute(
            f"SELECT 1 FROM research_sample_usage WHERE project_id=? AND role='confirm' AND sample IN ({marks})",
            (project, *batch),
        ).fetchone():
            raise Conflict("이미 최종 확인에 사용한 질문이 있습니다. 새 탐색 표본을 준비하세요.")
    conn.executemany(
        "INSERT OR IGNORE INTO research_sample_usage(project_id,sample,role) VALUES (?,?,'explore')",
        ((project, sample) for sample in samples),
    )


def _reserve(conn, day, amount):
    if amount:
        conn.execute("INSERT OR IGNORE INTO retrieval_daily_budget VALUES (?,0)", (day,))
        if not conn.execute(
            """UPDATE retrieval_daily_budget SET reserved_microusd=reserved_microusd+?
               WHERE day=? AND reserved_microusd+?<=?""", (amount, day, amount, daily_cap()),
        ).rowcount:
            raise Conflict("서비스의 일일 API 예산이 부족합니다. 외부 호출을 시작하지 않았습니다.")


def create(db, project_id, owner, state, quote, queries, caps):
    with write(db) as conn:
        now = time.time()
        project = conn.execute(
            """SELECT 1 FROM research_projects p LEFT JOIN project_workspaces w ON w.project_id=p.id
               WHERE p.id=? AND p.username=? AND p.account_incarnation=? AND p.revision=?
               AND COALESCE(w.revision,0)=?""",
            (project_id, *owner, state["project_revision"], state["revision"]),
        ).fetchone()
        if not project:
            raise Conflict("프로젝트가 변경되었습니다. 다시 검토하세요.")
        prior = conn.execute("SELECT * FROM retrieval_benchmarks WHERE project_id=? AND quote_id=?",
                             (project_id, quote["quote_id"])).fetchone()
        if prior:
            return _public(prior), False
        if conn.execute("SELECT 1 FROM retrieval_benchmarks WHERE status='running' AND project_id=?",
                        (project_id,)).fetchone() or conn.execute(
            "SELECT 1 FROM research_runs WHERE status IN ('queued','running','paused') AND project_id=?", (project_id,),
        ).fetchone():
            raise Conflict("진행 중인 실험을 마친 뒤 실측하세요.")
        if conn.execute("SELECT COUNT(*) FROM retrieval_benchmarks WHERE status='running'").fetchone()[0] >= 2:
            raise Conflict("실측 작업이 진행 중입니다. 잠시 후 다시 시도하세요.")
        for sample in sample_keys(project_id, queries):
            if not conn.execute(
                "INSERT OR IGNORE INTO research_sample_usage(project_id,sample,role) VALUES (?,?,'confirm')",
                (project_id, sample),
            ).rowcount:
                raise Conflict("사용한 질문 또는 ID가 포함돼 있습니다. 독립적인 새 질문을 준비하세요.")
        day = stamp(now)[:10]
        _reserve(conn, day, quote["budget"]["max_cost_microusd"])
        data = {
            **quote, "approved_caps": caps, "completed_pairs": 0, "result": None, "recorded": False,
            "usage": {"calls": 0, "tokens": 0, "cost_microusd": 0, "pending": None, "day": day},
            "reason": "", "deadline_at": stamp(now + quote["program"]["max_seconds"]),
        }
        benchmark_id = uuid4().hex
        conn.execute(
            """INSERT INTO retrieval_benchmarks
               (id,project_id,revision,project_revision,quote_id,status,created_at,updated_at,deadline,details)
               VALUES (?,?,?,?,?,'running',?,?,?,?)""",
            (benchmark_id, project_id, state["revision"], state["project_revision"], quote["quote_id"],
             stamp(now), stamp(now), now + quote["program"]["max_seconds"], encode(data)),
        )
        return _public(fetch(conn, project_id, owner, benchmark_id)), True


def save(conn, row, details, status):
    if row["status"] == "running" and status != "running":
        used = details["usage"]
        reserved = details["budget"]["max_cost_microusd"]
        # Keep the full outstanding reservation when a provider may have seen the request.
        if reserved and not used["pending"]:
            unused = max(0, reserved - used["cost_microusd"])
            conn.execute("UPDATE retrieval_daily_budget SET reserved_microusd=reserved_microusd-? WHERE day=?",
                         (unused, used["day"]))
    updated = stamp(time.time())
    conn.execute("UPDATE retrieval_benchmarks SET details=?,status=?,updated_at=? WHERE id=?",
                 (encode(details), status, updated, row["id"]))
    return {**_public(row), "status": status, "details": details, "updated_at": updated}


def expire(db):
    """Restart recovery closes abandoned requests without replaying paid work."""
    now = time.time()
    if not db._read("SELECT 1 FROM retrieval_benchmarks WHERE status='running' AND deadline<=? LIMIT 1", (now,)):
        return
    with write(db) as conn:
        for row in conn.execute("SELECT * FROM retrieval_benchmarks WHERE status='running' AND deadline<=?", (now,)).fetchall():
            conn.execute("SAVEPOINT expire_one")
            try:
                d = json.loads(row["details"])
                if d["protocol"] not in ("paired-top1-v1", "paired-top1-v2", "paired-top1-v3") or d["usage"]["cost_microusd"] < 0:
                    raise ValueError("invalid receipt")
                d["reason"] = "기한 만료 또는 실행 중단으로 자동 재시도하지 않았습니다."
                save(conn, row, d, "expired")
            except (KeyError, TypeError, ValueError, RecursionError, OverflowError, sqlite3.IntegrityError):
                # Do not guess the amount of any refund or replay a possibly billed request.
                conn.execute("ROLLBACK TO expire_one")
                conn.execute("UPDATE retrieval_benchmarks SET status='failed',updated_at=? WHERE id=?",
                             (stamp(now), row["id"]))
            finally:
                conn.execute("RELEASE expire_one")
