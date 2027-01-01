"""At most one short-lived, owner-bound E5 process per web worker."""
from __future__ import annotations

import asyncio
import atexit
import hashlib
import json
import os
import threading
import time

from .research_retrieval import _LocalReranker, model_version


def identity(principal, project_id):
    raw = [principal.username, principal.account_incarnation, project_id]
    return hashlib.sha256(json.dumps(raw, ensure_ascii=False).encode()).digest()


class SemanticRuntime:
    """Retain only matrix, content fingerprints and a private process, never search results."""

    def __init__(self, idle_seconds):
        self._idle = idle_seconds
        self._lock = threading.Lock()
        self._timer = self._worker = self._owner = self._version = None
        self._expires = 0
        self._positions = {}

    def _clear(self):
        if self._timer:
            self._timer.cancel()
        if self._worker:
            self._worker.close()
        self._timer = self._worker = self._owner = self._version = None
        self._positions = {}

    def _expire(self):
        with self._lock:
            # An old timer may already be waiting while another request renews.
            if self._timer is threading.current_thread():
                self._clear()

    def _release(self):
        if not self._idle:
            self._clear()
            return
        if self._timer:
            self._timer.cancel()
        self._expires = time.monotonic() + self._idle
        self._timer = threading.Timer(self._idle, self._expire)
        self._timer.daemon = True
        self._timer.start()

    def _open(self, version, deadline):
        if self._worker and (self._expires <= time.monotonic() or self._version != version):
            self._clear()
        if self._worker is None:
            self._worker = _LocalReranker(version, deadline)
            self._version = version
        self._worker.deadline = deadline
        return self._worker

    def prepare(self, version):
        # A speculative prewarm must never displace or prolong a private index.
        if not self._idle or not self._lock.acquire(blocking=False):
            return False
        try:
            # Load local lexical libraries while the researcher writes the first question.
            from rank_bm25 import BM25Plus  # noqa: F401
            from sklearn.feature_extraction.text import TfidfVectorizer  # noqa: F401

            self._open(version, time.time() + 60)
            if not self._timer:
                self._release()
            return self._owner is None
        finally:
            self._lock.release()

    def score(self, scope, deadline, version, texts, question):
        remaining = deadline - time.time()
        if remaining <= 0 or not self._lock.acquire(timeout=remaining):
            raise TimeoutError
        try:
            if self._owner is not None and self._owner != scope:
                self._clear()
            worker = self._open(version, deadline)
            self._owner = scope
            keys = [hashlib.sha256(t.encode()).digest() for t in texts]
            if len(set(keys)) != len(keys):
                raise ValueError("중복 발췌가 있습니다.")
            # A different question may permute the same authorized candidates.
            if self._positions.keys() != set(keys):
                worker.index(texts)
                self._positions = {key: i for i, key in enumerate(keys)}
            scores = worker.score_all(question, len(keys))
            ordered = [scores[self._positions[key]] for key in keys]
            self._release()
            return ordered
        except Exception:
            self._clear()
            raise
        finally:
            self._lock.release()

    def discard(self, scope):
        # Detaching a PDF cannot block on a different project's inference or
        # on an empty model being prepared. In-flight work rechecks access too.
        if self._owner != scope:
            return
        with self._lock:
            if self._owner == scope:
                self._clear()

    def close(self):
        with self._lock:
            self._clear()


def _ttl():
    try:
        return min(120, max(0, int(os.getenv("RESEARCH_EVIDENCE_IDLE_SECONDS", "60"))))
    except ValueError:
        return 0


runtime = SemanticRuntime(_ttl())
atexit.register(runtime.close)


async def prepare_semantic():
    try:
        version = await asyncio.to_thread(model_version, "hybrid")
        return await asyncio.to_thread(runtime.prepare, version)
    except (RuntimeError, ValueError, ImportError, OSError):
        return False
