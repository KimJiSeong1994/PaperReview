"""Re-score paired answers locally. Only aggregate results leave this module."""
from __future__ import annotations

import csv
from dataclasses import dataclass
import hashlib
import io
import json
import re
import unicodedata

MAX_FILE_BYTES = 1_048_576
MAX_ROWS = 5_000
MAX_SLICES = 20
_SHARED = {"query_id", "dataset_version", "split"}
_REFERENCE = _SHARED | {"question_type", "reference"}
_PREDICTIONS = _SHARED | {"baseline", "candidate"}
_LATENCY = {"baseline_ms", "candidate_ms"}
_LENGTH = {"query_id": 128, "dataset_version": 80, "split": 48, "question_type": 48}
_SCALE = 10**12


def normalize_query_id(value: str) -> str:
    """Preserve case and internal spacing, but collapse equivalent Unicode spellings."""
    return unicodedata.normalize("NFC", value.strip())


def query_id_digests(value: str) -> tuple[str, ...]:
    """Canonical first, followed by legacy spellings still present in older ledgers."""
    canonical = normalize_query_id(value)
    forms = dict.fromkeys([canonical, unicodedata.normalize("NFD", canonical), value.strip()])
    return tuple(hashlib.sha256(form.encode()).hexdigest() for form in forms)


class _JsonNumber(str):
    """Preserve JSON number tokens exactly, distinct from string IDs and answers."""


def _scaled(raw: str, label: str) -> int:
    if not isinstance(raw, str) or not re.fullmatch(r"\+?[0-9]{1,15}(?:\.[0-9]{1,12})?", raw):
        raise ValueError(f"{label}에는 정수 15자리, 소수 12자리 이내의 음이 아닌 숫자를 입력하세요.")
    integer, _, fraction = raw.partition(".")
    return int(integer) * _SCALE + int(fraction.ljust(12, "0"))


def _distinct_fields(pairs):
    row = dict(pairs)
    if len(row) != len(pairs):
        raise ValueError("JSON에 이름이 중복된 필드가 있습니다.")
    return row


def _records(text: str):
    text = text.removeprefix("\ufeff")
    if text.lstrip().startswith(("[", "{")):
        try:
            rows = json.loads(text, object_pairs_hook=_distinct_fields, parse_int=_JsonNumber,
                              parse_float=_JsonNumber, parse_constant=_JsonNumber)
        except (json.JSONDecodeError, RecursionError):
            raise ValueError("올바른 JSON 배열을 입력하세요.") from None
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ValueError("JSON 파일은 행별 객체를 담은 배열이어야 합니다.")
        yield from rows
        return
    try:
        reader = csv.reader(io.StringIO(text, newline=""), strict=True)
        columns = next(reader, [])
        if not columns or len(set(columns)) != len(columns):
            raise ValueError("CSV 열 이름이 없거나 중복되었습니다.")
        for values in reader:
            if len(values) != len(columns):
                raise ValueError("CSV 열 수가 헤더와 일치하지 않습니다.")
            yield dict(zip(columns, values, strict=True))
    except csv.Error:
        raise ValueError("CSV의 따옴표와 필드 길이를 확인하세요.") from None


def _load(text: str, *, reference: bool):
    if not isinstance(text, str) or len(text) > MAX_FILE_BYTES:
        raise ValueError("파일마다 UTF-8 텍스트를 1MB 이내로 입력하세요.")
    try:
        data = text.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("파일을 UTF-8 형식으로 저장하세요.") from None
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("파일마다 UTF-8 텍스트를 1MB 이내로 입력하세요.")

    rows = {}
    columns = None
    version = None
    for index, row in enumerate(_records(text), 1):
        if index > MAX_ROWS:
            raise ValueError("파일당 질문은 5,000개까지 지원합니다.")
        if columns is None:
            columns = set(row)
            if reference and columns != _REFERENCE:
                raise ValueError("정답 파일의 열은 query_id, dataset_version, split, question_type, reference입니다.")
            if not reference and columns not in (_PREDICTIONS, _PREDICTIONS | _LATENCY):
                raise ValueError("예측 파일은 query_id, dataset_version, split, baseline, candidate가 필요하며 지연 시간은 baseline_ms와 candidate_ms를 함께 넣으세요.")
        if row.keys() != columns:
            raise ValueError("같은 파일의 모든 행은 동일한 열을 가져야 합니다.")
        for key, raw in row.items():
            if key in _LATENCY:
                row[key] = _scaled(raw, "지연 시간")
                continue
            if type(raw) is not str or not raw.strip() or len(raw) > _LENGTH.get(key, 4000):
                raise ValueError(f"{index}번째 행의 {key} 값과 길이를 확인하세요. 빈 답은 NO_ANSWER처럼 명시하세요.")
            if "\x00" in raw or re.search(r"[\ud800-\udfff]", raw) or (key in _LENGTH and not raw.isprintable()):
                raise ValueError(f"{index}번째 행의 {key}에 지원하지 않는 문자가 있습니다.")
            row[key] = normalize_query_id(raw) if key == "query_id" else raw.strip()
        if row["query_id"] in rows:
            raise ValueError("같은 파일에 중복된 query_id가 있습니다.")
        current = row["dataset_version"], row["split"]
        if version and current != version:
            raise ValueError("한 파일에 데이터 판본이나 분할이 섞여 있습니다.")
        version = current
        rows[row["query_id"]] = row
    if not rows:
        raise ValueError("비교할 질문이 한 개 이상 필요합니다.")
    return rows, version, hashlib.sha256(data).hexdigest()


def _percentage(numerator: int, denominator: int, *, signed=False, unit="%") -> str:
    # Round only for display. A non-zero improvement must not look like exactly zero.
    hundredths = (abs(numerator) * 10_000 + denominator // 2) // denominator
    sign = "-" if numerator < 0 else "+" if signed and numerator else ""
    if numerator and not hundredths:
        return f"{sign}0.01{unit} 미만"
    whole, digits = divmod(hundredths, 100)
    return sign + f"{whole}.{digits:02d}".rstrip("0").rstrip(".") + unit


@dataclass
class _Scores:
    count: int = 0
    baseline: int = 0
    candidate: int = 0

    def add(self, answer: str, row: dict):
        self.count += 1
        self.baseline += row["baseline"] == answer
        self.candidate += row["candidate"] == answer

    def summary(self, label: str) -> dict:
        return {
            "question_type": label, "count": self.count,
            "baseline_correct": self.baseline, "candidate_correct": self.candidate,
            "baseline": _percentage(self.baseline, self.count),
            "candidate": _percentage(self.candidate, self.count),
            "delta": _percentage(self.candidate - self.baseline, self.count, signed=True, unit="%p"),
        }


def _milliseconds(value: int) -> str:
    whole, fraction = divmod(value, _SCALE)
    return f"{whole}.{fraction:012d}".rstrip("0").rstrip(".")


def evaluate_replay(reference: str, predictions: str, *, minimum_gain: str,
                    max_null_drop: str, max_latency_increase: str,
                    sample_ids: list[str] | None = None) -> dict:
    """Re-evaluate exact matches. The optional ID receipt is private to the caller's ledger."""
    gain = _scaled(minimum_gain, "최소 개선 폭")
    drop = _scaled(max_null_drop, "Null 정확도 하락 한도")
    increase = _scaled(max_latency_increase, "지연 시간 증가 한도")
    if max(gain, drop) > 100 * _SCALE:
        raise ValueError("최소 개선 폭과 Null 정확도 하락 한도는 0~100%p 이내여야 합니다.")

    truth, version, reference_hash = _load(reference, reference=True)
    answers, prediction_version, prediction_hash = _load(predictions, reference=False)
    if version != prediction_version:
        raise ValueError("정답과 예측 파일의 데이터 판본과 분할을 동일하게 맞추세요.")
    if truth.keys() != answers.keys():
        raise ValueError("정답과 예측 파일의 query_id 목록이 다릅니다. 누락·추가된 질문을 확인하세요.")

    overall = _Scores()
    groups: dict[str, _Scores] = {}
    for query, row in truth.items():
        kind = row["question_type"]
        if kind.casefold() == "null":
            kind = "Null"
        overall.add(row["reference"], answers[query])
        groups.setdefault(kind, _Scores()).add(row["reference"], answers[query])
        if len(groups) > MAX_SLICES:
            raise ValueError("질문 유형은 최대 20개까지 지원합니다.")

    # Compare products rather than rounded percentages, including exact boundary ties.
    failed = []
    pending = []
    if (overall.candidate - overall.baseline) * 100 * _SCALE < overall.count * gain:
        failed.append("전체 정확도 개선 폭이 목표에 미치지 못했습니다.")
    null = groups.get("Null")
    if null is None:
        pending.append("Null 유형이 없어 근거 없는 질문의 정확도 하락을 확인할 수 없습니다.")
    elif (null.baseline - null.candidate) * 100 * _SCALE > null.count * drop:
        failed.append("Null 유형의 정확도 하락이 한도를 초과했습니다.")

    latency = None
    if "baseline_ms" in next(iter(answers.values())):
        index = (95 * overall.count - 1) // 100
        baseline = sorted(row["baseline_ms"] for row in answers.values())[index]
        candidate = sorted(row["candidate_ms"] for row in answers.values())[index]
        latency = {"baseline_ms": _milliseconds(baseline), "candidate_ms": _milliseconds(candidate),
                   "relative": _percentage(candidate - baseline, baseline, signed=True) if baseline else None}
        if not baseline:
            pending.append("기준 p95가 0ms여서 상대 증가율을 계산할 수 없습니다.")
        elif (candidate - baseline) * 100 * _SCALE > baseline * increase:
            failed.append("p95 지연 시간 증가율이 한도를 초과했습니다.")
    else:
        pending.append("두 방법의 지연 시간이 없어 p95를 확인할 수 없습니다.")

    if sample_ids is not None:
        sample_ids.extend(truth)
    return {
        "dataset_version": version[0], "split": version[1], "count": overall.count,
        "overall": overall.summary("전체"),
        "slices": [groups[k].summary(k) for k in sorted(groups)], "latency": latency,
        "verdict": "missed" if failed else "pending" if pending else "met", "reasons": failed + pending,
        "limits": {"minimum_gain": minimum_gain, "max_null_drop": max_null_drop,
                   "max_latency_increase": max_latency_increase},
        "reference_sha256": reference_hash, "predictions_sha256": prediction_hash,
    }
