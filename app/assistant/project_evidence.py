"""Extract quoted passages from explicit, currently owned project sources.

Keys name a location and its contents, never an offset in a ranked result. The
project can retain a key; retrieving the text always requires fresh access.
"""
import asyncio
from collections import Counter, defaultdict
from collections.abc import Iterator
from decimal import Decimal
import hashlib
import heapq
import json
import re

from fastapi import HTTPException

from app.assistant.excerpts import _terms

_MAX_TEXT = 520
_MAX_PASSAGES = 6
_CONDITIONS = ("dataset", "split", "model", "budget", "protocol")
# Common terms in Korean questions about papers written in English.
_CONCEPTS = (
    ("비용", "cost", "price"), ("지연", "latency"), ("정확도", "accuracy"),
    ("재현율", "recall"), ("정밀도", "precision"), ("한계", "limitations"),
    ("데이터셋", "dataset"), ("토큰", "tokens", "token"), ("모델", "model"),
)


def _label(value, limit=200) -> str:
    return value.strip() if isinstance(value, str) and len(value) <= limit else ""


def _snippets(text: str, kind: str, **location) -> Iterator[dict]:
    """Clip contiguous blocks without joining text across missing material."""
    if not isinstance(text, str):
        return
    for block in re.split(r"\n\s*\n", text):
        block = block.strip()
        if not block or (kind == "review" and (
            re.fullmatch(r"#+ [^\n]*", block) or block.startswith(("**Authors**:", "**Year**:", "**Venue**:"))
        )):
            continue
        start = 0
        while start < len(block):
            stop = start + _MAX_TEXT
            if stop < len(block):
                space = block.rfind(" ", start + _MAX_TEXT // 2, stop)
                if space != -1:
                    stop = space
            piece = block[start:stop].strip()
            if piece:
                yield {"text": piece, "type": kind, **location}
            start = stop


def _cell_matches(statement, source) -> bool:
    """Recheck the complete claim under the same scalar/unit rules as bind_cell."""
    # Import after API initialization, as DeepAgent.tools also loads the claim schema.
    from app.DeepAgent.tools.table_evidence import Cell, _HEADER_UNIT, _NUMBER, _read_value

    cell = Cell(source["table"], source["row"], source["column"], source["value"],
                source.get("page"), {}, source.get("question_type") is True)
    reported = _read_value(" ".join(statement.split()).removesuffix(".").removesuffix("이다"), cell)
    actual, expected = _NUMBER.fullmatch(reported or ""), _NUMBER.fullmatch(cell.value)
    units = [{"초": "s", "밀리초": "ms"}.get(u, u) for u in _HEADER_UNIT.findall(cell.column)]
    return bool(
        expected and actual and len(units) <= 1
        and not (units and expected[2] and expected[2] != units[0])
        and Decimal(expected[1]) == Decimal(actual[1])
        and (expected[2] or next(iter(units), None)) == actual[2]
    )


def _claim_passages(detail: dict) -> Iterator[dict]:
    claims = [c for c in detail.get("claims") or [] if isinstance(c, dict)]
    ids = Counter(_label(c.get("id")) for c in claims)
    conflicts = {
        _label(peer.get("id"))
        for link in detail.get("cross_references") or []
        if isinstance(link, dict) and link.get("relation") == "contradicts"
        for peer in (link.get("claim_a"), link.get("claim_b")) if isinstance(peer, dict)
    }
    for claim in claims:
        statement = _label(claim.get("text"), 4000)
        if not statement:
            continue
        loc = claim.get("evidence_source")
        if not isinstance(loc, dict):
            loc = {}
        item = {"type": "review", "text": statement[:_MAX_TEXT]}
        claim_id = _label(claim.get("id"))
        paper = _label(claim.get("source_paper_id"))
        if claim_id and ids[claim_id] == 1:
            item["claim_id"] = claim_id
        if paper:
            item["paper_id"] = paper
        status = claim.get("verification_status")
        item["verification_status"] = status if status in ("contradicted", "partially_verified") else "unverified"
        evidence = _label(claim.get("evidence"), _MAX_TEXT)
        if not (paper and loc.get("paper_id") == paper and loc.get("scope") == "full_text"
                and evidence and "claim_id" in item and claim_id not in conflicts):
            yield item
            continue
        if type(loc.get("page")) is int and loc["page"] > 0:
            item["page"] = loc["page"]
        if section := _label(loc.get("section")):
            item["section"] = section
        if status == "verified":
            method = claim.get("verification_method")
            cell = {k: _label(loc.get(k)) for k in ("table", "row", "column", "value")}
            if (method == "table_cell" and all(cell.values())
                    and evidence == " | ".join(cell[k] for k in ("row", "column", "value"))
                    and _cell_matches(statement, {**loc, **cell})):
                item.update(cell, type="table_cell", text=evidence, verification_status="verified")
                raw = loc.get("conditions")
                if isinstance(raw, dict):
                    item["conditions"] = {k: value for k in _CONDITIONS if (value := _label(raw.get(k)))}
            elif (method == "verbatim" and " ".join(statement.split()).removesuffix(".")
                  == " ".join(evidence.split()).removesuffix(".")):
                item.update(type="verbatim", text=evidence, verification_status="verified")
            elif method == "model":
                item["verification_status"] = "partially_verified"
        yield item


def _passages(kind: str, record: dict, detail: dict) -> Iterator[dict]:
    if kind == "document":
        for page, content in enumerate(record.get("pages") or [], 1):
            yield from _snippets(content, "document", page=page)
        return
    papers = [p for p in record.get("papers") or [] if isinstance(p, dict)]
    # Mirror the claim extractor's arXiv / doc ID / normalized title precedence.
    # A review's display title may be the first paper rather than the source of a claim.
    ids = []
    titles = defaultdict(list)
    for paper in papers:
        title = _label(paper.get("title"), 500)
        identity = (_label(paper.get("arxiv_id")) or _label(paper.get("doc_id"))
                    or title[:100].lower().strip().replace(" ", "_"))
        ids.append(identity)
        titles[identity].append(title)
    if kind == "review":
        for entry in _claim_passages(detail):
            matches = titles.get(entry.get("paper_id"), [])
            if len(matches) == 1 and matches[0]:
                entry["paper_title"] = matches[0]
            elif len(papers) > 1:
                # No guessed source, table or verified status on ambiguous claims.
                entry = {"type": "review", "text": entry["text"],
                         "verification_status": "contradicted" if entry.get("verification_status") == "contradicted" else "unverified",
                         "paper_title": "다중 논문 리뷰 · 출처 확인 필요"}
            yield entry
    for paper, paper_id in zip(papers, ids, strict=True):
        title = _label(paper.get("title"), 500)
        yield from _snippets(paper.get("abstract"), "abstract", section=title or "초록",
                             **({"paper_title": title} if title else {}),
                             **({"paper_id": paper_id} if paper_id else {}))
    yield from _snippets(record.get("report_markdown"), "review")


def _keyed(kind: str, identity: str, record: dict, detail: dict) -> Iterator[dict]:
    for ordinal, passage in enumerate(_passages(kind, record, detail)):
        data = json.dumps([kind, identity, ordinal, passage], ensure_ascii=False, sort_keys=True)
        yield {**passage, "key": hashlib.sha256(data.encode()).hexdigest()}


async def _source(principal, kind: str, identity: str):
    # Local imports avoid introducing a cycle while the app registers its routers.
    from routers.conversations import ResearchRef, _resolve_research_ref
    from routers.reviews import get_verification_detail

    if kind not in ("bookmark", "review", "document") or not _label(identity) or identity != identity.strip():
        return None
    try:
        source = await asyncio.to_thread(_resolve_research_ref, ResearchRef(kind=kind, id=identity), principal)
        detail = {}
        if kind == "review":
            detail = await get_verification_detail(identity, principal)
            if detail.get("session_id") != identity:
                return None
        record = source[kind]
        title = _label(record.get("title"), 500)
        if kind == "review" and len(record.get("papers") or []) > 1:
            title = f"딥리뷰 · 논문 {len(record['papers'])}편"
        return title, _keyed(kind, identity, record, detail)
    except HTTPException as exc:
        if exc.status_code not in (400, 404, 410):
            raise
        return None
    except FileNotFoundError:
        return None


def _ranked(passages: Iterator[dict], question: str) -> list[dict]:
    terms = _terms(question)
    for concept in _CONCEPTS:
        if terms.intersection(concept):
            terms.update(concept)

    def score(item):
        extra = " ".join((item.get("section", ""), *item.get("conditions", {}).values()))
        hits = len(terms & _terms(item["text"] + " " + extra)) if terms else 0
        return hits, item["type"] == "table_cell", item["type"] == "verbatim", bool(re.search(r"\d", item["text"]))

    return heapq.nlargest(_MAX_PASSAGES, passages, key=score)


async def collect_evidence(principal, refs: list[dict], question: str) -> list[dict]:
    """Return independent, source-attributed search results in requested order."""
    if not 1 <= len(refs) <= 4:
        raise HTTPException(422, "자료는 한 번에 1~4건을 선택하세요.")
    results = []
    for ref in refs:
        kind, identity = ref.get("kind"), ref.get("id")
        source = await _source(principal, kind, identity)
        row = {"kind": kind, "id": identity, "title": "", "status": "unavailable", "passages": []}
        if source is not None:
            title, passages = source
            selected = await asyncio.to_thread(_ranked, passages, question)
            row.update(title=title, passages=selected, status="ready" if selected else "empty")
        results.append(row)
    return results


def _matching_passages(passages: Iterator[dict], keys: set[str]) -> dict[str, dict]:
    found = {}
    for passage in passages:
        if passage["key"] in keys:
            found[passage["key"]] = passage
            if len(found) == len(keys):
                break
    return found


async def resolve_cards(
    principal, refs: list[dict], *, titles: dict[tuple[str, str], str] | None = None,
) -> list[dict | None]:
    """Recheck ownership and recover only exact live keys, independent of ranking."""
    groups = defaultdict(dict)
    for index, ref in enumerate(refs):
        if (isinstance(ref.get("kind"), str) and isinstance(ref.get("id"), str)
                and isinstance(ref.get("key"), str) and re.fullmatch(r"[0-9a-f]{64}", ref["key"])):
            groups[(ref["kind"], ref["id"])].setdefault(ref["key"], []).append(index)
    result: list[dict | None] = [None] * len(refs)
    for (kind, identity), needed in groups.items():
        source = await _source(principal, kind, identity)
        if source is None:
            continue
        if titles is not None:
            titles[(kind, identity)] = source[0]
        matches = await asyncio.to_thread(_matching_passages, source[1], set(needed))
        for key, passage in matches.items():
            for index in needed[key]:
                result[index] = passage
    return result
