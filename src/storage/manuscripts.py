"""A project's manuscript record. Its revision is independent of the project and the notebook."""
from __future__ import annotations

import json

from .research_runs import write

# A table of its own: the notebook PUT rebuilds its document from the request, so an
# older client saving the notebook would erase anything stored beside it.
SCHEMA = """
CREATE TABLE IF NOT EXISTS project_manuscripts (
    project_id TEXT PRIMARY KEY REFERENCES research_projects(id) ON DELETE CASCADE,
    document TEXT NOT NULL,
    revision INTEGER NOT NULL
);
"""
_OWNED = "SELECT 1 FROM research_projects WHERE id=? AND username=? AND account_incarnation=?"


def read(db, project, owner):
    rows = db._read(
        """SELECT m.document, COALESCE(m.revision, 0) AS revision
           FROM research_projects p LEFT JOIN project_manuscripts m ON m.project_id=p.id
           WHERE p.id=? AND p.username=? AND p.account_incarnation=?""",
        (project, *owner),
    )
    if not rows:
        return None
    return {"revision": rows[0]["revision"], "data": json.loads(rows[0]["document"] or "{}")}


def save(db, project, owner, revision, data):
    """False when the record moved on or the project is no longer the caller's."""
    payload = json.dumps(data, ensure_ascii=False)
    with write(db) as conn:
        if conn.execute(_OWNED, (project, *owner)).fetchone() is None:
            return False
        if revision == 0:
            done = conn.execute(
                """INSERT INTO project_manuscripts (project_id, document, revision)
                   VALUES (?, ?, 1) ON CONFLICT(project_id) DO NOTHING""",
                (project, payload),
            )
        else:
            done = conn.execute(
                "UPDATE project_manuscripts SET document=?, revision=revision+1 WHERE project_id=? AND revision=?",
                (payload, project, revision),
            )
        return done.rowcount == 1
