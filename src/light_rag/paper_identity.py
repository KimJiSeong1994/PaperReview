"""Resolve LightRAG records against a single paper-graph snapshot, without guessing citations."""

from collections import Counter, defaultdict
from dataclasses import dataclass
import re

from src.utils.paper_utils import generate_paper_id, normalize_doi, normalize_title
from .entity_extractor import EntityExtractor

# Conservative local heuristic for legacy records without source identifiers.
# Text equality only links the indexed content. It cannot establish publication history.
_MIN_LEGACY_ABSTRACT_CHARS = 128


def paper_text(paper: dict) -> str:
    return "\n\n".join(
        part
        for part in (
            paper.get("title"),
            paper.get("abstract"),
            (paper.get("full_text") or "")[:5000],
        )
        if part
    )


def source_facts(paper: dict) -> dict:
    """Capture identifiers before extraction. Do not strip the arXiv version."""
    identifiers = set()
    for field in ("arxiv_id", "url", "pdf_url"):
        value = str(paper.get(field) or "").strip().lower()
        match = re.fullmatch(
            r"(?:https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|arxiv:\s*)?"
            r"(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?/\d{7})(v\d+)?(?:\.pdf)?/?(?:[?#].*)?",
            value,
        )
        if match:
            identifiers.add((match[1], match[2] or ""))
    versions = {edition for _, edition in identifiers if edition}
    ids = {paper_id for paper_id, _ in identifiers}
    return {
        "doi": normalize_doi(paper.get("doi") or ""),
        "arxiv_id": min(ids, default="") + min(versions, default=""),
        "arxiv_conflict": len(ids) > 1 or len(versions) > 1,
        "version": str(paper.get("version") or "").strip(),
        "year": str(paper.get("year") or paper.get("published_date") or "")[:4],
        "title": normalize_title(paper.get("title") or ""),
    }


@dataclass(frozen=True)
class PaperMatch:
    status: str
    node_id: str | None = None
    basis: str | None = None


class PaperSourceIndex:
    """Index aliases once per loaded graph. A content match does not verify an edition."""

    def __init__(self, graph, chunk_kv: dict):
        self.graph = graph
        self._aliases = defaultdict(set)
        self._chunks: dict[str, dict[int, dict]] = defaultdict(dict)
        self._conflicts = set()
        if graph is not None:
            for node_id, paper in graph.nodes(data=True):
                title = paper.get("title") or ""
                self._aliases[node_id].add(node_id)
                if normalize_title(title) or normalize_doi(paper.get("doi")):
                    self._aliases[generate_paper_id(paper)].add(node_id)
                if title:
                    self._aliases[title[:100].lower().strip().replace(" ", "_")].add(node_id)
        for chunk in chunk_kv.values():
            key = chunk.get("paper_id")
            position = chunk.get("chunk_index")
            if not key:
                continue
            if (
                chunk.get("source_conflict")
                or type(position) is not int
                or position < 0
                or position in self._chunks[key]
            ):
                self._conflicts.add(key)
            else:
                self._chunks[key][position] = chunk

    def resolve(self, paper_id: str) -> PaperMatch:
        candidates = self._aliases.get(paper_id)
        if paper_id in self._conflicts:
            return PaperMatch("conflict")
        if not paper_id or not candidates:
            return PaperMatch("unresolved")
        if len(candidates) != 1:
            return PaperMatch("ambiguous")
        node_id = next(iter(candidates))
        paper = self.graph.nodes[node_id]
        facts = source_facts(paper)
        rows = self._chunks.get(paper_id, {})
        expected = rows.get(0, {}).get("source_facts", {})
        if not isinstance(expected, dict) or expected.get("arxiv_conflict") or facts["arxiv_conflict"]:
            return PaperMatch("conflict")
        if paper_id.startswith("doi:") and normalize_doi(paper_id) != facts["doi"]:
            return PaperMatch("conflict")
        if any(value and facts.get(k) and facts[k] != value for k, value in expected.items()):
            return PaperMatch("conflict")
        if any(value and not facts.get(k) for k, value in expected.items()):
            return PaperMatch("unresolved")
        by_id = bool(
            (paper_id.startswith("doi:") and re.fullmatch(r"10\.\d{4,9}/\S+", facts["doi"]))
            or expected.get("arxiv_id")
        )
        if rows:
            text = paper_text(paper)
            chunks = EntityExtractor.chunk_text(text)
            if len(rows) != len(chunks) or any(
                rows.get(i, {}).get("text") != chunk for i, chunk in enumerate(chunks)
            ):
                if not by_id and len(rows) == 1 and rows.get(0, {}).get("text") == paper.get("title"):
                    return PaperMatch("candidate")
                return PaperMatch("conflict")
            # A legacy key is title-derived. Require all chunks and substantive
            # body text to agree, even when the raw key happens to be a node ID.
            if not by_id and len((paper.get("abstract") or "").strip()) >= _MIN_LEGACY_ABSTRACT_CHARS:
                return PaperMatch("matched", node_id, "chunk_text")
        if by_id:
            return PaperMatch("matched", node_id, "identifier")
        return PaperMatch("candidate")

    def align(self, result: dict) -> dict:
        """Keep only attributable evidence. Merged descriptions need every contributor."""
        matches = {key: self.resolve(key) for key in sorted(set(result.get("paper_ids", [])))}
        selected: dict[str, str] = {}
        refs: dict[str, int] = {}
        aligned = {**result, "source_resolution": dict(Counter(m.status for m in matches.values()))}
        for field in ("chunks", "entities", "relationships"):
            aligned[field] = []
            for item in result.get(field, []):
                keys = [item.get("paper_id")] if field == "chunks" else item.get("source_papers")
                if not keys or any(k not in matches or matches[k].status != "matched" for k in keys):
                    continue
                if field == "chunks":
                    position = item.get("chunk_index")
                    if type(position) is not int:
                        continue
                    stored = self._chunks.get(keys[0], {}).get(position)
                    if not stored or item.get("text") != stored.get("text"):
                        continue
                nodes: dict[str, str] = {}
                for key in sorted(keys):
                    match = matches[key]
                    if match.node_id is None or match.basis is None:
                        raise ValueError("Incomplete source match")
                    nodes[match.node_id] = match.basis
                if len(selected.keys() | nodes.keys()) > 15:
                    continue
                selected.update(nodes)
                for node in nodes:
                    refs.setdefault(node, len(refs) + 1)
                aligned[field].append({**item, "source_refs": sorted(refs[node] for node in nodes)})
        aligned["paper_ids"] = list(selected)
        aligned["match_basis"] = selected
        return aligned
