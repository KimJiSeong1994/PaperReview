"""EvoKG experience store: append-only writes, task-filtered bundles, derived mastery and targets."""

import io
import json

import pytest

from tools import evokg

REGISTRY = {
    "version": 1,
    "task_types": {
        "review": {"title": "리뷰", "skills": ["audit", "write"]},
        "video": {"title": "영상", "skills": ["storyboard"]},
    },
    "skills": {
        "audit": {"title": "감사"},
        "write": {"title": "작성", "prerequisites": ["audit"]},
        "storyboard": {"title": "스토리보드"},
    },
}


@pytest.fixture
def store(tmp_path):
    (tmp_path / "registry.json").write_text(json.dumps(REGISTRY), encoding="utf-8")
    return tmp_path


def add(store, outcome="failure", task_type="review", skill="audit", title="t", body="b", day=1, **extra):
    fields = {"reward_source": "verify.py", "evidence": "raw/reviews/x", **extra}
    return evokg.record(store, outcome=outcome, task_type=task_type, skill=skill, title=title, body=body,
                        created=f"2026-01-{day:02d}T00:00:00+00:00", **fields)


def test_record_round_trips_and_never_overwrites(store):
    path = add(store, title="표 수치 전사", body="Table 1 의 값을 PDF 와 대조한다: 88.2")
    before = path.read_bytes()
    (note,) = evokg.load_notes(store)
    assert (note["id"], note["outcome"], note["task_type"], note["skill"]) == (path.stem, "failure", "review", "audit")
    assert note["title"] == "표 수치 전사" and note["body"] == "Table 1 의 값을 PDF 와 대조한다: 88.2"
    with pytest.raises(evokg.EvoKGError, match="이미 있습니다"):
        add(store, title="표 수치 전사", body="Table 1 의 값을 PDF 와 대조한다: 88.2", day=2)
    assert path.read_bytes() == before and len(list((store / "experience").iterdir())) == 1


@pytest.mark.parametrize(
    "fields",
    [
        {"task_type": "unknown"},
        {"skill": "storyboard"},  # registered, but not for the review task type
        {"outcome": "success", "reward_source": "Self-check"},  # the author may not grade its own success
        {"reward_source": " "},
        {"evidence": " "},
        {"body": "가" * (evokg.MAX_BODY_CHARS + 1)},
        {"supersedes": ["no-such-note"]},
        {"mutates": "SKILL.md"},  # only a principle may record a skill-document change
    ],
)
def test_record_refuses_untagged_self_graded_or_unbounded_notes(store, fields):
    with pytest.raises(evokg.EvoKGError):
        add(store, **fields)
    assert not (store / "experience").exists() or not list((store / "experience").iterdir())


def test_bundle_filters_by_task_and_splits_by_context_length(store):
    for day in (1, 2, 3):
        add(store, "success", title=f"s{day}", body=f"성공 {day}", day=day)
        failure = add(store, "failure", title=f"f{day}", body=f"실패 {day}", day=day)
    add(store, "success", task_type="video", skill="storyboard", title="other", body="다른 과제")
    add(store, "principle", title="p", body="원칙", evidence=failure.stem)

    short = evokg.bundle(store, "review", "짧은 질의")
    assert [n["title"] for n in short["success"]] == ["s3", "s2"]  # newest first when nothing overlaps
    assert [n["title"] for n in short["failure"]] == ["f3"] and [n["title"] for n in short["principle"]] == ["p"]
    long = evokg.bundle(store, "review", "긴 " * evokg.LONG_CONTEXT_CHARS)
    assert (len(long["success"]), len(long["failure"])) == (1, 2)
    assert evokg.bundle(store, "review", "s1 과 비슷한 과제")["success"][0]["title"] == "s1"  # overlap outranks recency
    text = evokg.format_bundle("review", short)
    assert text.index("### 원칙") < text.index("### 성공 예시") < text.index("### 실패 교정") and "other" not in text


def test_bundle_carries_the_newest_live_principle_of_each_skill(store):
    audit = add(store, title="a", body="감사 실패")
    write = add(store, skill="write", title="w", body="작성 실패")
    old = add(store, "principle", title="감사 옛 원칙", body="옛", day=2, evidence=audit.stem)
    with pytest.raises(evokg.EvoKGError, match="살아 있는 원칙"):  # replacing a principle has to be explicit
        add(store, "principle", title="감사 새 원칙", body="새", day=3, evidence=audit.stem)
    new = add(store, "principle", title="감사 새 원칙", body="새", day=3, evidence=audit.stem, supersedes=[old.stem])
    add(store, "principle", skill="write", title="작성 원칙", body="작성", day=2, evidence=write.stem)
    assert [n["title"] for n in evokg.bundle(store, "review")["principle"]] == ["감사 새 원칙", "작성 원칙"]

    unlinked = new.read_text(encoding="utf-8").replace(f'supersedes: ["{old.stem}"]\n', "")  # a property edit
    new.write_text(unlinked, encoding="utf-8")
    assert [n["title"] for n in evokg.bundle(store, "review")["principle"]] == ["감사 새 원칙", "작성 원칙"]
    assert "review/audit: 살아 있는 원칙 2개" in evokg.format_status(store)  # tells the operator to merge them


def test_principle_must_rest_on_recorded_notes_of_its_task(store):
    failure = add(store, title="f", body="실패")
    other = add(store, task_type="video", skill="storyboard", title="v", body="영상 실패")
    for evidence in ("raw/reviews/x", other.stem):  # nothing cited; a note of another task type
        with pytest.raises(evokg.EvoKGError, match="원칙의 evidence"):
            add(store, "principle", title="p", body="원칙", evidence=evidence)
    principle = add(store, "principle", title="p", body="원칙", evidence=f"묶은 노트: {failure.stem}")
    principle.write_text(principle.read_text(encoding="utf-8").replace(failure.stem, "지움"), encoding="utf-8")
    with pytest.raises(evokg.EvoKGError, match="원칙의 evidence"):  # a hand edit cannot unground it either
        evokg.bundle(store, "review")


def test_a_note_replaces_only_its_own_kind(store):
    failure = add(store, title="f", body="실패")
    principle = add(store, "principle", title="p", body="원칙", evidence=failure.stem, day=2)
    with pytest.raises(evokg.EvoKGError, match="대체"):  # would drop the failure from the success/failure counts
        add(store, "principle", title="p2", body="원칙 2", evidence=failure.stem, supersedes=[failure.stem])
    with pytest.raises(evokg.EvoKGError, match="대체"):
        add(store, title="f2", body="실패 2", supersedes=[principle.stem])


def test_note_filed_under_the_wrong_date_or_task_type_can_be_corrected(store):
    wrong = add(store, title="잘못 넣은 노트", body="날짜도 과제 유형도 틀림", day=20)
    add(store, task_type="video", skill="storyboard", title="바로잡은 노트", body="영상 실패", supersedes=[wrong.stem])
    assert evokg.bundle(store, "review")["failure"] == []
    assert [n["title"] for n in evokg.bundle(store, "video")["failure"]] == ["바로잡은 노트"]


def _edit_supersedes(path, target):
    """What a property edit in Obsidian does: the file name stays, only the frontmatter changes."""
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace('type: "agent-experience"\n', f'type: "agent-experience"\nsupersedes: ["{target}"]\n'),
                    encoding="utf-8")


@pytest.mark.parametrize("case", ["itself", "missing", "each other"])
def test_edited_supersedes_cannot_make_notes_vanish(store, case):
    old = add(store, title="옛 노트", body="옛 본문")
    new = add(store, title="새 노트", body="새 본문", day=2)
    if case == "itself":
        _edit_supersedes(new, new.stem)
    elif case == "missing":
        _edit_supersedes(new, "20260101-f-review-00000000")
    else:
        _edit_supersedes(old, new.stem)
        _edit_supersedes(new, old.stem)
    with pytest.raises(evokg.EvoKGError, match="supersedes"):
        evokg.bundle(store, "review")


def test_note_whose_skill_left_the_registry_is_refused_on_read(store):
    add(store, skill="write", title="w", body="작성 실패")
    registry = json.loads(json.dumps(REGISTRY))
    registry["task_types"]["review"]["skills"] = ["audit"]
    (store / "registry.json").write_text(json.dumps(registry), encoding="utf-8")
    with pytest.raises(evokg.EvoKGError, match="스킬이 아닙니다"):  # it would silently leave every bundle
        evokg.bundle(store, "review")


def test_carriage_returns_do_not_break_the_store(store):
    add(store, title="윈도우에서 붙여 넣은 본문", body="첫 줄\r\n둘째 줄\r셋째 줄")
    (note,) = evokg.load_notes(store)  # reading converts line endings; the id must already account for that
    assert note["body"] == "첫 줄\n둘째 줄\n셋째 줄"


@pytest.mark.parametrize("separator", ["\u2028", "\u2029", "\x85"])
def test_unicode_line_separators_in_a_value_survive(store, separator):
    failure = add(store, title="f", body="실패", reward_source=f"검증{separator}레인")
    add(store, "principle", title="p", body="원칙", day=2, evidence=f"PDF 에서 복사{separator}{failure.stem}")
    first, principle = evokg.load_notes(store)  # a value cut at the separator would lose the cited id
    assert first["reward_source"] == f"검증{separator}레인" and principle["evidence"].endswith(failure.stem)


@pytest.mark.parametrize("field", ["title", "body", "evidence", "reward_source"])
def test_text_that_is_not_utf8_is_refused_without_leftovers(store, field, capsys):
    with pytest.raises(evokg.EvoKGError, match="UTF-8"):  # a lone surrogate: what undecodable argv bytes become
        add(store, **{field: "깨진\udcff입력"})
    assert not (store / "experience").exists() or list((store / "experience").iterdir()) == []
    argv = ["--store", str(store), "record", "--outcome", "failure", "--task-type", "review", "--skill", "audit",
            "--title", "t", "--body", "b", "--reward-source", "ci", "--evidence", "깨진\udcff입력"]
    assert evokg.main(argv) == 2 and "UTF-8" in capsys.readouterr().err  # a message, not a traceback


def test_note_file_or_mutates_path_that_is_not_utf8_is_refused(store):
    note = add(store)
    with pytest.raises(evokg.EvoKGError, match="UTF-8"):
        add(store, "principle", title="p", body="원칙", evidence=note.stem, mutates="깨진\udcff.md")
    note.write_bytes(note.read_bytes() + b"\xff")
    with pytest.raises(evokg.EvoKGError, match=note.stem):  # names the file instead of a bare traceback
        evokg.bundle(store, "review")


def test_stdin_that_is_not_utf8_is_refused_cleanly(store, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.TextIOWrapper(io.BytesIO(b"body \xff\xfe"), encoding="utf-8"))
    argv = ["--store", str(store), "record", "--outcome", "failure", "--task-type", "review", "--skill", "audit",
            "--title", "t", "--body", "-", "--reward-source", "ci", "--evidence", "run/1"]
    assert evokg.main(argv) == 2 and "UTF-8" in capsys.readouterr().err
    assert not (store / "experience").exists()


def test_note_that_would_not_read_back_is_never_written(store, monkeypatch):
    render = evokg._render
    monkeypatch.setattr(evokg, "_render", lambda note: render(note).replace(note["body"], note["body"] + " (변형)"))
    with pytest.raises(evokg.EvoKGError, match="다시 읽히지"):
        add(store, title="t", body="본문")
    assert list((store / "experience").iterdir()) == []


def test_conflict_copy_or_edited_note_is_refused(store):
    note = add(store, title="원본", body="처음 적은 내용")
    copy = note.with_name(f"{note.stem} 2.md")  # what a sync conflict leaves behind
    copy.write_bytes(note.read_bytes())
    with pytest.raises(evokg.EvoKGError, match="파일 이름"):
        evokg.load_notes(store)
    copy.unlink()
    note.write_text(note.read_text(encoding="utf-8").replace("처음 적은 내용", "나중에 고친 내용"), encoding="utf-8")
    with pytest.raises(evokg.EvoKGError, match="파일 이름"):
        evokg.load_notes(store)


def test_grading_rule_holds_on_read(store):
    note = add(store, "success", title="통과", body="검증 통과")
    text = note.read_text(encoding="utf-8").replace('reward_source: "verify.py"', 'reward_source: "self"')
    note.write_text(text, encoding="utf-8")
    with pytest.raises(evokg.EvoKGError, match="채점"):
        evokg.bundle(store, "review")


def test_superseded_note_stays_on_disk_but_leaves_the_bundle(store):
    old = add(store, title="낡은 교정", body="틀린 교정")
    add(store, title="고친 교정", body="맞는 교정", day=2, supersedes=[old.stem])
    assert old.exists() and len(evokg.load_notes(store)) == 2
    assert [n["title"] for n in evokg.bundle(store, "review")["failure"]] == ["고친 교정"]


def test_superseded_note_stops_counting_toward_mastery(store):
    wrong = add(store, "success", skill="write", title="잘못 기록한 통과", body="통과로 적었다")
    add(store, skill="write", title="실제로는 실패", body="검증이 뒤늦게 잡았다", supersedes=[wrong.stem])
    assert "write: 0.00 [선수 미충족] 성공 0 · 실패 1" in evokg.format_status(store)


def test_rerecording_a_superseded_note_is_refused(store):
    old = add(store, title="옛 노트", body="옛 본문")
    add(store, title="새 노트", body="새 본문", day=2, supersedes=[old.stem])
    with pytest.raises(evokg.EvoKGError, match="이미 있습니다"):  # not eligible any more: only the file check stops it
        add(store, title="옛 노트", body="옛 본문")


@pytest.mark.parametrize(
    "name, text", [("Untitled.md", ""), ("template.md", "---\naliases: []\n---\nhello"), (".note.md.icloud", "")]
)
def test_store_refuses_files_it_cannot_read_as_notes(store, name, text):
    add(store)
    (store / "experience" / name).write_text(text, encoding="utf-8")
    with pytest.raises(evokg.EvoKGError):  # a silently skipped note would vanish from every bundle
        evokg.bundle(store, "review")


def test_empty_channel_yields_its_slots(store):
    for day in (1, 2, 3, 4):
        add(store, title=f"f{day}", body=f"실패 {day}", day=day)
    picked = evokg.bundle(store, "review")
    assert (len(picked["success"]), len(picked["failure"])) == (0, evokg.K)
    assert "기록이 없습니다" in evokg.format_bundle("video", evokg.bundle(store, "video"))


def test_mastery_ratchet_rises_fast_and_never_falls_below_the_decay_bound():
    assert evokg.mastery([1]) == pytest.approx(0.6)
    assert evokg.mastery([1, 0]) == pytest.approx(0.54)
    history = [1, 1, 0, 0, 1, 0, 0, 0, 1, 0]
    levels = [evokg.mastery(history[:n]) for n in range(len(history) + 1)]
    for k, level in enumerate(levels):  # Theorem 3: m_k >= (1 - gamma)^j * m_{k-j}
        assert all(level >= (1 - evokg.GAMMA) ** j * levels[k - j] - 1e-12 for j in range(k + 1))


def test_frontier_follows_prerequisites(store):
    state = evokg.skill_state(REGISTRY, evokg.load_notes(store))
    assert state["audit"]["frontier"] and not state["write"]["frontier"]  # write waits for audit
    add(store, "success", title="감사 통과", body="b")
    state = evokg.skill_state(REGISTRY, evokg.load_notes(store))
    assert state["audit"]["mastery"] >= evokg.THETA and not state["audit"]["frontier"] and state["write"]["frontier"]


def test_one_day_is_one_mastery_measurement(store):
    add(store, "success", skill="write", title="통과", body="검증 통과")
    for n in (1, 2, 3):  # the same day's errors: success rate 1/4, not a clean pass
        add(store, skill="write", title=f"오류 {n}", body=f"검증이 잡은 오류 {n}")
    state = evokg.skill_state(REGISTRY, evokg.load_notes(store))["write"]
    assert state["mastery"] == pytest.approx(evokg.ALPHA * 0.25) and (state["success"], state["failure"]) == (1, 3)


@pytest.mark.parametrize("severity", ["major", "minor", "nit"])
def test_failure_severity_round_trips_and_omitted_writes_no_field(store, severity):
    path = add(store, title="graded", body="등급 있음", severity=severity)
    assert f'severity: "{severity}"\n' in path.read_text(encoding="utf-8")
    assert evokg.load_notes(store)[0]["severity"] == severity
    plain = add(store, title="plain", body="등급 없음")
    assert "severity" not in plain.read_text(encoding="utf-8")


@pytest.mark.parametrize("fields", [{"outcome": "success"}, {"outcome": "principle"}, {"severity": "fatal"}])
def test_severity_is_refused_off_failures_and_for_unknown_values(store, fields):
    failure = add(store, title="f", body="실패")
    evidence = failure.stem if fields.get("outcome") == "principle" else "raw/reviews/x"
    with pytest.raises(evokg.EvoKGError, match="실패 노트에만") as caught:
        add(store, **{"severity": "minor", "evidence": evidence, **fields})
    assert "쓴 그대로" not in str(caught.value)  # refused by record itself, not by the read-back


def test_bad_severity_is_refused_on_read_with_the_path(store):
    failure = add(store, title="f", body="실패", severity="minor")
    text = failure.read_text(encoding="utf-8")
    failure.write_text(text.replace('"minor"', '"trivial"'), encoding="utf-8")
    with pytest.raises(evokg.EvoKGError, match="실패 노트에만") as caught:
        evokg.load_notes(store)
    assert str(failure) in str(caught.value)
    failure.write_text(text, encoding="utf-8")
    success = add(store, "success", title="s", body="통과", day=2)
    success.write_text(success.read_text(encoding="utf-8").replace("\ntags:", '\nseverity: "minor"\ntags:'),
                       encoding="utf-8")
    with pytest.raises(evokg.EvoKGError, match="실패 노트에만") as caught:
        evokg.load_notes(store)
    assert str(success) in str(caught.value)
    success.unlink()
    failure.write_text(text.replace('severity: "minor"', "severity:"), encoding="utf-8")  # an emptied property
    assert "severity" not in evokg.load_notes(store)[0]


def test_severity_weights_a_failure_in_mastery_and_nit_only_days_are_skipped(store):
    add(store, "success", title="s", body="통과", skill="write")
    add(store, skill="write", title="f", body="사소한 지적", severity="minor")
    state = evokg.skill_state(REGISTRY, evokg.load_notes(store))["write"]
    assert state["mastery"] == evokg.mastery([1 / 1.5]) and (state["success"], state["failure"]) == (1, 1)
    add(store, skill="write", title="n", body="오탈자", day=2, severity="nit")  # S + W == 0: not a measurement
    state = evokg.skill_state(REGISTRY, evokg.load_notes(store))["write"]
    assert state["mastery"] == evokg.mastery([1 / 1.5]) and state["failure"] == 2


def test_failure_without_severity_weighs_as_major(store):
    add(store, "success", title="s", body="통과", skill="write")
    add(store, skill="write", title="f", body="지적")
    add(store, "success", title="s2", body="통과 2", skill="audit")
    add(store, skill="audit", title="f2", body="지적 2", severity="major")
    state = evokg.skill_state(REGISTRY, evokg.load_notes(store))
    assert state["write"]["mastery"] == state["audit"]["mastery"] == evokg.mastery([0.5])


def test_status_shows_the_severity_breakdown_only_when_graded_failures_exist(store):
    add(store, title="a", body="a", skill="write")
    add(store, title="b", body="b", skill="audit", severity="minor")
    add(store, title="c", body="c", skill="audit", severity="minor")
    add(store, title="d", body="d", skill="audit", severity="nit")
    add(store, title="e", body="e", skill="audit", severity="major")
    status = evokg.format_status(store)
    assert "실패 4 (minor 2 · nit 1)" in status
    assert any(line.endswith("실패 1") for line in status.splitlines() if line.startswith("  write:"))


def test_evolve_targets_drop_consolidated_failures_and_favour_stale_types(store):
    for day in (1, 2, 3):
        add(store, title=f"r{day}", body=f"리뷰 실패 {day}", day=day)
    add(store, task_type="video", skill="storyboard", title="v", body="영상 실패", day=3)
    assert [row["task_type"] for row in evokg.evolve_targets(REGISTRY, evokg.load_notes(store))] == ["review", "video"]

    cited = evokg.load_notes(store)[0]["id"]
    add(store, "principle", title="리뷰 원칙", body="묶음", day=4, evidence=cited)
    assert [row["task_type"] for row in evokg.evolve_targets(REGISTRY, evokg.load_notes(store))] == ["video"]

    add(store, title="r5", body="새 리뷰 실패", day=5)  # one open failure each; video was never consolidated
    rows = evokg.evolve_targets(REGISTRY, evokg.load_notes(store))
    assert [(row["task_type"], row["open_failures"]) for row in rows] == [("video", 1), ("review", 1)]


def test_registry_rejects_prerequisite_cycles_and_dangling_skills(store):
    for skills in ({"a": {"prerequisites": ["b"]}, "b": {"prerequisites": ["a"]}}, {"a": {"prerequisites": ["gone"]}}):
        (store / "registry.json").write_text(json.dumps({"task_types": {}, "skills": skills}), encoding="utf-8")
        with pytest.raises(evokg.EvoKGError):
            evokg.load_registry(store)


def test_skill_document_change_is_tracked_for_drift_and_regression(store):
    document = store / "SKILL.md"
    document.write_text("v1", encoding="utf-8")
    for day in range(1, 6):
        passed = add(store, "success", title=f"s{day}", body=f"성공 {day}", day=day)
    add(store, "principle", title="문서 수정", body="규칙 추가", day=6, mutates=str(document), evidence=passed.stem)
    (row,) = evokg.mutation_report(evokg.load_notes(store))
    assert not (row["regressed"] or row["drifted"] or row["missing"]) and (sum(row["before"]), row["after"]) == (5, [])

    for day in range(7, 12):
        add(store, title=f"f{day}", body=f"실패 {day}", day=day)
    document.write_text("v2 (기록 없이 수정)", encoding="utf-8")
    (row,) = evokg.mutation_report(evokg.load_notes(store))
    assert row["regressed"] and row["drifted"] and "회귀" in evokg.format_status(store)


def test_changed_skill_document_can_be_copied_back(store, capsys, monkeypatch):
    monkeypatch.setenv("EVOKG_HOME", str(store))
    document = store / "docs" / "SKILL.md"
    document.parent.mkdir()
    document.write_text("v1", encoding="utf-8")
    assert evokg.main(["snapshot", str(document)]) == 0  # before the edit
    before = evokg.Path(capsys.readouterr().out.strip())
    assert before.read_text(encoding="utf-8") == "v1" and before.suffix == ".snapshot"
    assert evokg.snapshot(store, document) == before  # an unchanged document is kept once

    for day in range(1, 6):
        passed = add(store, "success", title=f"s{day}", body=f"성공 {day}", day=day)
    document.write_text("v2", encoding="utf-8")
    add(store, "principle", title="문서 수정", body="규칙 추가", day=6, mutates=str(document), evidence=passed.stem)
    kept = sorted(path.read_text(encoding="utf-8") for path in before.parent.iterdir())
    assert kept == ["v1", "v2"] and "이전 사본" not in evokg.format_status(store)  # no regression, nothing to undo

    for day in range(7, 12):
        add(store, title=f"f{day}", body=f"실패 {day}", day=day)
    assert f"이전 사본 {before}" in evokg.format_status(store)

    document.write_text("v1", encoding="utf-8")  # going back is a change like any other: v1, v2, v1
    assert evokg.snapshot(store, document) != before and len(list(before.parent.iterdir())) == 3
    assert evokg.main(["snapshot", str(store / "없는 문서.md")]) == 2 and "읽을 수 없습니다" in capsys.readouterr().err


def test_copies_of_same_named_skill_documents_stay_apart(store):
    first, second = store / "a" / "skill" / "SKILL.md", store / "b" / "skill" / "SKILL.md"
    for document, text in ((first, "a1"), (second, "b1")):
        document.parent.mkdir(parents=True)
        document.write_text(text, encoding="utf-8")
    kept = evokg.snapshot(store, first)
    assert evokg.snapshot(store, second).parent != kept.parent
    assert evokg.snapshot(store, first) == kept  # the other document's copy did not hide this one


def test_first_change_without_a_copy_says_so_and_a_refused_note_keeps_none(store):
    document = store / "SKILL.md"
    document.write_text("v2", encoding="utf-8")
    with pytest.raises(evokg.EvoKGError):  # a principle must rest on recorded notes; nothing may be kept for it
        add(store, "principle", title="근거 없는 수정", body="규칙", mutates=str(document), evidence="없는 노트")
    assert not (store / "skill-docs").exists()
    for day in range(1, 6):
        passed = add(store, "success", title=f"s{day}", body=f"성공 {day}", day=day)
    add(store, "principle", title="문서 수정", body="규칙 추가", day=6, mutates=str(document), evidence=passed.stem)
    for day in range(7, 12):
        add(store, title=f"f{day}", body=f"실패 {day}", day=day)
    assert "이전 사본 없음" in evokg.format_status(store) and len(evokg.load_notes(store)) == 11

    (kept,) = evokg._copies(store, document.resolve())
    kept.rename(kept.with_name(f".{kept.name}.icloud"))  # iCloud evicted the copy
    assert "사본 확인 불가" in evokg.format_status(store)
    with pytest.raises(evokg.EvoKGError, match="내려받지 않은 사본"):
        evokg.snapshot(store, document)


def test_a_document_changed_under_another_skill_is_not_an_unrecorded_change(store):
    document = store / "SKILL.md"
    document.write_text("v1", encoding="utf-8")
    audit = add(store, "success", title="감사 통과", body="성공", day=1)
    add(store, "principle", title="감사 규칙", body="규칙 1", day=2, mutates=str(document), evidence=audit.stem)
    document.write_text("v2", encoding="utf-8")
    written = add(store, "success", skill="write", title="작성 통과", body="성공", day=3)
    add(store, "principle", skill="write", title="작성 규칙", body="규칙 2", day=4, mutates=str(document), evidence=written.stem)
    assert [row["drifted"] for row in evokg.mutation_report(evokg.load_notes(store))] == [False, False]
    document.write_text("v3 (기록 없이 수정)", encoding="utf-8")
    assert [row["drifted"] for row in evokg.mutation_report(evokg.load_notes(store))] == [True, True]


@pytest.mark.parametrize(
    "rewritten", ["supersedes:\n  - {id}", 'supersedes: "{id}"', "supersedes: {id}", "supersedes: [{id}]"]
)
def test_hand_edited_frontmatter_still_supersedes(store, rewritten):
    old = add(store, title="옛 노트", body="옛 본문")
    new = add(store, title="새 노트", body="새 본문", day=2, supersedes=[old.stem])
    text = new.read_text(encoding="utf-8").replace(f'supersedes: ["{old.stem}"]', rewritten.format(id=old.stem))
    text = text.replace('created: "2026-01-02T00:00:00+00:00"', "created: 2026-01-02")  # Obsidian date property
    new.write_text(text.replace('outcome: "failure"', "outcome: failure"), encoding="utf-8")
    assert evokg.load_notes(store)[-1]["created"] == "2026-01-02T00:00:00+00:00"
    assert [n["title"] for n in evokg.bundle(store, "review")["failure"]] == ["새 노트"]


def test_a_superseding_note_may_repeat_the_note_it_replaces(store):
    old = add(store, title="같은 제목", body="같은 본문")
    with pytest.raises(evokg.EvoKGError, match="이미 있습니다"):
        add(store, title="같은 제목", body="같은 본문", day=2)  # a plain duplicate is still refused
    with pytest.raises(evokg.EvoKGError, match="created"):  # same created too: the id would collide
        add(store, title="같은 제목", body="같은 본문", supersedes=[old.stem], severity="minor")
    new = add(store, title="같은 제목", body="같은 본문", day=2, supersedes=[old.stem], severity="minor")
    assert new.stem != old.stem
    assert [(n["id"], n.get("severity")) for n in evokg.eligible(evokg.load_notes(store))] == [(new.stem, "minor")]


def test_cli_records_bundles_and_reports(store, capsys, monkeypatch):
    monkeypatch.setenv("EVOKG_HOME", str(store))
    base = ["--task-type", "review", "--skill", "audit", "--reward-source", "ci", "--evidence", "run/1"]
    stamp = ["--created", "2026-01-01T00:00:00Z"]  # the Z suffix must parse on Python 3.9 too
    assert evokg.main(["record", "--outcome", "success", "--title", "통과", "--body", "검증 통과", *base, *stamp]) == 0
    assert evokg.main(["bundle", "--task-type", "review"]) == 0 and "검증 통과" in capsys.readouterr().out
    assert evokg.main(["status"]) == 0 and "audit: 0.60 [숙달]" in capsys.readouterr().out
    assert evokg.main(["bundle", "--task-type", "nope"]) == 2 and "등록되지 않은" in capsys.readouterr().err
    graded = ["record", "--outcome", "failure", "--title", "오탈자", "--body", "사소한 지적", "--severity", "nit"]
    assert evokg.main([*graded, *base, "--created", "2026-01-02T00:00:00Z"]) == 0
    with open(capsys.readouterr().out.strip(), encoding="utf-8") as written:
        assert 'severity: "nit"' in written.read()
