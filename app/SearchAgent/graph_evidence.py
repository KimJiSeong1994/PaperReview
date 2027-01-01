"""Extract complete, locatable sentences. Cues request review, not semantic verdicts."""

import re
import unicodedata
from dataclasses import dataclass

MAX_EXCERPT = 500
# Provider data is untrusted. Bound work per result, never certify a cut sentence.
MAX_SCAN = 32_000
_BOUNDARY = re.compile(r"""(?<![.!?。！？])[.!?。！？]++["”’')\]]*(?=\s|$)""")
_ABBREVIATION = re.compile(r"\b(?:e\.g|i\.e|et al|fig|dr|vs|prof|no|ref)\.$", re.I)
_QUOTES = re.compile(r'"([^"\n]+)"|“([^”\n]+)”|「([^」\n]+)」')
_STOP = frozenset(
    "a an the to and at of for on is does has with what which that in from was find research study studies how by are results 논문 연구 관련 찾아줘 결과 대한 있는 관한".split()
)
_SUFFIX = re.compile(
    r"(?:에서|으로|에는|까지|부터|보다|에|은|는|이|가|와|과|을|를|의|로|도|만)$"
)
_UNCERTAIN = re.compile(
    r"\b(?:may|might|could|inconclusive|uncertai\w*|unclear|unknown|unproven|"
    r"preliminary|hypothes\w*|speculat\w*|undetermined|unresolved|mixed evidence|"
    r"further (?:work|research|study|validation|testing|studies) (?:is|are) (?:needed|required)|"
    r"(?:not|never) (?:fail(?:ed)? to|without|necessarily)|can(?:not|'t) rule out)\b"
    r"|불확실|불분명|명확하지|확실하지|단정할 수 없|결론을 내리기|확정하기|"
    r"가능성|(?:추가|후속) (?:연구|검증|평가|실험|조사)[이가]? (?:필요|요구)|"
    r"할 수도? 있|될 수도? 있|일 수도? 있|(?:예비|잠정)(?:적| 결과)"
)
_NEGATIVE = re.compile(
    r"\b(?:not(?! (?:only|just|merely)\b)|no(?! (?:less|fewer) than\b)|neither|nor|never|"
    r"cannot|[a-z]+n't|fail(?:s|ed)? to|lack(?:s|ed|ing)?|non[- ]?significant|"
    r"insignificant|insufficient|unable to|ineffective|did worse|worsen(?:s|ed)?|"
    r"without (?:a |any )?(?:significant|evidence|improvement|gain|benefit))\b"
    r"|(?:지|진) (?:않|못)|없(?:다|었|는|음|으|고|어|이 밝혀)|"
    r"못했|못하|못한|실패|미미했|무의미|감소하지|(?:효과|유의성|근거|증거|차이|개선)[이가]? 부족"
)
_CONTINUATION = re.compile(
    r"^(?:however\b|but\b|yet\b|although\b|this (?:effect|finding|result|gain)\b|"
    r"nevertheless\b|in contrast\b|하지만|그러나|반면|다만|그렇지만|이 결과|이 효과)"
)


def _fold(text: str) -> str:
    return " ".join(
        unicodedata.normalize("NFKC", text).casefold().replace("’", "'").split()
    )


def signal_for(text: str) -> str:
    normalized = _fold(text)
    if _UNCERTAIN.search(normalized):
        return "uncertain"
    if _NEGATIVE.search(normalized):
        return "negative"
    return "unmarked"


def _terms(text: str) -> set[str]:
    words = set(re.findall(r"[\w]+(?:[@.+-]\w+)*", _fold(text))) - _STOP
    return {
        _SUFFIX.sub("", word) if len(word) > 2 else word
        for word in words
        if len(word) > 1
    }


def _phrase(text: str, phrase: str) -> bool:
    # An English identifier may have a Korean particle, but R@5 cannot match R@50.
    return bool(
        re.search(
            r"(?<!\w)"
            + re.escape(phrase)
            + r"(?:(?:에서|으로|에는|까지|부터|보다|에|은|는|이|가|와|과|을|를|의|로|도|만))?(?!\w)",
            text,
        )
    )


@dataclass(frozen=True)
class Focus:
    phrases: tuple[str, ...]
    terms: frozenset[str]
    direction: str | None
    bidirectional: bool = False
    comparison: bool = False
    recent: bool = False
    related: bool = False

    @property
    def directions(self) -> tuple[str, ...]:
        if self.bidirectional:
            return ("references", "citing")
        return (self.direction,) if self.direction else ()

    @classmethod
    def parse(cls, query: str):
        phrases = tuple(
            dict.fromkeys(
                _fold(a or b or c)
                for a, b, c in _QUOTES.findall(query)
                if (a or b or c).strip()
            )
        )
        outside = _fold(_QUOTES.sub(" ", query))
        # Direction cues belong to the request, not quoted titles or keywords.
        passive = re.search(r"\bcited by(?:\s+(?:whom|which|what)\b|\s*\?$)", outside)
        forward = passive or re.search(
            r"\bciting\b|\b(?:papers|studies|articles|works) (?:that )?cite\b|\bwho cite[ds]\b|"
            r"\bfollow[- ]?up (?:studies|papers|research|work)\b|후속\s*(?:연구|논문|문헌)|"
            r"피인용\s*(?:논문|문헌|연구|목록)|[을를]\s*인용(?:한|하는|하고 있는)",
            outside,
        )
        backward = re.search(
            r"\b(?:references (?:of|in)|prior work|earlier studies|bibliography of)\b|"
            r"\b(?:does|do|did) .{1,100}? (?:cite|reference)\b|"
            r"선행\s*(?:연구|논문|문헌)|참고\s*문헌|[이가]\s*인용(?:한|하는|하고 있는)",
            outside,
        ) or (not passive and re.search(r"\bcited by \S", outside))
        both = bool(forward and backward) or bool(
            re.search(
                r"(?:선행\s*(?:[·/,]|및|과)\s*후속|후속\s*(?:[·/,]|및|과)\s*선행)\s*(?:연구|논문|문헌)",
                outside,
            )
        )
        comparison = re.search(
            r"비교|대비|차이점|(?:와|과|사이|간) .{0,60}차이|보다.{0,24}(?:좋|낫|나은|우수|높|낮|뛰어)|"
            r"\b(?:compare\w*|comparison|versus|vs|differ(?:s)? from|difference[s]? between|better than)\b",
            outside,
        )
        recent = re.search(
            r"최신|최근|동향|올해|\b(?:latest|recent|newest|trends?|(?:last|past) \d+ (?:months?|years?))\b",
            outside,
        )
        related = re.search(r"관련|유사|\b(?:related|similar)\b", outside)
        direction = (
            None
            if both
            else "citing"
            if forward
            else "references"
            if backward
            else None
        )
        return cls(
            phrases,
            frozenset(_terms(query)),
            direction,
            both,
            bool(comparison),
            bool(recent),
            bool(related),
        )

    def matches(self, text: str) -> set[str]:
        norm = _fold(text)
        return {p for p in self.phrases if _phrase(norm, p)}

    def path_allowed(self, paper: dict) -> bool:
        path = paper.get("graph_path", [])
        return not self.directions or (
            len(path) == 1 and path[0]["direction"] in self.directions
        )

    def score(self, text: str) -> tuple[int, int]:
        return len(self.matches(text)), len(self.terms & _terms(text))


def _sentences(text: str):
    """Yield Python string offsets, including original punctuation and internal whitespace."""
    start = 0
    for boundary in _BOUNDARY.finditer(text, 0, MAX_SCAN):
        end = boundary.end()
        if end == MAX_SCAN and len(text) > end and not text[end].isspace():
            break
        if _ABBREVIATION.search(text[max(start, end - 10) : end]):
            continue
        while start < end and text[start].isspace():
            start += 1
        if start < end:
            yield start, end
        start = end
    if len(text) <= MAX_SCAN:
        tail = text[start:]
        left = start + len(tail) - len(tail.lstrip())
        right = start + len(tail.rstrip())
        if left < right:
            yield left, right


def locate(abstract: str, focus: Focus) -> dict | None:
    """Prefer exact terms and keep a neighboring qualification attached to its claim."""
    best = None
    qualified = []
    best_score = (-1, -1, -1)
    parts = list(_sentences(abstract))
    for i, (start, end) in enumerate(parts):
        text = abstract[start:end]
        if len(text) > MAX_EXCERPT:
            continue
        exact, overlap = focus.score(text)
        if focus.phrases and not exact:
            continue
        signal = signal_for(text)
        if signal != "unmarked" and (exact or overlap):
            qualified.append((start, end, signal))
        mixed = False
        if i + 1 < len(parts):
            left, right = parts[i + 1]
            after = abstract[left:right]
            other_signal = signal_for(after)
            same_target = bool(
                (exact and focus.matches(text) & focus.matches(after))
                or (not focus.phrases and focus.terms & _terms(text) & _terms(after))
            )
            pointed_back = bool(_CONTINUATION.search(_fold(after[:60])))
            if (same_target and signal != other_signal) or (
                pointed_back and other_signal != "unmarked"
            ):
                if right - start > MAX_EXCERPT:
                    if signal == "unmarked":
                        continue
                else:
                    mixed = signal != other_signal and "unmarked" in (
                        signal,
                        other_signal,
                    )
                    end = right
                    text = abstract[start:end]
                    signal = signal_for(text)
        # For equally relevant passages prefer surfacing a caveat to hiding it.
        score = (
            exact,
            int(mixed) * 2 + int(signal != "unmarked" and bool(exact)),
            overlap,
        )
        if score > best_score:
            best_score = score
            best = {
                "start": start,
                "end": end,
                "excerpt": text,
                "signal": signal,
                **({"mixed": True} if mixed else {}),
            }
    if best and best["signal"] == "unmarked" and qualified:
        # Qualifications can occur in the limitations section, well after the main result.
        selected = best["excerpt"]
        anchors = focus.matches(selected)
        topics = focus.terms & _terms(selected)
        for left, right, signal in qualified:
            text = abstract[left:right]
            related = (
                bool(anchors & focus.matches(text))
                if anchors
                else bool(topics) and len(topics & _terms(text)) >= min(2, len(topics))
            )
            if not related:
                continue
            a, b = min(left, best["start"]), max(right, best["end"])
            if b - a > MAX_EXCERPT:
                a, b = left, right
            return {
                "start": a,
                "end": b,
                "excerpt": abstract[a:b],
                "signal": signal,
                "mixed": True,
            }
    return best


def review_reasons(query: str, evidence: list[dict]) -> list[str]:
    focus = Focus.parse(query)
    reasons = []
    if focus.phrases:
        found = set().union(*(focus.matches(e["excerpt"]) for e in evidence))
        if not set(focus.phrases) <= found:
            reasons.append("missing_phrase")
    if focus.directions:
        covered = {
            edge["direction"] for item in evidence for edge in item.get("path", [])
        }
        if not set(focus.directions) <= covered:
            reasons.append("missing_direction")
    signals = {e.get("signal", "unmarked") for e in evidence}
    for signal in ("negative", "uncertain"):
        if signal in signals:
            reasons.append(signal)
    if (len(signals) > 1 and "unmarked" in signals) or any(
        e.get("mixed") for e in evidence
    ):
        reasons.append("mixed_evidence")
    return reasons
