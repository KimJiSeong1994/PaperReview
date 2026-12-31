"""The final-answer audit must stay offline unless live generation is explicit."""

import json

import pytest

from scripts import evaluate_final_answers as audit


def test_manifest_is_fixed_and_offline(capsys, monkeypatch):
    monkeypatch.setattr(audit, "generate", lambda *a: pytest.fail("unexpected live call"))
    assert audit.main([]) == 0
    manifest = json.loads(capsys.readouterr().out)
    assert len(manifest["cases"]) == 24
    assert manifest["cases"][0][0] == "A01"
    assert manifest["cases"][-1][-1] == "F03"
    assert len(manifest["pdf"]) == 3


def test_bad_rank_and_wrong_parent_fail_before_generation():
    plan, sources = audit.load_protocol()
    plan["cases"][0][4] = ["21"]
    with pytest.raises(ValueError):
        audit.validate(plan, sources)
    plan["cases"][0][4] = ["2"]
    plan["cases"][-1][-1] = "F04"
    with pytest.raises(ValueError):
        audit.validate(plan, sources)


def test_incomplete_file_or_duplicate_grades_cannot_improve_scores(tmp_path):
    partial = tmp_path / "partial.jsonl"
    partial.write_text('{"id":"A01"}\n', encoding="utf-8")
    with pytest.raises(SystemExit):
        audit.main(["--responses", str(partial)])
    with pytest.raises(ValueError):
        audit.parse('{"A01":[0,0,"failed"],"A01":[1,1,"pass"]}')
    with pytest.raises(SystemExit):
        audit.main(["--grades", str(partial)])
    with pytest.raises(SystemExit):
        audit.main(["--live"])


def _row(case):
    key, _, question, _, markers, *parent = case
    ranks = [int(n) for n in markers if n.isdecimal()]
    if key.startswith("D"):
        ranks = list(range(1, 21))
    blocks = []
    if ranks:
        blocks.append(dict(type="evidence_scope", total=20, paper_indices=ranks, inherited=bool(parent),
                           scope="all" if key.startswith("D") else "selection"))
    if "B1" in markers:
        blocks.append(dict(type="bookmark_refs", bookmarks=[{"id": "ref-g7"}]))
    if "R1" in markers:
        blocks.append(dict(type="review_ref", session_id="ref-m4"))
    if key.startswith("F"):
        blocks.append(dict(type="document_ref", id="fixture-pdf", read_pages=3))
    text = "답변 " + "".join(f"[{m}]" for m in markers)
    ref = audit.reference(key)
    user = {"content": question, "blocks": [{"type": "research_ref", **ref}] if ref else []}
    return dict(id=key, valid=True, revision="fixture", user=user,
                turn=dict(content=text, status="done", model="test-model", blocks=blocks),
                calls=[dict(kind="answer", requested="test-model", returned="test-model",
                            complete=True, state="completed", raw=text)])


def test_citation_structure_alone_does_not_grant_a_semantic_pass():
    plan, sources = audit.load_protocol()
    rows = [_row(c) for c in plan["cases"]]
    result = audit.evaluate(plan, sources, rows)
    assert result["structural_pass"] == 24
    assert "strict_pass" not in result
    grades = {r["id"]: [1, 1, "검토 완료"] for r in rows}
    grades["A06"] = [0, 0, "초록의 값 누락"]
    rows[2]["turn"]["content"] += "\n※ 5번 논문의 근거 인용을 확인하지 못했습니다."
    rows[3]["turn"]["content"] = "코드 속 표기만 있음 `[16]`"
    rows[4]["calls"][0]["complete"] = False
    rows[14]["turn"]["blocks"][0]["paper_indices"] = list(range(1, 9))
    rows[-1]["turn"]["blocks"][0]["inherited"] = False
    result = audit.evaluate(plan, sources, rows, grades)
    assert result["generated"] == 23
    assert result["content_pass"] == 22
    assert result["structural_pass"] == 19
    assert result["strict_pass"] == 18
    assert result["n"] == 24
    assert set(result["structural_failures"]) == {"A03", "A04", "A05", "D01", "F04"}


def test_only_complete_matching_captures_and_explicit_grade_flags_are_accepted():
    plan, sources = audit.load_protocol()
    rows = [_row(c) for c in plan["cases"]]
    grades = {r["id"]: [1, 1, "검토 완료"] for r in rows}
    with pytest.raises(ValueError):
        audit.evaluate(plan, sources, rows + [rows[0]], grades)
    with pytest.raises(ValueError):
        audit.evaluate(plan, sources, rows, {})
    with pytest.raises(ValueError):
        audit.evaluate(plan, sources, rows, {**grades, "A01": ["0", 1, "valid?"]})
    rows[0]["user"]["content"] = "다른 질문"
    with pytest.raises(ValueError):
        audit.evaluate(plan, sources, rows, grades)


def test_generation_uses_local_sources_and_new_capture_only(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from app.assistant import turn_runner as tr

    plan, sources = audit.load_protocol()
    # The fake stream exercises the same Responses adapter without any API client.
    seen = []

    class Stream(list):
        def close(self):
            pass

    def create(**kwargs):
        seen.append(kwargs)
        receipt = SimpleNamespace(model=kwargs["model"], status="completed")
        if not kwargs.get("stream"):
            receipt.output_text = '{"tool":"answer_from_results","scope":"results"}'
            return receipt
        return Stream([SimpleNamespace(type="response.output_text.delta", delta="검토 [2]"),
                       SimpleNamespace(type="response.completed", response=receipt)])

    client = SimpleNamespace(responses=SimpleNamespace(create=create))
    client.with_options = lambda **kw: client
    monkeypatch.setattr(tr, "get_openai_client", lambda: client)
    monkeypatch.setattr(tr, "DEFAULT_CONVERSATION_MODEL", "gpt-6.1-sol")
    plan["cases"] = [c for c in plan["cases"] if c[0] in ("E01", "E02", "F01")]
    target = tmp_path / "output.jsonl"
    rows = audit.generate(plan, sources, target)
    assert all(r["valid"] for r in rows)
    assert len([call for call in seen if call.get("stream")]) == 3
    assert rows[1]["turn"]["blocks"][1]["inherited"]
    assert rows[2]["turn"]["blocks"][0]["type"] == "document_ref"
    assert "프로젝트 가람" in str(seen[-1]["input"])
    assert plan["pass"] not in str(seen)
    with pytest.raises(FileExistsError):
        audit.generate(plan, sources, target)
    assert len(target.read_text().splitlines()) == 3
