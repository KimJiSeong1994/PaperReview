"""The draft checks quote the manuscript verbatim and stay silent when a part is present."""
import time

from app.assistant.manuscript_text import Draft, ledger, lint

PAGES = [
    "# 도서관 야간 개방의 효과\n\n## 초록\n이 연구는 설문 응답 1,284건을 분석했다. 야간에 방문한 응답자는 53%였고\n"
    "일치도는 0.61이었다. 2025년 회의를 포함한다.\n\n핵심어: 책임, 인공지능\n\n## 1. 서론\n"
    "이 연구는 최초로 개방 효과를 입증했다. [문헌 필요: 이용 통계 연보]",
    "## 3. 결과\n응답은 모두 1,284건이다. <표 1>은 분포를 보여 준다.\n\n표 1. 시간대별 분포\n\n"
    "표 2. 쓰이지 않는 표\n\n표 4. 역시 쓰이지 않는 표\n\n그림 3에서 추세를 볼 수 있다.\n\n## 결론 및 한계\n표본은 한 도서관에 한정된다.\n\n## 참고문헌\n이용 통계 연보 (2020).",
]


def _checks(findings):
    return sorted((f["check"], f["comment"].split(". ")[0].rstrip(".")) for f in findings)


def test_lint_reports_only_omissions_and_quotes_verbatim():
    draft = Draft(PAGES)
    findings = lint(draft)
    assert _checks(findings) == [
        ("abstract-number", "초록의 수치(0.61)가 본문에 없습니다"), ("abstract-number", "초록의 수치(53)가 본문에 없습니다"),
        ("float", "본문에서 번호로 가리키지 않는 표와 그림: 표 2, 표 4"),  # unused tables share one finding
        ("float", "본문이 언급한 그림 3의 캡션을 찾지 못했습니다"),
        ("placeholder", "완성하지 않은 자리 표시가 남아 있습니다"),
        ("strength", "강한 표현 ‘입증했’입니다"), ("strength", "강한 표현 ‘최초로’입니다"),
    ]
    # 1,284 recurs in the results and 2025 is a year, so neither is reported.
    assert all(f["quote"] in draft.text and draft.locate(f["quote"]) == f["page"] for f in findings)
    assert {f["page"] for f in findings if f["check"] == "float"} == {2}


def test_quotes_survive_line_breaks_but_not_edits():
    draft = Draft(["The model improves\nrecall by a wide   margin.", "Second page text here."])
    assert draft.locate("improves recall by a wide margin") == 1
    assert draft.locate("Second page text") == 2
    assert draft.locate("improves precision by a wide margin") is None
    assert draft.locate("recall") is None  # too short to identify one place
    assert Draft(["The model improves recall by a wide margin.", "Second page text here."]).digest == draft.digest
    # The window always holds its subject, however far the nearest space is.
    long = Draft(["가" * 500 + " [?] 끝"])
    assert "[?]" in next(f["quote"] for f in lint(long) if f["check"] == "placeholder")


def test_missing_parts_and_blind_review():
    bare = Draft(["Routing Study\nJane Doe, Example University\nIntroduction\n"
                  "We study routing. See github.com/someone/project for our previous work.\n"
                  "Acknowledgments\nWe thank our sponsor."])
    leftover = lint(Draft(["Certainly! Here is the revised abstract. " + "We study routing. " * 20]))
    assert [(f["check"], f["severity"], f["quote"][:9]) for f in leftover if f["check"] == "meta-text"] == [("meta-text", "major", "Certainly")]
    assert {(f["check"], f["severity"]) for f in lint(bare)} == {("section", "minor"), ("section", "major")}
    blind = [f for f in lint(bare, blind=True) if f["check"] == "anonymity"]
    # A standing note that names are not checked, the byline, the acknowledgments, then two phrases.
    # Words of an affiliation also occur in subtitles, so only the acknowledgments section is major.
    assert [(f["severity"], bool(f["quote"])) for f in blind] == [
        ("minor", False), ("minor", True), ("major", True), ("minor", True), ("minor", True)]
    assert "University" in blind[1]["quote"] and "Introduction" not in {f["quote"] for f in blind}
    # The word in a reference title or about other work does not count as stating a limitation heading.
    worded = lint(Draft(["Introduction\n선행 연구의 한계를 넘는다.\n" + "본문이다. " * 30 + "\nReferences\n[1] Limitations of X."]))
    assert [(f["severity"], f["comment"][:9]) for f in worded if "한계" in f["comment"]] == [("minor", "한계를 다룬 절 ")]


def test_inline_abstract_and_roman_headings():
    draft = Draft(["Abstract— Accuracy rose to 91.67% on 24 questions.\nI. Introduction\nWe test reranking.\n"
                   "V. Limitations\nOne corpus.\nReferences\n[1] A."])
    assert [f["comment"].split(")")[0] for f in lint(draft)] == ["초록의 수치(91.67", "초록의 수치(24"]


def test_one_abstract_cannot_vouch_for_the_other():
    text = ("## 초록\n응답 977건을 분석했다.\n\n## Abstract\nWe analysed 977 responses.\n\n## 1. 문제 제기\n"
            "응답은 모두 983건이다. " + "본문이다. " * 20 + "\n\n## 참고문헌\nKim (2020), p. 977.")
    found = [f for f in lint(Draft([text])) if f["check"] == "abstract-number"]
    assert [f["comment"].split(")")[0] for f in found] == ["초록의 수치(977"]
    # A heading right after the abstract heading (a contents page) does not swallow the next section.
    contents = "Abstract\nIntroduction\nWe used 57 items in the study. " + "Body text. " * 20 + "\nReferences\n[1] A."
    assert not [f for f in lint(Draft([contents])) if f["check"] == "abstract-number"]
    # 【참고문헌】, "참고문헌 (References)" and 국문요약 are headings too.
    marked = lint(Draft(["국문요약\n값은 12이다.\n【서론】\n값은 12이다. " + "본문. " * 20 + "\n연구의 한계\n하나다.\n참고문헌 (References)\n[1] A."]))
    assert not [f for f in marked if f["check"] == "section"]


def test_caption_styles_and_plural_mentions():
    english = ("Introduction\nAs Tables 2 and 3 show, and Figs. 4-6 confirm, Table 1 and Fig. 1 agree.\n"
               "Table 1 Comparison of models\nFig. 1 Overview of the system\nTable 2. A\nTable 3. B\n"
               "Figure 4: C\nFigure 5: D\nFigure 6: E\nLimitations\nNone.\nReferences\n[1] A.")
    assert not [f for f in lint(Draft([english])) if f["check"] == "float"]
    # Placeholders the first list missed, and a count of those left out.
    many = lint(Draft(["서론 [인용 필요] [기재 필요] [미정: 표본 수] " + "[확인 필요] " * 9]))
    assert [f["comment"] for f in many if f["check"] == "placeholder"][-1] == "자리 표시가 4곳 더 있습니다."


def test_a_hostile_page_is_read_in_milliseconds():
    started = time.perf_counter()
    lint(Draft(["< 표 1 " * 3333]), blind=True)
    lint(Draft(["<" * 2000 + " 그림 1" * 400]), blind=True)
    assert time.perf_counter() - started < 1.0
    # The byline search reads a bounded front part, however late the abstract heading comes.
    started = time.perf_counter()
    lint(Draft(["a" * 19900] * 10 + ["Abstract\nx 12\nIntroduction\ny"]), blind=True)
    lint(Draft(["\u33ff" * 19990]), blind=True)  # one character that NFKC expands to four
    assert time.perf_counter() - started < 1.0
    # Many abstract headings over text without digits, and ranges that name thousands of tables.
    started = time.perf_counter()
    lint(Draft([("초록\nx\n" * 4000)[:20000]] * 10), blind=True)
    ranges = lint(Draft([("tables 1-99," * 1700)[:20000]] * 10), blind=True)
    assert time.perf_counter() - started < 4.0 and len(ranges) < 120


def _numbers(pages):
    return [f["comment"].split(")")[0] for f in lint(Draft(pages)) if f["check"] == "abstract-number"]


def test_ordinary_layouts_raise_no_false_findings():
    sentence = "We reached 91.7 on 120 items."
    # A contents page names "References" before the body: the body still vouches for the abstract.
    contents = "Contents\nAbstract\nIntroduction\nResults\nLimitations\nReferences"
    assert _numbers([contents, f"Abstract\n{sentence}\nIntroduction\nText.\nResults\n{sentence}\nReferences\n[1] A."]) == []
    # A closing section is not a second abstract, and it can vouch for the first.
    closing = "## 초록\n일치도는 0.61이다.\n## 1. 서론\n본문이다.\n## 요약 및 결론\n일치도는 0.61이다. 방문이 31% 늘었다.\n"
    assert _numbers([closing]) == [] and _numbers([closing.replace("요약 및 결론", "5. 요약")]) == []
    assert _numbers(["Abstract\nWe test.\nIntroduction\nAbstract-level features gave 73.2 points.\nReferences"]) == []

    def floats(text):
        return [f["comment"].split(". ")[0] for f in lint(Draft([text])) if f["check"] == "float"]
    captions = "Table 1. A\nTable 2. B\nTable 3. C\n표 2. 가\n표 3. 나\n"
    assert floats("Tables 1, 2, and 3 agree.\n" + captions.replace("표 2. 가\n표 3. 나\n", "")) == []
    assert floats("표 2와 3은 같다.\n표 2. 가\n표 3. 나\n") == []
    # "3개" counts libraries, and a sentence that opens with a table is not its caption.
    assert floats("표 2와 3개 도서관을 비교했다.\n표 2. 가\n") == []
    assert floats("Table 5, which we discuss later, is large.") == ["본문이 언급한 표 5의 캡션을 찾지 못했습니다"]
    # A title may speak of students and teaching. A byline line after it is still reported.
    title = "대학생의 생성형 AI 사용 인식과 교수 학습 연구\n{}초록\n본문 요약이다.\n서론\n본문이다."
    def byline(text):
        return [f["comment"][:12] for f in lint(Draft([text]), blind=True) if f["check"] == "anonymity" and f["quote"]]
    assert byline(title.format("")) == []
    assert byline(title.format("홍길동 (한국대학교 사회학과)\n")) == ["초록 앞에 저자나 소속"]
    assert byline(title.format("someone@example.org\n")) == ["초록 앞에 전자우편 주"]
    # A numbered abstract heading still hides the abstract from the byline search.
    assert byline("제목\n1. 초록\n교수 학습 과정을 분석했다.\n서론\n본문이다.") == []


def test_abstract_headings_and_what_may_vouch_for_a_number():
    body = "\n서론\n응답 983건을 분석했다.\n"
    for heading in ("1. 초록", "초록 및 핵심어", "Abstract and Keywords", "국문요약", "요약"):
        assert _numbers([f"제목\n{heading}\n응답 977건을 분석했다.{body}참고문헌\n[1] 가."]) == ["초록의 수치(977"], heading
    # A reference list cannot vouch, whether an English abstract or a second list follows it.
    first = f"제목\n초록\n응답 977건을 분석했다.{body}참고문헌\nKim (2020), p. 977.\n"
    assert _numbers([first + "Abstract\nWe analysed 977 responses."]) == ["초록의 수치(977"]
    assert _numbers([first + "References\n[1] Kim."]) == ["초록의 수치(977"]
    # After the abstract, a plain "요약" section or line is a closing summary of the body.
    ending = "제목\n초록\n응답을 분석했다.\n서론\n본문이다.\n{}방문이 31% 늘었다.\n참고문헌\n[1] 가."
    assert _numbers([ending.format("요약\n")]) == [] and _numbers([ending.format("요약: ")]) == []
    # A contents page whose titles the rules do not know, in either language.
    sentence = "We reached 91.7 on 120 items."
    english = "Contents\nAbstract\n1 Background\n2 Methods\n3 Results\nReferences"
    assert _numbers([english, f"Abstract\n{sentence}\n1 Background\nText.\n3 Results\n{sentence}\nReferences\n[1] A."]) == []
    korean = "목차\n초록\n연구의 필요성\n결과\n한계\n참고문헌"
    paper = "초록\n응답 977건을 분석했다.\n연구의 필요성\n이용자는 53명이었다.\n결과\n응답은 977건이다.\n한계\n없다.\n참고문헌\n[1] 가."
    assert _numbers([korean, paper]) == []
    # A title numbered one ends the abstract even when its name is unknown, so the first section is body text.
    for title in ("1. 연구 배경", "1. Background", "제1장 연구 설계", "I. Related Work", "1 Related Work", "1.서비스 현황",
                  "1 서비스 현황", "\u2160 서비스 현황", "1. 공공 도서관은 왜 밤에 문을 여는가?"):
        text = f"초록\n응답 977건을 분석했다.\n{title}\n이용자는 53명이었다. 비율은 31%였다.\n2. 방법\n응답은 977건이다."
        assert _numbers([text]) == [], title
    # A sentence or a list item that starts with a number does not end it.
    assert _numbers(["초록\n도서관\n12 곳의 응답 977건을 분석했다.\n서론\n본문이다."]) == ["초록의 수치(12", "초록의 수치(977"]
    listed = "초록\n이 연구의 결과는 다음과 같다\n1) 만족도가 높아졌고\n2) 응답 977건에서 확인했다.\n서론\n응답은 983건이다."
    assert _numbers([listed]) == ["초록의 수치(977"]
    assert _numbers(["Abstract\nWe ran a study with\n53 Korean participants who rated\n977 items in total.\nIntroduction\nText."]) \
        == ["초록의 수치(53", "초록의 수치(977"]
    # A numbered abstract is followed by section two.
    for first, second in (("1. 초록", "2. 서비스 현황"), ("1 Abstract", "2 Related Work"), ("I. 초록", "II. 서비스 현황")):
        assert _numbers([f"{first}\n응답 977건.\n{second}\n이용자는 53명이었다.\n3. 결과\n응답은 977건이다."]) == [], first
    # Keywords on one line with their name end the abstract: what a journal prints after them is not a result.
    for keywords, front in (("Keywords: chatbot, survey", "Received: 12 March 2024\nAccepted: 27 May 2024"),
                            ("주제어: 도서관, 야간 개방", "* 교신저자: 홍길동 (02-880-1234)"),
                            ("**핵심어** 도서관 · 야간 개방", "투고일 2026. 3. 12. 심사일 2026. 4. 27."),
                            ("Keywords Chatbot · Survey", "Citation: J. Lib. 2024, 14, 1234.")):
        text = f"초록\n응답 977건을 분석했다.\n{keywords}\n{front}\n1. 서론\n응답은 977건이다."
        assert _numbers([text]) == [], keywords
    assert _numbers(["Abstract\nWe chose the\nkeywords from 977 items.\nIntroduction\nText."]) == ["초록의 수치(977"]
    # The page counter of a footer in the body does not vouch for a number of the abstract.
    assert _numbers(["초록\n방문이 24% 늘었다.\n서론\n방문이 31% 늘었다.\n24 / 29\n결론\n끝."]) == ["초록의 수치(24"]
    # A pair of results is not a page counter: it vouches in the body and is checked in the abstract.
    assert _numbers(["Abstract\nAccuracy was 91 and F1 was 88.\nIntroduction\nText.\nOurs 91 / 88\nReferences"]) == []
    assert _numbers(["Abstract\nIt solved 12 / 40 tasks.\nIntroduction\nText."]) == ["초록의 수치(12", "초록의 수치(40"]
    # The labels of a structured abstract are not the first section.
    for label, method in (("Background", "Methods"), ("연구 목적", "연구 방법"), ("[배경 및 목적]", "[방법]")):
        text = f"초록\n{label}\n이용이 늘고 있다.\n{method}\n응답 977건을 분석했다.\n서론\n응답은 983건이다."
        assert _numbers([text]) == ["초록의 수치(977"], label
    # A contents page with dot leaders: its page numbers are not numbers of an abstract.
    leaders = "목차\n초록 " + "." * 60 + " i\n서론 " + "." * 60 + " 12\n결과 " + "." * 60 + " 27\n참고문헌 " + "." * 60 + " 45"
    assert _numbers([leaders, "초록\n응답 977건을 분석했다.\n서론\n응답은 977건이다.\n참고문헌\n[1] 가."]) == []
    # When the end of an abstract is not found, the span runs on into the body and its numbers are only a prompt.
    unknown = "초록\n응답 977건을 분석했다.\n관련 서비스 현황\n이용자는 53명이었다. " + "본문이다. " * 600 + "\n결과\n응답은 977건이다."
    assert [(f["severity"], f["comment"].split(")")[0]) for f in lint(Draft([unknown])) if f["check"] == "abstract-number"] \
        == [("minor", "초록의 수치(53")]
    # A wrapped line of prose that happens to join the word to another is not an abstract heading.
    prose = "Abstract\nWe test.\nIntroduction\nWe compare\nabstract and concrete nouns.\nThe set has 53 pairs.\nReferences"
    assert _numbers([prose]) == [] and _numbers([prose.replace("abstract and concrete nouns.", "concrete and abstract.")]) == []
    # A PDF page footer inside the abstract is not a result, and a decimal below one still is.
    footer = "초록\n일치도는 0.61이고 12곳 가운데 8곳(8/12)에서 늘었다.\n{}\n연구 개정판 · 2027. 1. 2.\n1. 서론\n본문이다."
    for counter in ("01 / 29", "Page 11 of 29", "- 01 -"):
        assert _numbers([footer.format(counter)]) == ["초록의 수치(0.61", "초록의 수치(12"], counter
    # An appendix after the references is not part of the list: a limitation stated there counts.
    paper = "Abstract\nWe test.\nIntroduction\nText.\nReferences\n[1] A.\n{}\nOur corpus is small, which is a limitation."
    def limits(text):
        return [f["severity"] for f in lint(Draft([text])) if f["check"] == "section"]
    assert limits(paper.format("A Limitations")) == [] and limits(paper.format("Appendix B: Limitations")) == ["minor"]
    assert limits(paper.format("[2] B.")) == ["major"]
    # Subheadings inside the list do not end it.
    grouped = "## 초록\n응답 977건을 분석했다.\n## 1. 서론\n본문이다.\n## 참고문헌과 자료\n### 연구 문헌\n- Kim (2020), p. 977.\n## 자료와 판본\n- PDF 977쪽."
    assert _numbers([grouped]) == ["초록의 수치(977"]
    # A reference list at the end of a chapter does not swallow the next chapter.
    chapters = "초록\n응답 977건을 분석했다.\n서론\n본문이다.\n참고문헌\n[1] 가.\n제 2 장 결과\n응답은 977건이다.\n참고문헌\n[1] 나, 983쪽."
    assert _numbers([chapters]) == [] and _numbers([chapters.replace("응답은 977건", "응답은 983건")]) == ["초록의 수치(977"]
    # Many unmatched numbers are reported as twenty findings and one count.
    many = lint(Draft(["초록\n" + " ".join(str(n) for n in range(100, 160)) + "\n서론\n본문이다."]))
    assert [f["comment"] for f in many if f["check"] == "abstract-number"][20:] == ["본문에 없는 초록의 수치가 40개 더 있습니다."]


def test_a_number_read_from_a_list_never_proves_a_missing_caption():
    def floats(text):
        return [f["comment"].split(". ")[0] for f in lint(Draft([text + "\n표 1. 가\n"])) if f["check"] == "float"]
    for sentence in ("표 1과 2가지 기준을 썼다.", "표 1과 10 명의 응답을 보았다.", "표 1, 95 %였다.", "표 1, 12,345건이다."):
        assert floats(sentence) == [], sentence
    for sentence in ("<표 1, 2>는 같다.", "[표 1, 2]를 보라.", "표 1과 2로 나눴다.", "표 1·2는 같다."):
        assert floats(sentence + "\n표 2. 나") == [], sentence
    assert floats("표 1과 표 3을 보라.") == ["본문이 언급한 표 3의 캡션을 찾지 못했습니다"]


def test_a_claim_needs_evidence_not_only_its_own_sentence():
    draft = Draft(PAGES)
    claim = {"id": "c1", "text": "야간 개방은 방문을 늘렸다", "evidence": [], "quote": "응답은 모두 1,284건이다."}
    assert [f["severity"] for f in ledger([claim], set(), draft)] == ["major"]
    assert ledger([{**claim, "support": "표 1; results/visits.tsv"}], set(), draft) == []
    assert [f["severity"] for f in ledger([{**claim, "quote": "", "evidence": ["k"]}], set(), draft)] == ["minor", "minor"]
