"""Offline search over a fixed routing rule. Proposers see only exploration aggregates."""

from __future__ import annotations

import hashlib
import json

from .research_replay import (
    MAX_FILE_BYTES, MAX_ROWS, _LATENCY, _LENGTH, _PREDICTIONS, _REFERENCE,
    _SCALE, _milliseconds, _percentage, _records, _scaled, normalize_query_id, query_id_digests,
)

_SPLITS = ("explore", "confirm")
_NUMERIC = _LATENCY | {"router_ms", "route_score"}
_ROUTING = _PREDICTIONS | _NUMERIC


def _probability(raw: str) -> int:
    value = _scaled(raw, "분류 점수와 임계값")
    if value > _SCALE:
        raise ValueError("분류 점수와 임계값은 0~1 사이여야 합니다.")
    return value


def _limits(program: dict) -> tuple[int, int, int]:
    gain = _scaled(program.get("minimum_gain"), "최소 개선 폭")
    drop = _scaled(program.get("max_null_drop"), "Null 정확도 하락 한도")
    increase = _scaled(program.get("max_latency_increase"), "지연 시간 증가 한도")
    if max(gain, drop) > 100 * _SCALE:
        raise ValueError("최소 개선 폭과 Null 정확도 하락 한도는 0~100%p 이내여야 합니다.")
    return gain, drop, increase


def _approved(program: dict) -> dict[int, str]:
    options = program.get("thresholds")
    if not isinstance(options, list) or not 2 <= len(options) <= 15:
        raise ValueError("임계값을 2~15개 지정하세요.")
    choices = {_probability(raw): raw for raw in options}
    if len(choices) != len(options):
        raise ValueError("중복된 임계값이 있습니다.")
    if program.get("strategy") not in ("adaptive", "fixed"):
        raise ValueError("탐색 방식을 확인하세요.")
    return choices


def _load_file(text: str, columns: set[str]):
    if not isinstance(text, str) or len(text) > MAX_FILE_BYTES:
        raise ValueError("파일당 최대 1 MiB의 UTF-8 텍스트를 지원합니다.")
    try:
        contents = text.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("파일을 UTF-8 형식으로 저장하세요.") from None
    if len(contents) > MAX_FILE_BYTES:
        raise ValueError("파일당 최대 1 MiB의 UTF-8 텍스트를 지원합니다.")
    rows = {}
    version = None
    for n, row in enumerate(_records(text), 1):
        if n > MAX_ROWS:
            raise ValueError("파일당 질문은 5,000개까지 지원합니다.")
        if row.keys() != columns:
            raise ValueError("필수 열과 일치하지 않습니다. 열 목록은 " + ", ".join(sorted(columns)) + "입니다.")
        for key, raw in row.items():
            if key in _NUMERIC:
                row[key] = _probability(raw) if key == "route_score" else _scaled(raw, "지연 시간")
                continue
            if (type(raw) is not str or not raw.strip() or len(raw) > _LENGTH.get(key, 4000)
                    or "\x00" in raw or (key in _LENGTH and not raw.isprintable())):
                raise ValueError(f"{n}번째 행의 {key} 값과 길이를 확인하세요.")
            try:
                raw.encode("utf-8")
            except UnicodeEncodeError:
                raise ValueError(f"{n}번째 행의 {key} 문자를 확인하세요.") from None
            row[key] = normalize_query_id(raw) if key == "query_id" else raw.strip()
        if row["split"] not in _SPLITS:
            raise ValueError("split 열에는 explore 또는 confirm을 지정하세요.")
        if row["query_id"] in rows:
            raise ValueError("질문 ID가 중복되거나 두 분할에 겹칩니다.")
        if version is not None and version != row["dataset_version"]:
            raise ValueError("한 파일에 여러 데이터 판본이 있습니다.")
        version = row["dataset_version"]
        rows[row["query_id"]] = row
    if not rows:
        raise ValueError("파일에 질문이 없습니다.")
    return rows, version, hashlib.sha256(contents).hexdigest()


def _p95(values: list[int]) -> int:
    return sorted(values)[(95 * len(values) - 1) // 100]


def prepare_search(reference: str, predictions: str, program: dict) -> tuple[dict, dict]:
    """Drop all per-question text after joining. Only the manifest can go to the client."""
    _approved(program)
    _limits(program)
    truth, version, ref_hash = _load_file(reference, _REFERENCE)
    guesses, other_version, pred_hash = _load_file(predictions, _ROUTING)
    if version != other_version:
        raise ValueError("두 파일의 데이터 판본이 다릅니다.")
    if truth.keys() != guesses.keys():
        raise ValueError("두 파일의 질문 ID가 다릅니다. 누락과 추가된 질문을 확인하세요.")
    manifest = {"dataset_version": version, "reference_sha256": ref_hash, "predictions_sha256": pred_hash}
    payload = {}
    for split in _SPLITS:
        ids = sorted(k for k, v in truth.items() if v["split"] == split)
        if not ids:
            raise ValueError("explore와 confirm에 서로 다른 질문을 모두 넣으세요.")
        rows = []
        for key in ids:
            answer, pred = truth[key], guesses[key]
            if pred["split"] != split:
                raise ValueError("같은 질문의 분할이 두 파일에서 다릅니다.")
            expected = answer["reference"]
            rows.append([
                pred["route_score"], pred["baseline"] == expected, pred["candidate"] == expected,
                pred["baseline_ms"], pred["candidate_ms"], pred["router_ms"],
                answer["question_type"].casefold() == "null",
            ])
        if not any(r[-1] for r in rows):
            raise ValueError(f"{split}에 근거 없는 질문(Null)이 있어야 하락 한도를 검증할 수 있습니다.")
        if not _p95([r[3] for r in rows]):
            raise ValueError(f"{split}의 기준 p95가 0ms여서 상대 증가율을 계산할 수 없습니다.")
        # Split digests ignore file order. The private, unlinked membership hashes let
        # the run store enforce a per-project holdout without retaining question IDs.
        canonical = json.dumps(ids, ensure_ascii=False, separators=(",", ":")).encode()
        manifest[split + "_count"] = len(rows)
        manifest[split + "_digest"] = hashlib.sha256(canonical).hexdigest()
        digests = [query_id_digests(key) for key in ids]
        payload[split + "_ids"] = sorted(group[0] for group in digests)
        aliases = [item for group in digests for item in group[1:]]
        if aliases:
            payload[split + "_aliases"] = sorted(aliases)
        # Do not preserve file order or the lexicographic order of identifiers.
        payload[split] = sorted(rows)
    return manifest, payload


def score_threshold(rows: list, threshold: str, program: dict) -> dict:
    """Apply one approved cutoff to exactly one split. Compare before rounding for display."""
    limit = _probability(threshold)
    choices = _approved(program)
    if limit not in choices:
        raise ValueError("승인되지 않은 임계값입니다.")
    gain, drop, increase = _limits(program)
    if not rows:
        raise ValueError("평가할 질문이 없습니다.")
    base_correct = routed_correct = routed = null_count = null_gain = 0
    original_ms, policy_ms = [], []
    for score, base_ok, alt_ok, base_ms, alt_ms, router_ms, is_null in rows:
        # Routing deliberately has no access to the label, outcome or question type.
        switched = score >= limit
        correct = alt_ok if switched else base_ok
        routed += switched
        base_correct += base_ok
        routed_correct += correct
        if is_null:
            null_count += 1
            null_gain += correct - base_ok
        original_ms.append(base_ms)
        policy_ms.append(router_ms + (alt_ms if switched else base_ms))

    original, policy = _p95(original_ms), _p95(policy_ms)
    if not null_count or not original:
        raise ValueError("Null 질문과 양의 기준 p95가 필요합니다.")
    violations = []
    reasons = []
    count = len(rows)
    delta = routed_correct - base_correct
    # Both selection and independent confirmation require strict improvement.
    if delta <= 0 or delta * 100 * _SCALE < count * gain:
        violations.append("accuracy")
        if not routed:
            reasons.append("후보 경로를 사용한 문항이 없습니다.")
        elif not delta:
            reasons.append("기준과 정답 수가 같아 개선을 확인할 수 없습니다.")
        else:
            reasons.append("전체 정확도 개선 폭이 목표에 미치지 못했습니다.")
    if -null_gain * 100 * _SCALE > null_count * drop:
        violations.append("null")
        reasons.append("근거 없는 질문의 정확도 하락이 한도를 초과했습니다.")
    if (policy - original) * 100 * _SCALE > original * increase:
        violations.append("latency")
        reasons.append("분류 시간을 포함한 p95 지연 시간 증가율이 한도를 초과했습니다.")
    return {
        "threshold": choices[limit], "count": count, "routed": routed, "baseline_correct": base_correct,
        "candidate_correct": routed_correct, "delta": _percentage(delta, count, signed=True, unit="%p"),
        "null_delta": _percentage(null_gain, null_count, signed=True, unit="%p"),
        "baseline_ms": _milliseconds(original), "candidate_ms": _milliseconds(policy),
        "latency_change": _percentage(policy - original, original, signed=True),
        "verdict": "missed" if violations else "met", "violations": violations, "reasons": reasons,
    }


def next_threshold(program: dict, trials: list[dict]) -> tuple[str, str] | None:
    """Choose from the approved list using exploration summaries alone."""
    choices = _approved(program)
    used = [_probability(t["threshold"]) for t in trials]
    if any(value not in choices for value in used):
        raise ValueError("기록된 임계값과 승인된 목록이 다릅니다.")
    remaining = [n for n in choices if n not in used]
    if not remaining:
        return None
    if program["strategy"] == "fixed":
        return choices[remaining[0]], "승인한 순서대로 다음 임계값을 평가합니다."
    remaining.sort()
    if not trials:
        return choices[remaining[len(remaining) // 2]], "승인 범위의 중앙 임계값부터 평가합니다."
    previous = used[-1]
    if set(trials[-1]["violations"]).intersection({"latency", "null"}):
        higher = [n for n in remaining if n > previous]
        if higher:
            return choices[higher[0]], "제한 조건을 넘어서 임계값을 높이고 후보 경로 사용을 줄입니다."
    else:
        lower = [n for n in remaining if n < previous]
        if lower:
            return choices[lower[-1]], "제한 조건을 지켜 임계값을 낮추고 후보 경로의 적용 범위를 넓힙니다."
    nearest = min(remaining, key=lambda n: (abs(previous - n), -n))
    return choices[nearest], "선호하는 방향의 후보를 모두 평가해 가장 가까운 미평가 임계값을 확인합니다."
