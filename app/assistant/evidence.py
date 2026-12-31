"""Validate references against the evidence actually supplied for this response."""

import re
from collections.abc import Callable, Iterable

# Keep an unfinished citation (including a potential markdown link) for the
# next chunk. All ordinary text continues to stream without line buffering.
_PENDING = re.compile(r"[!\\]?\[[BR]?\d{0,3}\]?$|[!\\]?\[P[\dP,\s~–-]{0,60}\]?$|[!\\]$|`+$")
# The second group is a page run a model may write despite the prompt: [P3, P5], [P3–P5].
_TOKEN = re.compile(r"`+|(?<![!\\])\[(?:([BRP]?\d{1,3})|(P\d{1,3}(?:\s*[,~–-]\s*P?\d{1,3})+))\](?!\()")


class CitationStream:
    def __init__(
        self, emit: Callable, allowed: Iterable[str], required: Iterable[int | str] = (),
        *, metadata_only: Iterable[int] = (),
    ):
        self.emit = emit
        self.metadata_only = {str(n) for n in metadata_only}
        self.allowed = set(allowed) - self.metadata_only
        self.missing = {str(n) for n in required}
        self.pending = ""
        self.code = ""
        # Elsewhere [P12] is ordinary text, such as a participant label.
        self.pages = any(marker.startswith("P") for marker in self.allowed)

    def _check(self, match: re.Match) -> str:
        marker = match[1]
        if not self.pages and (match[2] or (marker or "").startswith("P")):
            return match[0]
        if match[2] and not self.code:
            pages = [f"P{n}" for n in re.findall(r"\d+", match[2])]
            if not set(pages) <= self.allowed:
                return "(출처 확인 필요)"
            self.missing.discard("P")
            return "".join(f"[{p}]" for p in pages)
        if marker is None and not match[2]:
            if not self.code:
                self.code = match[0]
            elif self.code == match[0]:
                self.code = ""
        elif not self.code:
            # The existing link lookahead buffers a trailing [n] until its suffix
            # arrives. A known title-only rank in [n]번 is a plain list identifier.
            # Never let it become a citation or satisfy a required reference.
            if marker in self.metadata_only and match.string.startswith("번", match.end()):
                return marker
            if marker not in self.allowed:
                return "(출처 확인 필요)"
            self.missing.discard(marker)
            if marker.startswith("P"):
                self.missing.discard("P")
        return match[0]

    def feed(self, text: str) -> None:
        text = self.pending + text
        tail = _PENDING.search(text)
        if tail:
            text, self.pending = text[:tail.start()], text[tail.start():]
        else:
            self.pending = ""
        if text:
            self.emit(_TOKEN.sub(self._check, text))

    def finish(self) -> None:
        if self.pending:
            self.emit(_TOKEN.sub(self._check, self.pending))
        if self.missing:
            # "P" requires at least one allowed PDF page, not a specific page.
            names = {"B1": "저장 자료", "R1": "딥리뷰", "P": "PDF 쪽"}
            labels = [label for key, label in names.items() if key in self.missing]
            ranks = sorted(int(n) for n in self.missing if n.isdigit())
            if ranks:
                labels.append(", ".join(f"{n}번" for n in ranks) + " 논문")
            self.emit(f"\n\n※ {', '.join(labels)}의 근거 인용을 확인하지 못했습니다.")
