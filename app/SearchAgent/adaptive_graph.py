"""Choose bounded, read-only local graph probes after the primary paper search."""

import re
import time
from urllib.parse import quote

from app.SearchAgent.graph_evidence import Focus, locate, review_reasons, signal_for
from app.SearchAgent.graph_research import MAX_SEEDS, evidence_for, neighbors
from src.collector.paper.kci_exploration import explore_kci
from src.light_rag.paper_identity import source_facts
from src.utils.paper_utils import (
    generate_result_key,
    normalize_doi,
    normalize_kci_id,
    normalize_title,
)


_MAX_ACTIONS = 3
_MAX_ADDITIONS = 6
_DOI = re.compile(r"10\.[0-9]{4,9}/[^\s\\]+")
_KCI = "https://www.kci.go.kr/kciportal/ci/sereArticleSearch/ciSereArtiView.kci?sereArticleSearchBean.artiId="


def _kci(paper):
    return normalize_kci_id(paper.get("kci_id")) or normalize_kci_id(paper.get("url"))


def _link(paper):
    """Construct links from public identifiers. Never forward a stored arbitrary URL."""
    if key := _kci(paper):
        return _KCI + key
    facts = source_facts(paper)
    if not facts["arxiv_conflict"]:
        if facts["arxiv_id"]:
            return "https://arxiv.org/abs/" + facts["arxiv_id"]
        if _DOI.fullmatch(facts["doi"]):
            return "https://doi.org/" + quote(facts["doi"], safe="/")


def _intent(query, papers, focus):
    if not papers:
        return "empty"
    title = normalize_title(query)
    if (
        _DOI.fullmatch(normalize_doi(query))
        or normalize_kci_id(query)
        or source_facts({"arxiv_id": query})["arxiv_id"]
        or (title and any(normalize_title(p.get("title")) == title for p in papers))
    ):
        return "exact"
    if focus.direction:
        return focus.direction
    if re.search(r"비교|대비|\b(?:compare\w*|comparison|versus|vs)\b", query, re.I):
        return "comparison"
    if re.search(r"최신|최근|동향|\b(?:latest|recent|newest|trends?)\b", query, re.I):
        return "recent"
    if re.search(r"관련|유사|\b(?:related|similar)\b", query, re.I):
        return "related"
    return "weak"


def _enough(focus, excerpts):
    """Require two on-topic passages. A shared generic word alone is a weak cue."""

    def relevant(text):
        phrases, terms = focus.score(text)
        return (
            phrases == len(focus.phrases)
            if focus.phrases
            else terms >= max(1, min(2, len(focus.terms)))
        )

    return sum(relevant(text) for text in excerpts) >= 2


def _actions(reason, ranked):
    """Try a matching relation first. A directional request must never reverse it."""
    for rank, paper in ranked:
        kci = _kci(paper)
        if reason in {"citing", "references", "recent"}:
            directions = ("references" if reason == "references" else "citing",)
        else:
            directions = (
                ("citing", "references") if kci else ("similar", "citing", "references")
            )
        for direction in directions:
            yield rank, paper, kci, direction


def adaptive_graph(
    query: str,
    papers: list[dict],
    *,
    load_graph,
    stop,
    deadline: float,
    year_start: int | None = None,
    year_end: int | None = None,
) -> dict:
    """Evaluate the original ranked list, keeping its ranks and source text intact."""
    focus = Focus.parse(query)
    papers = papers[:MAX_SEEDS]
    reason = _intent(query, papers, focus)
    steps, additions, evidence = [], [], []

    def finish(cause):
        return {
            "reason": reason,
            "stop_reason": cause,
            "steps": steps,
            "additions": additions,
            "evidence": evidence,
            "needs_external": cause
            not in {"exact", "sufficient", "cancelled", "deadline"},
        }

    def interrupted():
        if stop.is_set():
            return "cancelled"
        if time.monotonic() >= deadline:
            return "deadline"

    def in_range(paper):
        if year_start is None and year_end is None:
            return True
        year = source_facts(paper)["year"]
        return bool(re.fullmatch(r"[0-9]{4}", year)) and (year_start or 0) <= int(
            year
        ) <= (year_end or 9999)

    if cause := interrupted():
        return finish(cause)
    if reason in {"empty", "exact"}:
        return finish(reason)

    seen, titles, links = set(), set(), set()

    def remember(paper):
        key = generate_result_key(paper)
        title = normalize_title(paper.get("title"))
        link = _link(paper)
        duplicate = (
            not title or key in seen or title in titles or (link and link in links)
        )
        seen.add(key)
        titles.add(title)
        if link:
            links.add(link)
        return not duplicate

    ranked = [
        (rank, p) for rank, p in enumerate(papers, 1) if remember(p) and in_range(p)
    ]
    ranks = {generate_result_key(p): rank for rank, p in ranked}
    pool = evidence_for([p for _, p in ranked], query, limit=MAX_SEEDS)
    pool = [item for item in pool if focus.score(item["excerpt"]) > (0, 0)]
    # Avoid hiding a contrary or uncertain passage below the display limit.
    pool.sort(key=lambda item: item["signal"] == "unmarked")
    evidence.extend(
        {
            "rank": ranks[item["paper_key"]],
            "excerpt": item["excerpt"],
            "signal": item["signal"],
        }
        for item in pool[:3]
    )
    needs_review = bool(review_reasons(query, pool))
    if (
        reason == "weak"
        and not needs_review
        and _enough(focus, [e["excerpt"] for e in pool])
    ):
        reason = "sufficient"
        return finish(reason)

    ranked.sort(key=lambda pair: focus.score(pair[1].get("title", "")), reverse=True)
    graph = None
    stalled = 0
    unresolved = set()
    for rank, seed, kci, action in _actions(reason, ranked):
        if cause := interrupted():
            return finish(cause)
        if rank in unresolved:
            continue
        via = "kci_" + action if kci else action
        try:
            if kci:
                result = explore_kci(
                    kci_id=kci,
                    direction=action,
                    max_hops=1,
                    limit=6,
                    doi_only=True,
                    deadline=deadline,
                    stop_event=stop,
                )
                rows, status = result["direct"], result["status"]
            else:
                if graph is None:
                    graph = load_graph()
                if cause := interrupted():
                    return finish(cause)
                rows, status = neighbors(
                    graph,
                    seed,
                    action,
                    seen=seen,
                    limit=15,
                    deadline=deadline,
                    stop=stop,
                    focus=focus,
                )
        except Exception:
            # The primary search remains usable if the optional index fails to load.
            rows, status = [], "index_unavailable"
        if cause := interrupted():
            return finish(cause)
        if status == "unresolved_seed":
            unresolved.add(rank)
        if reason == "recent":
            rows = sorted(rows, key=lambda p: source_facts(p)["year"], reverse=True)
        before = len(additions)
        for row in rows:
            url = _link(row)
            if not url or not in_range(row) or not remember(row):
                continue
            item = {
                "title": row["title"],
                "url": url,
                "year": source_facts(row)["year"],
                "source": str(row.get("source") or "Graph"),
                "via": via,
                "seed_rank": rank,
            }
            # A directed edge is a lead. Only cite text located in a candidate's abstract.
            if span := locate(row.get("abstract") or "", focus):
                if focus.score(span["excerpt"]) > (0, 0):
                    item["excerpt"] = span["excerpt"]
            additions.append(item)
            if len(additions) >= _MAX_ADDITIONS:
                break
        added = len(additions) - before
        steps.append({"action": via, "status": status, "new": added})
        if cause := interrupted():
            return finish(cause)
        if status in {"unavailable", "index_unavailable"}:
            return finish("index_unavailable")
        if added and reason in {"citing", "references", "related"}:
            return finish("sufficient")
        extra = [item["excerpt"] for item in additions if "excerpt" in item]
        if (
            not needs_review
            and _enough(focus, extra)
            and all(signal_for(text) == "unmarked" for text in extra)
        ):
            return finish("sufficient")
        if len(additions) >= _MAX_ADDITIONS:
            return finish("exhausted")
        stalled = 0 if added else stalled + 1
        if stalled >= 2:
            return finish("no_progress")
        if len(steps) == _MAX_ACTIONS:
            return finish("action_limit")
    return finish("exhausted")
