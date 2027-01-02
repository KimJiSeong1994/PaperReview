"""Deterministic reading of a researcher's own draft. Nothing here calls a model.

Every finding quotes the draft verbatim so a reader can find the sentence again.
The checks find omissions a machine can see. They never judge whether a claim is true.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from bisect import bisect_right
from collections import Counter
from functools import cached_property

QUOTE_MIN, QUOTE_MAX = 8, 300

_NAMES = {
    "abstract": r"abstract|초록|(?:국문|영문)\s*(?:초록|요약)|요약|요지",
    "limitations": r"limitations?|threats\s+to\s+validity|(?:연구의\s*)?한계|제한점",
    "references": r"references|bibliography|works\s+cited|참고\s*문헌",
    "acknowledgments": r"acknowledge?ments?|감사(?:의\s*(?:글|말))?|사사|謝辭|funding",
    # Only used to find where an abstract ends.
    "body": r"introduction|서론|머리말|들어가며|" + (_KEYWORDS := r"keywords?|key\s*words|index\s+terms|핵심어|주제어|주요어|키워드|색인어"),
    # Usual titles of a first section. A structured abstract uses the same words as labels ("Background",
    # "연구 목적"), so these end an abstract only after it has said something.
    "opening": r"background|motivation|overview|들어가는\s*(?:말|글)|문제(?:의)?\s*제기|연구(?:의)?\s*(?:필요성|배경|목적)|배경",
}
# A roman numeral must be followed by a separator, or "Introduction" would lose its first letter.
# A single capital is the letter of an appendix section: "A Limitations".
_LEAD = re.compile(r"^(?:#{1,6}\s*)?(?:제\s*)?(?:\d{1,2}(?:\.\d{1,2})*|[IVX]{1,4}(?=[.)\s])|[A-Z](?=[.)\s]))?\s*[.)장절]?\s*")
_JOIN = r"\s*(?:및|와|과|and|&|·|,|/)\s*"
_KINDS = {key: re.compile(rf"(?:{name})(?:{_JOIN}.{{1,24}})?|.{{1,24}}{_JOIN}(?:{name})", re.I)
          for key, name in _NAMES.items()}
_ANY_NAME = re.compile("|".join(_NAMES.values()), re.I)  # most lines name no part and are skipped at once
# What opens an abstract: its name alone, or joined to the keywords ("초록 및 핵심어"). A wrapped line of
# prose such as "abstract and concrete nouns." is a joined name too, and must not open one.
_OPENS = r"abstract|(?:국문|영문)\s*(?:초록|요약)|초록"
_ABSTRACT_TITLE = re.compile(rf"(?:{_OPENS})(?:{_JOIN}(?:{_OPENS}|{_KEYWORDS}))?|(?:{_KEYWORDS}){_JOIN}(?:{_OPENS})", re.I)
# "요약" and "요지" also name a closing section, so they open an abstract only on certain terms.
_SUMMARY = re.compile(r"요약|요지")
# The section after an abstract is numbered one, so a title numbered one ends the abstract even when its
# name is not listed above: "1. 연구 배경", "1.서비스 현황", "제1장 방법", "I. Related Work", "1 Related Work",
# "I 서비스 현황". A sentence is not a title: it ends in a period or goes on in lower case.
_SECTION = re.compile(r"(?:제\s*1\s*[장절]\s*|[1I]\.(?!\d)\s*|[1I]\s+(?=[A-Z가-힣]))(?![a-z])\S.{0,40}(?<![.!])")
# After a numbered abstract heading ("1. 초록") the next section is numbered two, so any numbered title ends it.
_NUMBERED = re.compile(r"(?:제\s*\d{1,2}\s*[장절]\s*|(?:\d{1,2}|[IVX]{1,4})\.(?!\d)\s*|(?:\d{1,2}|[IVX]{1,4})\s+(?=[A-Z가-힣]))"
                       r"(?![a-z])\S.{0,40}(?<![.!])")
# "Keywords: a, b", "**핵심어** 가 · 나": the keywords on one line with their name. Dates and contact lines
# that a journal prints after them are not part of the abstract.
_KEYWORD_LINE = re.compile(r"[\W_]*(?:Key\s?[Ww]ords?|KEY\s?WORDS?|Index Terms|핵심어|주제어|주요어|키워드|색인어)(?![가-힣A-Za-z])")
# What ends a reference list besides a recognised heading: a chapter, an appendix.
_AFTER_LIST = re.compile(r"(?:#{1,6}\s*)?(?:제\s*\d{1,2}\s*장|(?:appendi(?:x|ces)|supplementary)\b|부록(?![가-힣]))", re.I)
# One mark after the name. "초록 ........ i" is a line of a contents page, not an abstract.
_INLINE_ABSTRACT = re.compile(r"^[\W_]*(abstract|초록|요약)[\W_]{0,3}(?:[:.\u2014]\s*|-\s+)(?![.\s]*\.)(?=\S)", re.I)
_PLACEHOLDER = re.compile(
    r"\b(?:TODO|TBD|TBA|FIXME|XXX)\b|\?\?|lorem ipsum|\[\s*\?\s*\]|\(\s*\?\s*\)|"
    r"\[\s*(?:citation needed|cite|ref|(?:분석|문헌|인용|기재|수치|출처|보완|확인)\s*필요|추가\s*예정|작성\s*중|미정)[^\]]{0,200}\]",
    re.I,
)
_STRONG = re.compile(
    r"최초(?:로|의|이다)|처음으로|(?:입증|증명)(?:했|하였|한다|된다|되었|됐|할|하는|함)|획기적|압도적|명백(?:히|하)|"
    r"\b(?:first to|for the first time|state-of-the-art|prov(?:e|es|ed|en)|clearly|obviously|dramatically|"
    r"groundbreaking|unprecedented|significantly)\b",
    re.I,
)
_TESTED = re.compile(r"\bp\s*[<=]|유의|±|confidence|신뢰\s*구간", re.I)
_FLOAT = re.compile(r"(?<![\w.])(figures?|figs?\.|tables?|그림|표)\s*(\d{1,2})(?![\d.]*\d)", re.I)
# "Tables 2 and 3", "Figs. 2–4": the numbers after the first one.
_MORE = re.compile(r"\s*(,\s*and|,|and|&|-|–|~)\s*(\d{1,2})(?![\d.]*\d)", re.I)
# "표 2와 3은", "<표 2, 3>", "그림 2·3". "표 2-3" can be one table of chapter 2, so a hyphen is not followed.
_MORE_KO = re.compile(r"\s*(와|과|및|,|·|~)\s*(\d{1,2})(?![\d.]*\d)")
_NUMBER = re.compile(r"(?<![\w.,])\d[\d,]*(?:\.\d+)?")
# A line that is only the page counter of a PDF header or footer: "01 / 29", "Page 3 of 18", "- 12 -".
# A bare number is not one: a table extracted from a PDF has one value on a line. Nor is "91 / 88" in a row of results.
_COUNTER = re.compile(r"(?:page\s*)?\d{1,4}\s*(?:/|of)\s*\d{1,4}|-\s*\d{1,4}\s*-", re.I)
# Leftovers of a writing tool, and text addressed to an automated reader. Venues reject both without review.
_META = re.compile(
    r"as an? (?:ai|large) language model|i hope this helps|(?:certainly|sure)[!,] here|"
    r"here(?:'s| is) (?:the|a|your) (?:revised|updated|rewritten|improved)|"
    r"ignore (?:all )?(?:previous|prior|above) instructions|give (?:this paper )?a positive review|"
    r"AI 언어 모델로서|도움이 되(?:었|셨)기를 바랍니다|(?:수정|요청)(?:한|된|하신) (?:문단|문장|버전|내용)은 다음과 같습니다|"
    r"이전 지시(?:를|사항을) 무시|긍정적(?:인|으로) (?:리뷰|심사|평가)(?:를)? (?:작성|해)",
    re.I,
)
_IDENTITY = re.compile(
    r"github\.com/[\w.-]+|\bour (?:previous|prior|earlier) work\b|\b(?:supported|funded) by\b|\bgrant (?:no|number)|"
    r"(?:필자|저자|우리|본 연구자|본 연구진)(?:들)?의 (?:선행|이전) 연구|지원을 받아|과제\s*번호|연구비",
    re.I)
# Words of a byline. Only looked for before the abstract, where a title page puts them.
_BYLINE = re.compile(r"대학(?!생|원생)(?:교|원)?|연구소|연구원|학과|소속|교수|university|institute|dept\.?|department|professor", re.I)
_EMAIL = re.compile(r"[\w.-]{1,64}@[\w-]{1,64}\.")
_ABSTRACT_MAX = 3000  # an abstract is shorter; a span of this length did not find its end
_FRONT = 2000  # how far the byline search reads: a title page is short, and the search must stay bounded


def squash(text: str) -> str:
    """PDF extraction breaks lines inside sentences, so quotes are compared on one spacing."""
    return " ".join(unicodedata.normalize("NFKC", text).split())


def _title(line: str) -> str:
    rest = _LEAD.sub("", line, count=1).strip(" *_:.<>[]【】〈〉《》")
    return re.sub(r"\s*\([^)]{1,30}\)$", "", rest)  # "참고문헌 (References)"


def _heading(line: str) -> set[str]:
    if len(line) > 80 or not _ANY_NAME.search(line):
        return set()
    rest = _title(line)
    if not rest or len(rest) > 40:
        return set()
    return {key for key, pattern in _KINDS.items() if pattern.fullmatch(rest)}


class Draft:
    """Page texts of one version of a manuscript, on a single spacing."""

    def __init__(self, pages: list[str]):
        self.lines: list[tuple[int, str]] = []  # offset in self.text, line
        self._starts: list[int] = []
        at = 0
        for page in pages:
            self._starts.append(at)
            for line in unicodedata.normalize("NFKC", page).splitlines():
                line = " ".join(line.split())
                if line:
                    self.lines.append((at, line))
                    at += len(line) + 1
        self.text = " ".join(line for _, line in self.lines)
        self.digest = hashlib.sha256(self.text.encode()).hexdigest()

    def page(self, offset: int) -> int:
        return bisect_right(self._starts, offset)

    def locate(self, quote: str) -> int | None:
        """1-based page where a quote starts. None when this version does not contain it."""
        needle = squash(quote)
        at = self.text.find(needle) if len(needle) >= QUOTE_MIN else -1
        return None if at < 0 else self.page(at)

    def around(self, start: int, end: int, width: int = 80) -> str:
        """A verbatim window inside the page of its subject, cut at word boundaries."""
        n = self.page(start)
        last = self._starts[n] - 1 if n < len(self._starts) else len(self.text)
        a = max(self.text.rfind(" ", 0, max(start - width, 0)) + 1, self._starts[n - 1], end - QUOTE_MAX)
        b = self.text.find(" ", min(end + width, len(self.text)))
        return self.text[a:max(end, last if b < 0 else min(b, last))][:QUOTE_MAX]

    def sections(self) -> dict[str, int]:
        """Offset of the first heading of each recognised kind."""
        found: dict[str, int] = {}
        for (offset, _), kinds in zip(self.lines, self._kinds, strict=True):
            for key in kinds:
                found.setdefault(key, offset)
        return found

    @cached_property
    def reference_lists(self) -> list[tuple[int, int]]:
        """Span of each reference list: nothing in one can vouch for a statement of the draft.

        A list runs from its heading to the next recognised heading, so the entry of a contents page
        covers nothing, and a second-language abstract or a second list after it is told apart.
        A heading the rules do not know ("### 연구 문헌", "## 자료와 판본") is read as part of the list.
        """
        # ponytail: a numbered title ("2. 방법") does not end a list, because numbered entries look the same.
        # Only "제2장" and an appendix do. After a per-chapter list, other chapters are read as references
        # until a recognised heading.
        lists, start = [], None
        for (offset, line), kinds in zip(self.lines, self._kinds, strict=True):
            if start is not None and (kinds or _INLINE_ABSTRACT.match(line)
                                      or (len(line) <= 60 and _AFTER_LIST.match(line))):
                lists.append((start, offset))
                start = None
            if "references" in kinds:
                start = offset
        if start is not None:
            lists.append((start, len(self.text)))
        return lists

    @cached_property
    def counters(self) -> list[tuple[int, int]]:
        """Span of each line that is only a page counter."""
        return [(offset, offset + len(line)) for offset, line in self.lines if len(line) <= 20 and _COUNTER.fullmatch(line)]

    def without(self, *groups: list[tuple[int, int]]) -> str:
        """The text with the given spans cut out."""
        pieces, at = [], 0
        for start, end in sorted(span for group in groups for span in group):
            pieces.append(self.text[at:start])  # empty when spans overlap
            at = max(at, end)
        return " ".join([*pieces, self.text[at:]])

    @cached_property
    def _kinds(self) -> list[set[str]]:
        return [_heading(line) for _, line in self.lines]

    def abstracts(self) -> list[tuple[int, int]]:
        """Span of each abstract (one per language): from its heading to the next heading, at most 3,000 characters."""
        return self._spans

    @cached_property
    def _spans(self) -> list[tuple[int, int]]:
        spans, start, section = [], None, _SECTION
        for (offset, line), kinds in zip(self.lines, self._kinds, strict=True):
            inline = _INLINE_ABSTRACT.match(line)
            # The label that opens a structured abstract ("Background") does not end it.
            if start is not None and (kinds - {"opening"} or (kinds and offset > start) or inline or line.startswith("#")
                                      or section.fullmatch(line) or _KEYWORD_LINE.match(line)):
                if offset > start:
                    spans.append((start, min(offset, start + _ABSTRACT_MAX)))
                start = None
            if not inline and "abstract" not in kinds:
                continue
            title = inline.group(1) if inline else _title(line)
            numbered = not inline and re.search(r"[\dIVX제]", _LEAD.match(line).group())
            if _SUMMARY.fullmatch(title):
                # "5. 요약" closes the body, and so does a plain "요약" once the draft has had its abstract.
                if spans or numbered:
                    continue
            elif not inline and not _ABSTRACT_TITLE.fullmatch(title):
                continue  # "요약 및 결론", "abstract and concrete nouns"
            start, section = offset + (inline.end() if inline else len(line) + 1), _NUMBERED if numbered else _SECTION
        if start is not None and start < len(self.text):
            spans.append((start, min(len(self.text), start + _ABSTRACT_MAX)))
        return spans


def _finding(draft, check, severity, comment, start=None, end=None):
    if start is None:
        return {"check": check, "severity": severity, "comment": comment, "quote": "", "page": None}
    return {"check": check, "severity": severity, "comment": comment,
            "quote": draft.around(start, end), "page": draft.page(start)}


def _abstract_numbers(draft):
    """Numbers an abstract states that the body never repeats. Another abstract or a reference cannot vouch."""
    spans = draft.abstracts()
    # A page counter in a footer of the body ("24 / 29") must not vouch for a number of the abstract.
    body = draft.without(spans, draft.reference_lists, draft.counters)
    if not spans or not body.strip():  # an abstract alone has nothing to be compared with
        return
    stated = {m.group().replace(",", "") for m in _NUMBER.finditer(body)}
    seen, starts = set(), [a for a, _ in draft.counters]
    for start, end in spans:
        # The scan ends just past the span: a draft with no digits must not be read to its end per abstract.
        limit = min(end + 40, len(draft.text))
        for match in _NUMBER.finditer(draft.text, start, limit):
            if match.start() >= end:
                break
            value = match.group().replace(",", "")
            year = len(value) == 4 and value[:2] in ("19", "20")
            # A page break inside the abstract leaves the page counter there. It is not a result.
            line = bisect_right(starts, match.start()) - 1
            counter = (value[0] == "0" and "." not in value) or (line >= 0 and match.start() < draft.counters[line][1])
            # A number the length cap cuts in half is not a number of the abstract.
            if match.end() > end or value in seen or year or counter or len(value) < 2 or value in stated:
                continue
            seen.add(value)
            if len(seen) <= 20:
                # A span of full length ran on into the body: the heading after the abstract was not recognised.
                yield _finding(draft, "abstract-number", "minor" if end - start >= _ABSTRACT_MAX else "major",
                               f"초록의 수치({match.group()})가 본문에 없습니다. " + (
                                   "초록의 끝을 찾지 못해 초록 밖의 수치일 수 있습니다." if end - start >= _ABSTRACT_MAX
                                   else "본문의 표나 문장과 같은 값인지 확인하세요."), match.start(), match.end())
    if len(seen) > 20:
        yield _finding(draft, "abstract-number", "minor", f"본문에 없는 초록의 수치가 {len(seen) - 20}개 더 있습니다.")


def _floats(draft):
    # Per table or figure: whether a caption was seen, how often it is named, its first direct mention, its first use.
    seen: dict[tuple[str, str], list] = {}
    for offset, line in draft.lines:
        for match in _FLOAT.finditer(line):
            word = match.group(1).lower().rstrip(".")
            kind = "표" if word in ("table", "tables", "표") else "그림"
            rest = line[match.end():]
            # A caption opens its line. "그림 3에서" and "Figure 3 shows" open a sentence instead.
            # Only a short prefix is read: a long one is prose, and unbounded it would be quadratic.
            lead = "x" if match.start() > 40 else re.sub(r"<[^<>]*>", "", line[:match.start()]).strip("<[(〈《【*_#> ")
            # "Tables 2, 3 agree" and "Table 5, which ..." are sentences too.
            caption = not lead and not word.endswith("s") and not re.match(r"[^\W\d_]|,|\s+[a-z]", rest)
            numbers, at = [match.group(2)], match.end()
            follow = _MORE if word.endswith("s") else _MORE_KO if word in ("표", "그림") else None
            # One mention names at most about forty numbers: "tables 1-99,1-99,..." is not a list of tables.
            while follow and len(numbers) < 40 and (more := follow.match(line, at)):
                first = int(numbers[-1]) + 1 if more.group(1) in "-–~" else int(more.group(2))
                numbers.extend(str(n) for n in range(first, min(int(more.group(2)), first + 39) + 1))
                at = more.end()
            place = (offset + match.start(), offset + match.end())
            for n, number in enumerate(numbers):
                entry = seen.setdefault((kind, number), [False, 0, None, place])
                entry[0] = entry[0] or caption
                entry[1] += 1
                # A number read from a list ("표 1과 2가지", "Tables 1, 95 %") may count something else. It can
                # show that a table is mentioned, but it never proves that a caption is missing.
                if n == 0 and not caption and entry[2] is None:
                    entry[2] = place
    unused = []
    for (kind, number), (captioned, uses, direct, first) in seen.items():
        name = f"{kind} {number}"
        if not captioned:
            if direct:
                yield _finding(draft, "float", "minor",
                               f"본문이 언급한 {name}의 캡션을 찾지 못했습니다. 번호가 맞는지 확인하세요.", *direct)
        elif uses == 1:
            unused.append((name, first))
    if unused:
        # One finding for all of them: some fields discuss a table beside it without citing its number.
        names = ", ".join(name for name, _ in unused[:8]) + (f" 외 {len(unused) - 8}개" if len(unused) > 8 else "")
        yield _finding(draft, "float", "minor",
                       f"본문에서 번호로 가리키지 않는 표와 그림: {names}. 본문이 해석하지 않는 것이 있는지 확인하세요.",
                       *unused[0][1])


def _strong(draft):
    count = Counter()
    for match in _STRONG.finditer(draft.text):
        term = match.group().lower()
        if sum(count.values()) >= 6:
            return
        nearby = draft.text[max(match.start() - 150, 0):match.end() + 150]
        if count[term] or (term == "significantly" and _TESTED.search(nearby)):
            continue
        count[term] += 1
        yield _finding(draft, "strength", "minor",
                       f"강한 표현 ‘{match.group()}’입니다. 제시한 근거가 이 강도를 뒷받침하는지 확인하세요.",
                       match.start(), match.end())


def _capped(draft, pattern, limit, check, comment, more):
    """The first matches as findings, then one line saying how many were left out."""
    matches = list(pattern.finditer(draft.text))
    for match in matches[:limit]:
        # The quote is a window around the match, so the comment names the words that were found.
        yield _finding(draft, check, "major", f"{comment} ‘{match.group()[:40]}’", match.start(), match.end())
    if len(matches) > limit:
        yield _finding(draft, check, "major", more.format(len(matches) - limit))


def _anonymity(draft, sections):
    # ponytail: a word list cannot know the authors' names. The note below says so on every blind draft.
    yield _finding(draft, "anonymity", "minor",
                   "안내: 저자명, 소속, 사사, 연구비 표기는 규칙으로 일부만 찾습니다. 아래에 항목이 없어도 심사용 원고와 파일 정보를 직접 확인하세요.")
    spans = draft.abstracts()
    end = min(spans[0][0] if spans else 600, _FRONT)
    title = len(draft.lines[0][1]) if draft.lines else 0  # "대학 교육", "교수 학습" are words of a title
    if front := _EMAIL.search(draft.text, 0, end):
        yield _finding(draft, "anonymity", "major", "초록 앞에 전자우편 주소가 있습니다.", front.start(), front.end())
    elif front := _BYLINE.search(draft.text, title, end):
        # "과학과 기술", "A대학교 신입생을 중심으로": the same words are common in subtitles, so this is only a prompt.
        yield _finding(draft, "anonymity", "minor", "초록 앞에 저자나 소속으로 보일 수 있는 표기가 있습니다. 부제의 일부면 무시하세요.",
                       front.start(), front.end())
    if "acknowledgments" in sections:
        at = sections["acknowledgments"]
        yield _finding(draft, "anonymity", "major", "익명 심사용 원고에 감사의 글이나 연구비 표기 절이 있습니다.", at, at)
    for n, match in enumerate(_IDENTITY.finditer(draft.text)):
        if n == 4:
            break
        yield _finding(draft, "anonymity", "minor", "저자를 드러낼 수 있는 표현입니다. 익명 심사 규정을 확인하세요.",
                       match.start(), match.end())


def lint(draft: Draft, *, blind: bool = False) -> list[dict]:
    """Omissions visible without judgement: leftovers, numbers that lost their source, missing parts.

    The vocabularies are short lists. An empty result never means the draft has none of these.
    """
    sections = draft.sections()
    findings = [
        *_capped(draft, _PLACEHOLDER, 8, "placeholder", "완성하지 않은 자리 표시가 남아 있습니다.",
                 "자리 표시가 {}곳 더 있습니다."),
        *_capped(draft, _META, 4, "meta-text",
                 "작성 도구가 남긴 문구이거나 자동 독자를 향한 문구로 보입니다. 제출 전에 지우세요.",
                 "같은 종류의 문구가 {}곳 더 있습니다."),
        *_abstract_numbers(draft),
    ]
    if "abstract" not in sections and not draft.abstracts():
        findings.append(_finding(draft, "section", "minor", "초록 제목을 찾지 못했습니다. 제목 표기가 다르면 무시하세요."))
    if "references" not in sections:
        findings.append(_finding(draft, "section", "minor", "참고문헌 절을 찾지 못했습니다. 제목 표기가 다르면 무시하세요."))
    if "limitations" not in sections:
        # A reference title or "선행 연구의 한계" can contain the word, so the word alone only softens the finding.
        worded = re.search(r"한계|제한점|limitation|threats to validity", draft.without(draft.reference_lists), re.I)
        findings.append(_finding(draft, "section", "minor" if worded else "major",
                                 "한계를 다룬 절 제목을 찾지 못했습니다. 본문에서 이 연구의 한계를 밝혔으면 무시하세요." if worded
                                 else "연구의 한계를 밝힌 서술을 찾지 못했습니다."))
    findings.extend(_floats(draft))
    findings.extend(_strong(draft))
    if blind:
        findings.extend(_anonymity(draft, sections))
    return findings


def ledger(claims: list[dict], keys: set[str], draft: Draft | None) -> list[dict]:
    """Claims that nothing supports yet, or whose support is gone."""
    def note(severity, comment, claim=""):
        return {"check": "claim", "severity": severity, "comment": comment, "quote": "", "page": None, "claim": claim}

    if draft and not claims:
        return [note("minor", "핵심 주장을 적어 두면 검토 팀이 주장마다 근거를 대조할 수 있습니다.")]
    findings = []
    for n, claim in enumerate(claims, 1):
        # The quote only shows where the draft states the claim. It is not evidence for it.
        if not claim["evidence"] and not claim.get("support"):
            findings.append(note("major", f"주장 {n}: 뒷받침하는 근거를 적지 않았습니다. "
                                          "근거 노트의 근거를 연결하거나 내 자료의 근거(표 번호, 결과 파일)를 적으세요.", claim["id"]))
        if draft and not claim["quote"]:
            findings.append(note("minor", f"주장 {n}: 원고에서 이 주장을 밝힌 문장을 연결하지 않았습니다.", claim["id"]))
        if draft and claim["quote"] and draft.locate(claim["quote"]) is None:
            findings.append(note("major", f"주장 {n}: 밝힌 문장을 현재 원고에서 찾지 못했습니다. 판본이 바뀌었는지 확인하세요.", claim["id"]))
        gone = sum(key not in keys for key in claim["evidence"])
        if gone:
            findings.append(note("minor", f"주장 {n}: 연결한 근거 {gone}건이 근거 노트에 없습니다.", claim["id"]))
    return findings
