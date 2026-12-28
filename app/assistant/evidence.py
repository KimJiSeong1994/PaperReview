"""Validate references against the evidence actually supplied for this response."""

import re
from collections.abc import Callable, Iterable

# Keep an unfinished citation (including a potential markdown link) for the
# next chunk. All ordinary text continues to stream without line buffering.
_PENDING = re.compile(r"[!\\]?\[[BR]?\d{0,3}\]?$|[!\\]$|`+$")
_TOKEN = re.compile(r"`+|(?<![!\\])\[([BR]?\d{1,3})\](?!\()")


class CitationStream:
    def __init__(self, emit: Callable, allowed: Iterable[str], required: Iterable[int] = ()):
        self.emit = emit
        self.allowed = set(allowed)
        self.missing = {str(n) for n in required}
        self.pending = ""
        self.code = ""

    def _check(self, match: re.Match) -> str:
        marker = match[1]
        if marker is None:
            if not self.code:
                self.code = match[0]
            elif self.code == match[0]:
                self.code = ""
        elif not self.code:
            if marker not in self.allowed:
                return "(출처 확인 필요)"
            self.missing.discard(marker)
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
            labels = ", ".join(f"{n}번" for n in sorted(self.missing, key=int))
            self.emit(f"\n\n※ {labels} 논문은 이 답변에서 근거 인용을 확인하지 못했습니다.")
