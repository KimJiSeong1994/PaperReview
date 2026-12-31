"""Select verbatim evidence within the per-record character allowance."""

import re

_WORDS = re.compile(r"[A-Za-z][A-Za-z\d-]*|[가-힣]{2,}")
_PARTICLE = re.compile(r"(?:에서|으로|을|를|이|가|은|는|의|과|와)$")
_STOP = frozenset("the and are with how for what was were did this from that which paper 논문 결과 연구 설명 비교 알려".split())
_QUANTITY = re.compile(r"\d\s*(?:\\?%|배|초|명|개|건|문항|ms\b|ms(?=[가-힣])|[x×]\b|fold\b|times\b)", re.I)


def _terms(text: str) -> set[str]:
    terms = {_PARTICLE.sub("", word.lower()) for word in _WORDS.findall(text)}
    return {term for term in terms if len(term) >= 2 and term not in _STOP}


def excerpt(text: str, cap: int, *, question: str = "") -> str:
    """Keep the introduction and conclusion, reserving room for relevant middle evidence.

    Score small overlapping windows, so a number can stay next to its denominator
    even when no sentence boundaries were recovered. Never splice as continuous text.
    At most two omission marks sit outside the character budget.
    """
    text = str(text or "").strip()
    if cap <= 0:
        return ""
    if len(text) <= cap:
        return text
    if cap < 4:
        return text[:cap]

    if question and cap >= 200:
        terms = _terms(question)
        edge = cap // 4
        width = cap - 2 * edge
        step = width // 4
        best = offset = 0
        last = len(text) - edge - width
        for start in range(edge, last + step, step):
            pos = min(start, last)
            window = text[pos:pos + width]
            center = window[step:-step]
            # A term in the middle outweighs unrelated measurements at the edges.
            score = 3 * len(terms & _terms(window)) + len(terms & _terms(center))
            score += int(bool(_QUANTITY.search(window))) + int(bool(_QUANTITY.search(center)))
            if score > best:
                best, offset = score, pos
        if best:
            if offset == edge:
                return text[:edge + width].rstrip() + " … " + text[-edge:].lstrip()
            if offset == last:
                return text[:edge].rstrip() + " … " + text[offset:].lstrip()
            return " … ".join((text[:edge].rstrip(), text[offset:offset + width].strip(), text[-edge:].lstrip()))

    half = cap // 2
    return text[:half].rstrip() + " … " + text[-(cap - half):].lstrip()
