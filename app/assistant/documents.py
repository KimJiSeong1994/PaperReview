"""What the assistant reads of a user's own PDF (page texts stored by routers/documents.py)."""

import re
from typing import List, Tuple

DOCUMENT_CONTEXT_CHARS = 120_000
# Shown in place of a PDF exchange wherever another turn reads the conversation.
PRIVATE_QUESTION = "(내 PDF에 대한 질문)"
PRIVATE_ANSWER = "(내 PDF로 답변함)"

_OMITTED = "(참고문헌으로 보여 생략한 부분)"
_PAGE_MARKER = re.compile(r"\[(\s*P\d[\dP,\s~–-]*)\]")
# Blanks within one line only: \s* would rescan a run of newlines from each of its lines.
_REFERENCES = re.compile(
    r"^[^\S\n]*(?:\d+\.?[^\S\n]+)?(?:references|bibliography|참고[^\S\n]*문헌)[^\S\n]*$", re.I | re.M)
_YEAR = re.compile(r"(?<!\d)(?:19|20)\d{2}(?!\d)")
# Years per 1,000 characters: reference pages have several, prose and appendices under two.
_REFERENCE_YEARS = 2.5


def _is_reference_text(text: str) -> bool:
    return len(_YEAR.findall(text)) * 1000 >= _REFERENCE_YEARS * max(len(text), 1)


def _without_references(pages: List[str]) -> List[str]:
    """Drop the last reference list, page by page while the text still looks like one.

    Anything doubtful stays: losing an appendix unnoticed is worse than keeping citations.
    """
    start = next(((i, m[-1].start()) for i in range(len(pages) - 1, -1, -1)
                  if (m := list(_REFERENCES.finditer(pages[i])))), None)
    if start is None:
        return pages
    page, offset = start
    result = list(pages)
    if _is_reference_text(pages[page][offset:]):
        result[page] = pages[page][:offset] + "\n" + _OMITTED
    for number in range(page + 1, len(pages)):
        if not _is_reference_text(pages[number]):
            break
        result[number] = _OMITTED
    return result


def document_context(pages: List[str], limit: int = DOCUMENT_CONTEXT_CHARS) -> Tuple[str, List[int], int]:
    """(text with ``[P1]`` markers, citable page numbers, last page read) within *limit* chars.

    A document that fits is passed whole. A longer one first loses its reference
    list, then its tail; the caller tells the reader where reading stopped.
    """
    if sum(map(len, pages)) > limit:
        pages = _without_references(pages)
    parts: List[str] = []
    cited: List[int] = []
    left = limit
    for number, page in enumerate(pages, start=1):
        text = _PAGE_MARKER.sub(r"(\1)", page.strip())  # only our own markers may name a page
        cut = len(text) > left
        if text[:left]:
            parts.append(f"[P{number}]\n{text[:left]}")
            if text != _OMITTED:
                cited.append(number)
        if cut:  # a page read in part does not count as read
            return "\n\n".join(parts), cited, number - 1
        left -= len(text)
    return "\n\n".join(parts), cited, len(pages)
