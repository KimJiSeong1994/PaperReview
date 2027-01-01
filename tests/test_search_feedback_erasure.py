"""Exercise account-incarnation cleanup without using any deployed account store."""

import sqlite3

import pytest

from src import search_feedback as feedback
from tests import test_user_deletion_incarnation as lifecycle

stores = lifecycle.stores


def test_failure_reserves_account_and_retry_cleans_only_its_configured_store(
    stores, monkeypatch
):
    s = stores
    path = s.tmp / "graph_override.db"
    s.paths["graph_learning_db"] = path
    with monkeypatch.context() as env:
        env.setenv("GRAPH_LEARNING_DB_PATH", str(path))
        grant = feedback.settings(
            s.incarnation, True, feedback.prepare(s.incarnation)["edit"]
        )["grant"]
        feedback.prepare(s.incarnation)
        feedback.prepare("another-account")
    monkeypatch.setenv("GRAPH_LEARNING_DB_PATH", str(s.tmp / "default.db"))
    other = feedback.settings(
        s.incarnation, True, feedback.prepare(s.incarnation)["edit"]
    )["grant"]
    assert other != grant
    with monkeypatch.context() as denial:

        def fail(*args, **kwargs):
            raise sqlite3.OperationalError("simulated failure")

        denial.setattr(feedback, "erase", fail)
        failed = lifecycle._delete(s)
    assert failed.retryable and "graph_learning" in failed.partial_failures
    assert s.db.get_lifecycle("alice")["state"] == "cleanup_pending"
    assert lifecycle._delete(s, actor=s.actor).deleted
    with sqlite3.connect(path) as db:
        assert not db.execute("SELECT * FROM consent").fetchall()
        assert db.execute("SELECT owner FROM edits").fetchall() == [
            ("another-account",)
        ]
    assert feedback.settings(s.incarnation)["grant"] == other


def test_inaccessible_database_is_not_reported_as_erased(tmp_path, monkeypatch):
    path = tmp_path / "unreadable.db"

    def deny(*args, **kwargs):
        raise PermissionError("access denied")

    with monkeypatch.context() as denial:
        denial.setattr(type(path), "stat", deny)
        with pytest.raises(PermissionError):
            feedback.erase("alice", path)
