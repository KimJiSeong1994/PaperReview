"""Finite reasoning and optional real Lean round trips; no remote dependencies."""
from hashlib import sha256
from itertools import product
import os
from pathlib import Path
import re
from subprocess import CompletedProcess, TimeoutExpired
from unittest.mock import Mock

import pytest

from app.assistant import research_logic as logic


@pytest.fixture
def offline(monkeypatch):
    monkeypatch.delenv("RESEARCH_LEAN_BIN", raising=False)


@pytest.mark.parametrize("premises, conclusion, status, core", [
    (["A", "A -> B", "B -> C"], "C", "entailed", [1, 2, 3]),
    (["A -> B", "!B"], "A", "refuted", [1, 2]),
    (["A -> B", "B"], "A", "undetermined", []),
    (["A -> B", "!A"], "!B", "undetermined", []),
    (["A", "!A", "C"], "B", "inconsistent", [1, 2]),
    ([], "A | !A", "entailed", []),
    ([], "A & !A", "refuted", []),
    ([], "A", "undetermined", []),
    (["!A"], "A -> B -> C", "entailed", [1]),
    (["A", "!B", "!C"], "A | B & C", "entailed", [1]),
    (["A", "B", "A & B"], "A & B", "entailed", [3]),
    (["A", "A -> B", "B -> C", "D", "B", "!F"], "C", "entailed", [3, 5]),
    (["A", "A -> B", "B -> C", "C -> D", "D -> E", "E -> F"], "F", "entailed", [1, 2, 3, 4, 5, 6]),
])
def test_truth_classification_and_minimum_premises(offline, premises, conclusion, status, core):
    result = logic.verify_argument(premises, conclusion)
    assert result["status"] == status and result["used_premises"] == core
    assert (result["witness"] is not None) == (status in ("entailed", "undetermined"))
    assert (result["counterexample"] is not None) == (status in ("refuted", "undetermined"))
    assert result["lean_status"] == "unavailable" and result["lean_version"] is None
    assert result["source_sha256"] == sha256(result["source"].encode()).hexdigest()
    assert any("Lean" in message for message in result["warnings"])
    assert set(result["variables"]) == set(re.findall("[A-F]", " ".join(premises + [conclusion])))
    assert not any(w in result["source"] for w in ("sorry", "native_decide", "unsafe", "import ", "#eval "))


def test_invalid_converse_has_a_real_countermodel(offline):
    output = logic.verify_argument(["A -> B", "B"], "A")
    assert output["witness"] == {"A": True, "B": True}
    assert output["counterexample"] == {"A": False, "B": True}
    assert "assumptions false true = true ∧ claim false true = false" in output["source"]
    assert "assumptions true true = true ∧ claim true true = true" in output["source"]


def test_symbolic_formulas_match_an_independent_boolean_oracle(offline):
    formulas = {
        "A": lambda a, b, c: a,
        "B": lambda a, b, c: b,
        "C": lambda a, b, c: c,
        "A -> B -> C": lambda a, b, c: not a or not b or c,
        "(A -> B) -> C": lambda a, b, c: (a and not b) or c,
        "!(A | B) & C": lambda a, b, c: not (a or b) and c,
        "!A & B | C": lambda a, b, c: (not a and b) or c,
        "A | !B & C": lambda a, b, c: a or (not b and c),
        "(A | B) & (!B | C)": lambda a, b, c: (a or b) and (not b or c),
    }
    domain = list(product((False, True), repeat=3))
    for left, right in product(formulas, repeat=2):
        result = logic.verify_argument([left], right)
        truth = {formulas[right](*m) for m in domain if formulas[left](*m)}
        assert result["status"] == ("undetermined" if len(truth) == 2 else
                                    "entailed" if truth == {True} else "refuted")
        for field, target in (("witness", True), ("counterexample", False)):
            model = result[field]
            if target in truth:
                assignment = [model.get(symbol, False) for symbol in "ABC"]
                assert formulas[left](*assignment) and formulas[right](*assignment) is target
            else:
                assert model is None


def test_restatement_and_vacuity_are_visible(offline):
    duplicate = logic.verify_argument(["B & A", "A"], "A & B")
    assert duplicate["used_premises"] == [1]
    assert any("순환" in w for w in duplicate["warnings"])
    assert any("제외" in w for w in duplicate["warnings"])
    tautology = logic.verify_argument(["B"], "A | !A")
    assert any("없어도" in w for w in tautology["warnings"])
    contradiction = logic.verify_argument(["A", "!A"], "A | !A")
    assert contradiction["status"] == "inconsistent"
    assert any("충돌" in w for w in contradiction["warnings"])


@pytest.mark.parametrize("op, sign, left, right, value", [
    ("ge", "≥", 1200, 1112, True), ("gt", ">", 11, 11, False),
    ("le", "≤", 0, 0, True), ("lt", "<", 10**40, 10**40, False),
    ("ge", "≥", 10**40 - 1, 10**40, False),
])
def test_exact_numeric_observation_is_proved_and_used(offline, op, sign, left, right, value):
    fact = dict(symbol="A", left=left, op=op, right=right)
    result = logic.verify_argument([], "A", facts=[fact])
    assert result["status"] == ("entailed" if value else "refuted")
    assert (result["witness"] or result["counterexample"]) == {"A": value}
    assert f"({left} : Nat) {sign} {right}" in result["source"]
    assert "a == observationA" in result["source"]
    assert f"observationA = {str(value).lower()}" in result["source"]


@pytest.mark.parametrize("raw", [
    "", " ", "G", "a", "A B", "A&&B", "A||B", "A=>B", "A;", "A ->", "()",
    "(A", "A)", "A -> -> B", "A\n#eval 123", "A -- ignored", "A!", "A ⊢ B", "¬A",
    "!" * 17 + "A", "(" * 17 + "A" + ")" * 17, "A|" * 32 + "A", "A" * 121, None, 1,
])
def test_malformed_and_unbounded_inputs_never_launch_a_process(monkeypatch, raw):
    invoke = Mock(side_effect=AssertionError("not reached"))
    monkeypatch.setattr(logic, "_check", invoke)
    with pytest.raises(ValueError):
        logic.verify_argument([], raw)
    with pytest.raises(ValueError):
        logic.verify_argument([raw], "A")
    invoke.assert_not_called()


def test_boundaries(offline):
    assert logic.verify_argument(["A"] * 8, "!" * 16 + "A")["status"] == "entailed"
    assert logic.verify_argument([], " " * 119 + "A")["lean_status"] == "unavailable"
    for invalid in (["A"] * 9, True, ("A",)):
        with pytest.raises(ValueError):
            logic.verify_argument(invalid, "A")


@pytest.mark.parametrize("patch", [
    {"left": True}, {"left": "1"}, {"left": 1.0}, {"left": 10**40 + 1}, {"right": -1},
    {"op": "=="}, {"op": ["ge"]}, {"symbol": "A\n#eval"}, {"symbol": {}}, {"extra": "raw"},
])
def test_facts_are_not_lean_code(offline, patch):
    fact = {"symbol": "A", "left": 1, "op": "ge", "right": 2}
    for bad in [[{**fact, **patch}], [fact, fact], [None], "A"]:
        with pytest.raises(ValueError):
            logic.verify_argument([], "A", facts=bad)


def test_checker_has_no_path_fallback(offline, monkeypatch):
    assert not logic.available() and logic.lean_version() is None
    for value in ("lean", "./bin/lean", "/definitely/not/configured", "/"):
        monkeypatch.setenv("RESEARCH_LEAN_BIN", value)
        assert not logic.available() and logic.lean_version() is None


@pytest.mark.parametrize("mode", ["failure", "missing", "extra", "axiom", "timeout", "wrong", "version"])
def test_missing_or_inconsistent_checker_output_fails_closed(monkeypatch, mode):
    monkeypatch.setattr(logic, "_binary", lambda: "/trusted/lean")
    message = "Lean (version 4.37.1, synthetic)"
    def invoke(binary, args, *, source="", timeout=2):
        if not source:
            return CompletedProcess(args, 0, "unrelated tool" if mode == "version" else message)
        if mode == "timeout":
            raise TimeoutExpired("lean", timeout)
        names = re.findall(r"#print axioms (\w+)", source)
        lines = [f"'{name}' does not depend on any axioms" for name in names]
        if mode == "missing":
            lines.pop()
        if mode == "wrong":
            lines[0] = "'other' does not depend on any axioms"
        if mode == "axiom":
            lines[-1] = "'theorem' depends on axioms: [sorryAx]"
        if mode == "extra":
            lines.append("untrusted-private-message")
        return CompletedProcess(args, int(mode == "failure"), "\n".join(lines))
    monkeypatch.setattr(logic, "_run", invoke)
    result = logic.verify_argument(["A", "A -> B"], "B")
    assert result["status"] == "entailed" and result["lean_status"] == "error"
    assert "untrusted-private-message" not in str(result)


def test_real_compiler_when_configured():
    if not os.environ.get("RESEARCH_LEAN_BIN"):
        assert not logic.available()
        return
    binary = os.environ["RESEARCH_LEAN_BIN"]
    assert Path(binary).is_absolute() and logic.lean_version()
    for pre, goal, expected in [
        (["A", "A -> B"], "B", "entailed"),
        (["A -> B", "B"], "A", "undetermined"),
        (["A", "!B"], "B", "refuted"),
        (["A", "!A"], "B", "inconsistent"),
        ([], "A | !A", "entailed"),
        (["A", "A -> B", "B -> C", "C -> D", "D -> E", "E -> F"], "F", "entailed"),
    ]:
        cert = logic.verify_argument(pre, goal)
        assert cert["status"] == expected and cert["lean_status"] == "verified", cert
    checked = logic.verify_argument(["A -> B"], "B", facts=[
        dict(symbol="A", left=10**40 - 1, right=10**40, op="lt"),
        dict(symbol="C", left=0, right=1, op="gt"),
    ])
    assert checked["lean_status"] == "verified"
    tampered = checked["source"].replace("def claim (a b c : Bool) : Bool := b", "def claim (a b c : Bool) : Bool := (!b)")
    assert tampered != checked["source"]
    assert logic._run(binary, ["-j1", "--stdin"], source=tampered, timeout=8).returncode != 0
