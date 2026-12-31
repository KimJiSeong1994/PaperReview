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


# These cues rank existing sentences. They never supply a missing fact or label.
_METHOD = re.compile(
    r"\b(?:compar\w*|versus|against|baseline\w*|retriev\w*|stor(?:e[ds]?|ing|age)|"
    r"index(?:es|ed|ing)?|encoder\w*|architecture\w*|representations?|frameworks?)\b"
    r"|비교|대조군|기준선|검색|저장|선별|구성|구조", re.I,
)
_STORAGE_QUESTION = re.compile(r"저장(?!한\s*(?:자료|논문|리뷰))|메모리 구조|기억 구조|색인|인덱스|\b(?:stor(?:e|ing|age)|indexing|data structure)\b", re.I)
_STORAGE_DETAILS = re.compile(
    r"\b(?:stor(?:e[ds]?|ing|age)|index(?:es|ed|ing)?|nodes?|database|property graphs?|"
    r"structured (?:information|data|records)|schemas?|backend|tables?)\b|저장|색인|인덱스|노드|데이터베이스|구조화", re.I,
)
_DESIGN = re.compile(
    r"\b(?:evaluat\w*|tested|sample\w*|subset\w*|participants?|subjects?|questions?|patients?|"
    r"cohorts?|datasets?|benchmarks?|protocols?|populations?|conditions?)\b"
    r"|평가|참여자|실험|집단|데이터셋|표본|문항|조건", re.I,
)
_QUALIFIER = re.compile(
    r"\b(?:sparse|dense|hybrid|structured|unstructured|embedding.based|version\w*|"
    r"controlled|randomi[sz]ed|stratified|subgroup\w*|restricted|only|limited to)\b"
    r"|밀집|희소|혼합|정형|구조화|버전|통제|무작위|층화|대상자|한정", re.I,
)


def comparison_conditions(material: list[tuple[int, str, str]], question: str) -> list[dict]:
    """Short, verbatim condition sentences from the abstracts the writer actually sees.

    Give each paper a chance before taking a second sentence from any paper.
    Limit the additional model input and the stored scope even for 50 papers.
    """
    terms = _terms(question)
    candidates = []
    asks_storage = bool(_STORAGE_QUESTION.search(question))
    for rank, title, abstract in material:
        relevance = min(3, len(terms & _terms(title)))
        sentences = {}
        for line in re.split(r"(?<=[.?!。])\s+|\n+", abstract):
            line = line.strip()
            if not (16 <= len(line) <= 360) or " … " in line or line.startswith("…") or line.endswith("…"):
                continue
            if not line.endswith((".", "?", "!", "。")) or "<" in line or ">" in line:
                continue
            method, design = bool(_METHOD.search(line)), bool(_DESIGN.search(line))
            storage = asks_storage and bool(_STORAGE_DETAILS.search(line))
            if not (method or design or storage):
                continue
            score = (3 * relevance + 3 * min(3, len(terms & _terms(line))) + method + design
                     + 5 * storage + 3 * bool(_QUALIFIER.search(line)) + bool(_QUANTITY.search(line)))
            sentences[line] = score
        for order, line in enumerate(sorted(sentences, key=sentences.get, reverse=True)[:2]):
            candidates.append((order, -sentences[line], rank, line))

    chosen = []
    remaining = 1800
    for _, _, rank, line in sorted(candidates):
        if len(line) > remaining:
            continue
        chosen.append({"rank": rank, "text": line})
        remaining -= len(line)
        if len(chosen) == 8:
            break
    return chosen
