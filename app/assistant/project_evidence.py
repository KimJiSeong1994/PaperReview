"""Extract quoted passages from explicit, currently owned project sources.

Keys name a location and its contents, never an offset in a ranked result. The
project can retain a key; retrieving the text always requires fresh access.
"""
import asyncio
from collections import Counter, defaultdict
from collections.abc import Iterator
from decimal import Decimal
import hashlib
import json
import re
import unicodedata

from fastapi import HTTPException

from app.assistant.excerpts import _terms

_MAX_TEXT = 520
_MAX_PASSAGES = 6
_CONDITIONS = ("dataset", "split", "model", "budget", "protocol")
# Ranking cues only. A concept earns credit once, even if several aliases are present.
_CONCEPTS = (
    ("비용", "cost", "costs", "price"), ("지연", "지연시간", "응답시간", "latency"),
    ("정확도", "정답률", "accuracy"), ("재현율", "회수율", "recall"), ("정밀도", "precision"),
    ("한계", "제약", "limitation", "limitations"), ("데이터셋", "dataset", "datasets"),
    ("토큰", "tokens", "token"), ("모델", "모형", "model", "models"),
    ("처리량", "throughput"), ("예산", "budget"), ("표본", "sample", "samples"),
    ("실험", "experiment", "experiments"), ("검정력", "power"), ("유의성", "significance"),
    ("기준선", "baseline"), ("질의", "질문", "query", "queries", "question", "questions"),
    ("검색", "retrieval", "retrieve", "search"), ("재정렬", "재순위화", "rerank", "reranking", "re-ranking"),
    ("후보", "후보군", "candidate", "candidates"), ("색인", "인덱스", "index", "indexing"),
    ("문서", "document", "documents"), ("인용", "citation", "citations"),
    ("근거", "evidence"), ("그래프", "graph", "graphs"), ("지식", "knowledge"),
    ("커뮤니티", "community", "communities"), ("요약", "summary", "summarization"),
    ("임베딩", "embedding", "embeddings"), ("어텐션", "attention"),
)
_ALIAS = {word: group[0] for group in _CONCEPTS for word in group}
# Preserve complete scientific qualifiers (e.g. 3.1%, 8k, v2.1, Recall@5).
_TOKEN = re.compile(r"[a-z0-9]+(?:[._/@:=+-][a-z0-9]+)*(?:%p?)?")
_LATENCY = re.compile(r"\bresponse[- ]+times?\b|(?:응답|지연)\s+시간")
_PARTICLES = re.compile(r"(?<=[가-힣])(?:에서는|에서의|에서도|으로는|으로도|들과|들의|까지|이나|이나마|보다|에도|마다|에는)(?![가-힣])")


def _features(text: str, *, identifiers=True, fragments=True):
    normalized = unicodedata.normalize("NFKC", text).casefold()
    # A generic mention of time must not rank as a query for response time.
    normalized = _LATENCY.sub(" latency ", normalized)
    ascii_only = normalized.isascii()
    words = _terms(normalized if ascii_only else _PARTICLES.sub("", normalized))
    concepts = {_ALIAS.get(word, word) for word in words}
    # Recover joined technical nouns only when both sides are known words.
    for word in words:
        if 4 <= len(word) <= 16 and "가" <= word[0] <= "힣":
            for i in range(2, len(word) - 1):
                left, right = word[:i], word[i:]
                if left in _ALIAS and right in _ALIAS:
                    concepts.update((_ALIAS[left], _ALIAS[right]))
                    break
    numbers = {word for word in _TOKEN.findall(normalized) if any(c.isdigit() for c in word)} if identifiers else set()
    # Weak support for whitespace and inflection differences. Never fuzzy-match digits.
    grams = set()
    if fragments and not ascii_only:
        joined = re.sub(r"(?<=[가-힣])\s+(?=[가-힣])", "", normalized)
        grams = {w[i:i+3] for w in re.findall(r"[가-힣]{3,}", joined) for i in range(len(w)-2)}
    return concepts, numbers, grams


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


def _ranked(passages: Iterator[dict], question: str, *, limit: int = _MAX_PASSAGES) -> list[dict]:
    if type(limit) is not int or not 1 <= limit <= 24:
        raise ValueError("근거 후보 수는 1~24개 범위여야 합니다.")
    terms, ids, grams = _features(question)

    def score(item):
        body, numbers, fragments = _features(item["text"], identifiers=bool(ids), fragments=bool(grams))
        extra = " ".join((item.get("section", ""), item.get("table", ""), *item.get("conditions", {}).values()))
        metadata, qualifiers, _ = _features(extra, identifiers=bool(ids), fragments=False)
        matched = len(terms & body)
        exact = len(ids & (numbers | qualifiers))
        context = len((terms - body) & metadata)
        # Source location is a hint; the passage itself should support the question.
        points = 5 * matched + 4 * exact + min(3, context) + min(2, len(grams & fragments))
        return points, exact, item["type"] == "table_cell", item["type"] == "verbatim"

    # Keep only the current best candidates and their original keys. Repeated PDF
    # headers must not crowd out distinct evidence. Never collapse table rows.
    top = {}
    for pos, item in enumerate(passages):
        key = (item.get("paper_id"), " ".join(item["text"].split())) if item["type"] == "document" else pos
        if key in top:
            continue
        top[key] = (score(item), -pos, item)
        if len(top) > limit:
            del top[min(top, key=top.get)]
    return [row[2] for row in sorted(top.values(), reverse=True)]


async def collect_evidence(principal, refs: list[dict], question: str, *, limit: int = _MAX_PASSAGES) -> list[dict]:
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
            selected = await asyncio.to_thread(_ranked, passages, question, limit=limit)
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
