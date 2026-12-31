"""Bind a complete claim to one unambiguous row, column, value and unit."""

from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
import re

_UNIT = r"%p|%|ms/query|ms|s|GB|MB|tokens?"
_NUMBER = re.compile(rf"([+-]?\d{{1,15}}(?:\.\d{{1,12}})?)\s*({_UNIT})?")
_HEADER_UNIT = re.compile(rf"[\[(]\s*({_UNIT}|초|밀리초)\s*[\])]")
_SEPARATOR = re.compile(r":?-{3,}:?")
_CAPTION = re.compile(r"^(?:Table|표)\s*[A-Za-z]?\d+(?:\.\d+)*\b", re.I)
_CONTROLS = {
    "dataset": "dataset",
    "데이터셋": "dataset",
    "split": "split",
    "분할": "split",
    "model": "model",
    "모델": "model",
    "budget": "budget",
    "예산": "budget",
    "protocol": "protocol",
    "평가 절차": "protocol",
}


@dataclass(frozen=True)
class Cell:
    table: str
    row: str
    column: str
    value: str
    page: int | None
    conditions: dict[str, str]
    question_type: bool


def _fields(line: str) -> list[str]:
    # Remove only Markdown formatting. Keep empty cells and footnote markers.
    values = line.strip().removeprefix("|").removesuffix("|").split("|")
    return [re.sub(r"^\*\*([^*]+)\*\*$", r"\1", " ".join(v.split())) for v in values]


def _tables(text: str) -> Iterator[Cell]:
    paginated = "\f" in text
    for page, block in enumerate(text.split("\f"), start=1):
        lines = block.splitlines()
        ordinal = 0
        for i in range(1, len(lines) - 1):
            if "|" not in lines[i] or "---" not in lines[i]:
                continue
            sep, labels = _fields(lines[i]), _fields(lines[i - 1])
            if (
                len(labels) < 2
                or len(labels) != len(sep)
                or not all(_SEPARATOR.fullmatch(v) for v in sep)
            ):
                continue
            ordinal += 1
            caption = _CAPTION.match(lines[i - 2].strip()) if i > 1 else None
            title = caption[0] if caption else f"Extracted table {ordinal}"
            keys = [h.casefold() for h in labels]
            if not all(keys) or len(keys) != len(set(keys)):
                continue
            rows = []
            for line in lines[i + 1 :]:
                if "|" not in line:
                    break
                cols = _fields(line)
                if (
                    len(cols) != len(labels)
                    or not cols[0]
                    or "\\|" in line
                    or "<br" in line.lower()
                ):
                    rows = []
                    break
                rows.append(cols)
            fields = {
                k: _CONTROLS[h] for k, h in enumerate(keys) if k and h in _CONTROLS
            }
            if len(set(fields.values())) != len(fields):
                continue
            categories = {"temporal", "null", "inference", "comparison"}
            by_type = len(categories.intersection(keys)) >= 2
            for cols in rows:
                conditions = {
                    control: cols[k] for k, control in fields.items() if cols[k]
                }
                for k in range(1, len(labels)):
                    if k in fields:
                        continue
                    question_type = by_type and (
                        keys[k] in categories or keys[k].endswith(" overall")
                    )
                    yield Cell(
                        title,
                        cols[0],
                        labels[k],
                        cols[k],
                        page if paginated else None,
                        conditions,
                        question_type,
                    )


def _read_value(statement: str, cell: Cell) -> str | None:
    if (
        not statement.startswith(cell.row)
        or len(cell.row) > 140
        or len(cell.column) > 100
    ):
        return None
    tail = statement[len(cell.row) :]
    if not tail.startswith(("의 ", " ", ": ")):
        return None
    tail = tail.removeprefix("의").removeprefix(":").strip()
    scored = re.fullmatch(r"(?:achieved|achieves|scored|scores) (.+)", tail)
    if scored and scored[1].endswith(" " + cell.column):
        return scored[1][: -(len(cell.column) + 1)]
    if not tail.startswith(cell.column):
        return None
    suffix = tail[len(cell.column) :]
    if cell.question_type or cell.column.casefold() in ("accuracy", "정확도"):
        suffix = suffix.removeprefix(" 정확도")
    value = re.fullmatch(r"(?:은|는|:| =| is| equals)?\s+(.+)", suffix)
    return value[1] if value else None


def bind_cell(claim: str, text: str) -> tuple[Cell, str] | None:
    if "|" not in text or not re.search(r"\d", claim):
        return None
    statement = " ".join(claim.split()).removesuffix(".").removesuffix("이다")
    matched = None
    for cell in _tables(text):
        reported = _read_value(statement, cell)
        actual = _NUMBER.fullmatch(reported) if reported else None
        if actual:
            if matched:
                return cell, "ambiguous"
            matched = (cell, actual)
    if matched is None:
        return None
    cell, actual = matched
    expected = _NUMBER.fullmatch(cell.value)
    if not expected:
        return cell, "unverified"
    units = [
        {"초": "s", "밀리초": "ms"}.get(u, u) for u in _HEADER_UNIT.findall(cell.column)
    ]
    if len(units) > 1 or (units and expected[2] and expected[2] != units[0]):
        return cell, "unverified"
    if (expected[2] or (units[0] if units else None)) != actual[2]:
        return cell, "unverified"
    status = (
        "verified" if Decimal(expected[1]) == Decimal(actual[1]) else "contradicted"
    )
    return cell, status
