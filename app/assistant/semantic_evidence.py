"""Opt-in, bounded reranking of already authorized excerpts on the server CPU."""
import asyncio
from functools import partial
import threading
import time

from .semantic_runtime import runtime
from .project_evidence import _MAX_PASSAGES, _features, collect_evidence
from .research_retrieval import RetrievalEngine, _normalize, _tokens, e5_available

# The slot belongs to the blocking thread, even if a client disconnects.
_slot = threading.BoundedSemaphore(1)


def _rerank(sources, question, scope=None):
    docs = {}
    for row in sources:
        for passage in row["passages"]:
            text = passage["text"]
            if _tokens(text) and len(text) <= 2000:
                docs.setdefault(_normalize(text), (f"s{len(docs):02d}", text))
    count = len(docs)

    def finish(reason, ordered=None):
        return [
            {**s, "passages": items[:_MAX_PASSAGES]}
            for s, items in zip(sources, ordered if ordered is not None else [s["passages"] for s in sources], strict=True)
        ], {"mode": "hybrid" if reason == "ok" else "terms", "reason": reason, "candidate_count": count}

    if len(question) > 300:
        return finish("too_long")
    if count < 2 or not _tokens(question):
        return finish("insufficient")
    if not e5_available():
        return finish("unavailable")
    if not _slot.acquire(blocking=False):
        return finish("busy")
    try:
        deadline = time.time() + 60
        scorer = partial(runtime.score, scope, deadline) if scope is not None else None
        engine = RetrievalEngine(list(docs.values()), mode="hybrid", top_k=count, threshold="0",
                                 deadline=deadline, project_scores=scorer)
        try:
            engine.candidate(question, "1")
            ranks = {key: i for i, key in enumerate(engine.candidate_ranking_ids)}
        finally:
            engine.close()
        if not ranks:
            return finish("insufficient")
        numbers = _features(question, fragments=False)[1]

        def priority(p):
            # Keep exact measurements and versions ahead of a semantically similar variant.
            qualifiers = " ".join([p["text"], *p.get("conditions", {}).values()])
            exact = len(numbers & _features(qualifiers, fragments=False)[1]) if numbers else 0
            local_id = docs.get(_normalize(p["text"]), (None,))[0]
            return -exact, ranks.get(local_id, count)

        return finish("ok", [sorted(row["passages"], key=priority) for row in sources])
    except (RuntimeError, OSError, ValueError, ImportError):
        # Never return private contents or worker exceptions in the fallback notice.
        return finish("error")
    finally:
        _slot.release()


async def semantic_evidence(principal, refs, question, scope):
    sources = await collect_evidence(principal, refs, question, limit=24)
    return await asyncio.to_thread(_rerank, sources, question, scope)
