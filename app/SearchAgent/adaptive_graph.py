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
        (
            _DOI.fullmatch(normalize_doi(query))
            and not (focus.directions and re.search("[가-힣]", query))
        )
        or normalize_kci_id(query)
        or source_facts({"arxiv_id": query})["arxiv_id"]
        or (title and any(normalize_title(p.get("title")) == title for p in papers))
    ):
        return "exact"
    if focus.bidirectional:
        return "both"
    if focus.direction:
        return focus.direction
    if focus.comparison:
        return "comparison"
    if focus.recent:
        return "recent"
    if focus.related:
        return "related"
    return "weak"


# An identifier inside a question names its seed, even when a Korean particle
# directly follows it. Bare IDs and exact titles are handled by _intent first.
_NAMED_SEED = re.compile(
    r"(?<![a-z0-9])(?:(?P<doi>10\.[0-9]{4,9}/[a-z0-9._;():/%+\-]+)|"
    r"(?P<kci>ART[0-9]{9})|(?P<arxiv>\d{4}\.\d{4,5}(?:v\d+)?))(?![a-z0-9])",
    re.I,
)


def _named_seeds(requested, ranked):
    matched = set()
    selected = []
    for rank, paper in ranked:
        facts = source_facts(paper)
        if facts["arxiv_conflict"]:
            continue
        arxiv = facts["arxiv_id"]
        ids = {
            ("doi", facts["doi"]),
            ("kci", _kci(paper).casefold()),
            ("arxiv", arxiv),
            ("arxiv", re.sub(r"v\d+$", "", arxiv)),
        }
        overlap = requested & ids
        if overlap:
            selected.append((rank, paper))
            matched.update(overlap)
    return selected if matched == requested else []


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


def _actions(focus, ranked, preference):
    """Preferences can reorder one unconstrained seed, never add a new action."""
    for position, (rank, paper) in enumerate(ranked):
        kci = _kci(paper)
        directions = focus.directions
        if not directions:
            if focus.recent:
                directions = ("citing",)
            else:
                directions = (
                    ("citing", "references")
                    if kci
                    else ("similar", "citing", "references")
                )
        if position == 0 and preference:
            chosen = preference.removeprefix("kci_") if kci else preference
            if chosen in directions:
                directions = (chosen, *(d for d in directions if d != chosen))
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
    preferred_relation: str | None = None,
) -> dict:
    """Evaluate the original ranked list, keeping its ranks and source text intact."""
    focus = Focus.parse(query)
    papers = papers[:MAX_SEEDS]
    reason = _intent(query, papers, focus)
    steps: list[dict] = []
    additions: list[dict] = []
    evidence: list[dict] = []

    def year_key(row):
        value = source_facts(row)["year"]
        return int(value) if re.fullmatch(r"[0-9]{4}", value) else 0

    def finish(cause):
        if focus.recent:
            additions.sort(key=year_key, reverse=True)
        return {
            "reason": reason,
            "stop_reason": cause,
            "steps": steps,
            "additions": additions,
            "evidence": evidence,
            "needs_external": cause
            not in {"exact", "sufficient", "candidates_found", "cancelled", "deadline"},
        }

    def interrupted():
        if stop.is_set():
            return "cancelled"
        if time.monotonic() >= deadline:
            return "deadline"

    def in_range(paper):
        if year_start is None and year_end is None:
            return True
        return (year_start or 1) <= year_key(paper) <= (year_end or 9999)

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
    requested = {
        (m.lastgroup, m[0].casefold().rstrip(".,;"))
        for m in _NAMED_SEED.finditer(query)
    }
    if requested:
        ranked = _named_seeds(requested, ranked)
        if not ranked:
            return finish("unresolved_seed")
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
    if (
        reason not in {"weak", "related"}
        or focus.phrases
        or year_start
        or year_end
        or re.search(r"(?<!\d)(?:19|20)\d{2}(?!\d)", query)
        or requested
        or not isinstance(preferred_relation, str)
    ):
        preferred_relation = None
    found_directions: set[str] = set()
    for rank, seed, kci, action in _actions(focus, ranked, preferred_relation):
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
        if status in {"timeout", "deadline", "cancelled"}:
            return finish("cancelled" if status == "cancelled" else "deadline")
        if status == "unresolved_seed":
            unresolved.add(rank)
        if focus.recent:
            rows = sorted(rows, key=year_key, reverse=True)
        # Leave half the display budget for the second requested direction.
        limit = _MAX_ADDITIONS
        if focus.bidirectional and not (found_directions - {action}):
            limit //= 2
        before = len(additions)
        for row in rows:
            if len(additions) >= limit:
                break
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
            found_directions.add(action)
        added = len(additions) - before
        steps.append({"action": via, "status": status, "new": added})
        if cause := interrupted():
            return finish(cause)
        if status in {"unavailable", "index_unavailable"}:
            return finish("index_unavailable")
        if (
            added
            and reason in {"citing", "references", "both", "related"}
            and set(focus.directions) <= found_directions
            and not (focus.comparison or focus.phrases or focus.recent)
        ):
            return finish("candidates_found")
        extra = [item["excerpt"] for item in additions if "excerpt" in item]
        if (
            not needs_review
            and not focus.comparison
            and _enough(focus, extra)
            and all(signal_for(text) == "unmarked" for text in extra)
        ):
            return finish("sufficient")
        if len(additions) >= _MAX_ADDITIONS:
            return finish("exhausted")
        # A missing index identity has not tried any edge. It still spends an
        # action, but leave the last bounded attempt for another ranked seed.
        stalled = 0 if added or status == "unresolved_seed" else stalled + 1
        if stalled >= 2:
            return finish("no_progress")
        if len(steps) == _MAX_ACTIONS:
            return finish("action_limit")
    return finish("exhausted")
