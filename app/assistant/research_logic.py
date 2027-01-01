"""Finite propositional argument checks with independently replayable Lean 4 proofs.

Only the compiler below produces Lean syntax. Never accept or interpolate raw
Lean, prose, file names, theorem names or tactics from a caller.
"""
from __future__ import annotations

from hashlib import sha256
from itertools import combinations, product
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore

_SYMBOLS = frozenset("ABCDEF")
_COMPARISONS = {"ge": "≥", "le": "≤", "gt": ">", "lt": "<"}
_WORKERS = BoundedSemaphore(2)
_INVALID = "A~F, !, &, |, ->, 괄호만 사용해 올바른 논리식을 입력하세요."
_COMPLEX = "식은 120자, 연산과 기호는 64개, 중첩은 16단계까지 지원합니다."


class _Parser:
    """Precedence (!, &, |, ->). Implication associates to the right."""

    def __init__(self, raw):
        if not isinstance(raw, str) or not raw.strip():
            raise ValueError(_INVALID)
        if len(raw) > 120:
            raise ValueError(_COMPLEX)
        self.tokens = re.findall(r"->|\S", raw)
        self.pos = 0
        self.symbols = set()
        if sum(t not in ("(", ")") for t in self.tokens) > 64:
            raise ValueError(_COMPLEX)

    def _take(self, token):
        if self.pos < len(self.tokens) and self.tokens[self.pos] == token:
            self.pos += 1
            return True
        return False

    def _expr(self, level=0, depth=0):
        if depth > 16:
            raise ValueError(_COMPLEX)
        if level < 3:
            op = ("->", "|", "&")[level]
            left = self._expr(level + 1, depth)
            while self._take(op):
                if op == "->":
                    return (op, left, self._expr(level, depth + 1))
                left = (op, left, self._expr(level + 1, depth))
            return left
        if self._take("!"):
            return ("!", self._expr(level, depth + 1))
        if self._take("("):
            node = self._expr(0, depth + 1)
            if not self._take(")"):
                raise ValueError(_INVALID)
            return node
        if self.pos < len(self.tokens) and self.tokens[self.pos] in _SYMBOLS:
            token = self.tokens[self.pos]
            self.pos += 1
            self.symbols.add(token)
            return (token,)
        raise ValueError(_INVALID)

    def parse(self):
        node = self._expr()
        if self.pos != len(self.tokens):
            raise ValueError(_INVALID)
        return node


def _evaluate(node, model):
    op = node[0]
    if op in _SYMBOLS:
        return model[op]
    left = _evaluate(node[1], model)
    if op == "!":
        return not left
    right = _evaluate(node[2], model)
    if op == "->":
        return not left or right
    return left and right if op == "&" else left or right


def _compile(node):
    op = node[0]
    if op in _SYMBOLS:
        return node[0].lower()
    left = _compile(node[1])
    if op == "!":
        return f"(!{left})"
    right = _compile(node[2])
    if op == "->":
        return f"((!{left}) || {right})"
    return f"({left} {op * 2} {right})"


def _checked_facts(facts):
    if facts is None:
        return {}
    error = "수치 조건은 A~F에 각각 하나씩 0 이상 10의 40제곱 이하인 정수로 지정하세요."
    if type(facts) is not list or len(facts) > 6:
        raise ValueError(error)
    result = {}
    for fact in facts:
        if type(fact) is not dict or set(fact) != {"symbol", "left", "op", "right"}:
            raise ValueError(error)
        symbol, a, op, b = (fact[key] for key in ("symbol", "left", "op", "right"))
        if (type(symbol) is not str or symbol not in _SYMBOLS or symbol in result
                or type(op) is not str or op not in _COMPARISONS
                or any(type(n) is not int or not 0 <= n <= 10**40 for n in (a, b))):
            raise ValueError(error)
        value = {"ge": a >= b, "gt": a > b, "le": a <= b, "lt": a < b}[op]
        result[symbol] = (f"(({a} : Nat) {_COMPARISONS[op]} {b})", value)
    return dict(sorted(result.items()))


def _certificate(premises, conclusion, symbols, facts, status, witness, counterexample, core):
    args = " ".join(s.lower() for s in symbols)
    lines = [
        "-- Generated Boolean formulas. Implication P -> Q is (!P) || Q.",
        "-- The mathematical check does not certify the provenance of the inputs.",
        "set_option linter.unusedVariables false",
    ]
    goals = []
    bindings = []
    for key, (expr, value) in facts.items():
        lines.append(f"def observation{key} : Bool := decide {expr}")
        goals.append((f"observation{key}_checked", f"observation{key} = {str(value).lower()}"))
        bindings.append(f"({key.lower()} == observation{key})")
    for i, node in enumerate(premises, 1):
        lines.append(f"def premise{i} ({args} : Bool) : Bool := {_compile(node)}")
    lines.append(f"def claim ({args} : Bool) : Bool := {_compile(conclusion)}")

    def conjunction(indices):
        terms = bindings + [f"(premise{i} {args})" for i in indices]
        return " && ".join(terms) or "true"

    indices = list(range(1, len(premises) + 1))
    lines.append(f"def assumptions ({args} : Bool) : Bool := {conjunction(indices)}")
    if status != "undetermined":
        def proposition(name):
            left = f"{name} {args}"
            if status == "inconsistent":
                return f"∀ {args} : Bool, {left} = false"
            target = "true" if status == "entailed" else "false"
            return f"∀ {args} : Bool, {left} = true → claim {args} = {target}"

        goals.append((f"argument_{status}", proposition("assumptions")))
        if core != indices:
            lines.append(f"def sufficient ({args} : Bool) : Bool := {conjunction(core)}")
            goals.append(("sufficient_premises", proposition("sufficient")))
    for label, model, value in (("witness", witness, "true"), ("counterexample", counterexample, "false")):
        if model is not None:
            values = " ".join(str(model[s]).lower() for s in symbols)
            goals.append((label, f"assumptions {values} = true ∧ claim {values} = {value}"))

    # Bind each expected checker message to this exact set of formal propositions.
    suffix = sha256(repr((lines, goals)).encode()).hexdigest()[:16]
    names = []
    for label, proposition in goals:
        name = f"{label}_{suffix}"
        names.append(name)
        lines.extend(["", f"theorem {name} : {proposition} := by decide", f"#print axioms {name}"])
    return "\n".join(lines) + "\n", names


def _binary():
    value = os.environ.get("RESEARCH_LEAN_BIN", "")
    binary = Path(value)
    try:
        return value if binary.is_absolute() and binary.is_file() and os.access(value, os.X_OK) else None
    except (ValueError, OSError):
        return None


def available() -> bool:
    return _binary() is not None


def _run(binary, args, *, source="", timeout=2):
    with TemporaryDirectory(prefix="jh-proof-") as directory:
        return subprocess.run(
            [binary, *args], input=source, text=True, encoding="utf-8", errors="replace",
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout, check=False,
            cwd=directory, env={"LANG": "C.UTF-8", "HOME": directory},
        )


def _version(binary):
    check = _run(binary, ["--version"])
    match = re.fullmatch(r"Lean \(version (4\.\d+\.\d+), [^\n]+\)", check.stdout.strip())
    return match[1] if not check.returncode and match else None


def lean_version() -> str | None:
    binary = _binary()
    try:
        return _version(binary) if binary else None
    except (OSError, subprocess.SubprocessError):
        return None


def _check(source, names):
    binary = _binary()
    if not binary:
        return "unavailable", None
    if not _WORKERS.acquire(timeout=1):
        return "error", None
    version = None
    try:
        version = _version(binary)
        if version:
            check = _run(binary, ["-j1", "-M768", "-T1500000", "--stdin"], source=source, timeout=8)
            expected = [f"'{name}' does not depend on any axioms" for name in names]
            if check.returncode == 0 and check.stdout.strip().splitlines() == expected:
                return "verified", version
    except (OSError, subprocess.SubprocessError):
        pass
    finally:
        _WORKERS.release()
    return "error", version


def verify_argument(premises: list[str], conclusion: str, *, facts: list[dict] | None = None) -> dict:
    """Check all assignments; distinguish model absence from negative entailment."""
    if type(premises) is not list or len(premises) > 8:
        raise ValueError("전제는 8개까지 입력하세요.")
    parsers = [_Parser(raw) for raw in [*premises, conclusion]]
    *nodes, claim = (parser.parse() for parser in parsers)
    known = _checked_facts(facts)
    symbols = sorted(set(known).union(*(parser.symbols for parser in parsers)))
    models = [dict(zip(symbols, values, strict=True)) for values in product((False, True), repeat=len(symbols))]
    allowed = [m for m in models if all(m[k] == value for k, (_, value) in known.items())]
    truth = [[_evaluate(expr, m) for m in allowed] for expr in [*nodes, claim]]

    def classify(chosen):
        positive, negative = None, None
        for index, model in enumerate(allowed):
            if all(truth[i][index] for i in chosen):
                if truth[-1][index]:
                    positive = model
                else:
                    negative = model
        status = ("undetermined" if positive and negative else "entailed" if positive
                  else "refuted" if negative else "inconsistent")
        return status, positive, negative

    indices = range(len(nodes))
    status, witness, counterexample = classify(indices)
    core = []
    warnings = []
    if status == "undetermined":
        warnings.append("같은 전제에서 결론이 참인 경우와 거짓인 경우가 모두 가능합니다. 두 경우를 구분할 근거를 추가하세요.")
    else:
        # Cardinality-minimal, then lexicographically first. At most 256 subsets.
        core = next([i + 1 for i in subset] for k in range(len(nodes) + 1)
                    for subset in combinations(indices, k) if classify(subset)[0] == status)
        if status == "inconsistent":
            warnings.append("전제를 동시에 만족할 수 없습니다. 충돌하는 전제부터 다시 검토하세요.")
        elif not core:
            warnings.append("전제가 없어도 결론의 참거짓이 정해집니다. 수치 조건이나 결론 자체를 확인하세요.")
        if len(core) < len(nodes):
            warnings.append("최소 근거 집합에서 제외된 전제는 이번 판정에 필요하지 않습니다.")
    for i, node in enumerate(nodes, 1):
        if node == claim or all(_evaluate(node, m) == _evaluate(claim, m) for m in models):
            warnings.append(f"전제 {i}이 결론과 논리적으로 같습니다. 순환 논증인지 확인하세요.")

    source, names = _certificate(nodes, claim, symbols, known, status, witness, counterexample, core)
    checked, version = _check(source, names)
    if checked != "verified":
        warnings.append("Lean 커널 검증을 완료하지 못했습니다. 진리표의 판정만 제공됩니다.")
    return {
        "status": status, "lean_status": checked, "lean_version": version, "source": source,
        "source_sha256": sha256(source.encode()).hexdigest(), "variables": symbols,
        "witness": witness, "counterexample": counterexample, "used_premises": core, "warnings": warnings,
    }
