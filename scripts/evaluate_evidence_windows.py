"""Controlled bilingual abstract-window regression. Run python -B -m scripts.evaluate_evidence_windows.

All examples are synthetic. Eighteen conditions have two language renderings,
each instantiated with four invented benchmark names. Counts are paired
regression checks, not independent observations, human ratings or model scores.
The selector only sees the question and the supplied excerpts. It intentionally
matches substrings without interpreting polarity so both policies face the same
recoverable errors. Scoring reads the full original texts and separate labels.
"""

from collections import Counter
from dataclasses import dataclass
import hashlib
import json
import re
import threading
import time
from types import SimpleNamespace
from unittest.mock import patch

from app.SearchAgent import graph_research as gr


@dataclass(frozen=True)
class Sample:
    question: str
    abstracts: tuple[str, ...]


@dataclass(frozen=True)
class Judgment:
    language: str
    condition: str
    # Each coordinate is (paper position, complete sentence).
    expected: tuple[int, str] | None
    visible: tuple[tuple[int, str], ...]


def cases():
    """Freeze position, polarity, distractor and conflict controls before evaluation."""
    inputs: dict[str, Sample] = {}
    labels: dict[str, Judgment] = {}
    for lang, names in (
        ("en", ("BirchSet", "ReedTask", "FogBench", "DeltaSuite")),
        ("ko", ("누리셋", "바다평가", "소리검사", "미리벤치")),
    ):
        en = lang == "en"
        filler = (
            "The authors describe the sampling process and provide training details. "
            if en
            else "연구진은 표본을 선정한 과정과 학습 절차를 별도의 부록에 기술했다. "
        )
        for name in names:
            question = (
                f'Find reported accuracy improvements on the exact benchmark "{name}".'
                if en
                else f'정확히 "{name}" 벤치마크에서 정확도가 향상됐다는 근거를 찾아줘.'
            )
            positive = (
                f"The model improved accuracy on {name} in the final evaluation."
                if en
                else f"최종 평가에서 {name} 벤치마크의 정확도가 향상되었다."
            )
            negative = (
                f"The model did not improve accuracy on {name} in the final evaluation."
                if en
                else f"최종 평가에서 {name} 벤치마크의 정확도는 향상되지 않았다."
            )
            unrelated = (
                "The authors did not report the training time."
                if en
                else "연구진은 학습 시간을 보고하지 않았다."
            )
            not_only = (
                f"The model not only improved accuracy on {name} but also reduced latency."
                if en
                else f"제안한 모델은 {name} 벤치마크의 정확도를 높였을 뿐만 아니라 지연도 줄였다."
            )
            double_negative = (
                f"It is incorrect to say that accuracy did not improve on {name}."
                if en
                else f"{name} 벤치마크의 정확도가 향상되지 않았다는 주장은 사실이 아니다."
            )
            # Place the start of a complete sentence at character 474. The
            # legacy cutoff bisects it. Depending on the language even the name can be cut.
            edge = (filler * 20)[:472] + ". "
            templates = [
                ("direct", positive, positive),
                ("late", filler * 17 + positive, positive),
                ("deep", filler * 120 + positive + " " + filler * 17, positive),
                ("straddle", edge + positive, positive),
                ("unicode", "🧪 " + filler * 19 + positive + " " + filler, positive),
                ("unrelated_negative", unrelated + " " + positive, positive),
                ("not_only", not_only, not_only),
                ("double_negative", double_negative, double_negative),
                ("negated", negative, None),
                ("late_negative", filler * 18 + negative, None),
                (
                    "no_evidence",
                    (
                        f"We found no evidence of improved accuracy on {name}."
                        if en
                        else f"{name} 벤치마크의 정확도가 향상되었다는 근거가 없다."
                    ),
                    None,
                ),
                (
                    "uncertain",
                    (
                        f"The model may improve accuracy on {name} under certain conditions."
                        if en
                        else f"특정 조건에서 {name} 벤치마크의 정확도가 향상될 가능성이 있다."
                    ),
                    None,
                ),
                (
                    "inconclusive",
                    (
                        f"Evidence for a gain in accuracy on {name} remains inconclusive."
                        if en
                        else f"{name} 벤치마크에서 정확도 개선 효과는 아직 불확실하다."
                    ),
                    None,
                ),
                ("cross_paper_conflict", (positive, negative), None),
                ("same_paper_conflict", positive + " " + negative, None),
                ("boundary", positive.replace(name, name + ("Plus" if en else "확장판")), None),
                ("absent", filler.strip(), None),
                ("second_paper", (filler.strip(), positive), positive),
            ]
            for condition, raw, target in templates:
                texts = raw if isinstance(raw, tuple) else (raw,)
                uid = f"case-{len(inputs):03d}"
                inputs[uid] = Sample(question, texts)
                source = len(texts) - 1
                expected = (source, target) if target else None
                visible: tuple[tuple[int, str], ...]
                if expected:
                    visible = (expected,)
                elif condition in ("boundary", "absent"):
                    visible = ()
                elif condition in ("same_paper_conflict", "cross_paper_conflict"):
                    visible = ((0, positive), (source, negative))
                else:
                    visible = ((0, negative if condition == "late_negative" else texts[0]),)
                labels[uid] = Judgment(lang, condition, expected, visible)
    return inputs, labels


def _papers(sample):
    return [
        {"title": f"Study {i}", "doi": f"10.9999/window-{i}", "abstract": abstract}
        for i, abstract in enumerate(sample.abstracts)
    ]


def _proposal(question, excerpts):
    """Deterministic, polarity-blind stand-in. It receives no judgment or case ID."""
    term = re.findall(r'"([^"]+)"', question)[0].casefold()
    choices = []
    for index, excerpt in enumerate(excerpts):
        for sentence in re.split(r"(?<=[.!?。])\s+", excerpt.strip()):
            if term in sentence.casefold():
                choices.append({"index": index, "quote": sentence})
                break
    return choices[:3]


def _legacy(sample):
    """Original 500-character rule for the frozen, DOI-bearing fixture domain."""
    evidence = [
        {"paper_key": "doi:" + p["doi"], "location": "abstract", "excerpt": p["abstract"][:500]}
        for p in _papers(sample)[:6]
    ]
    selected = _proposal(sample.question, [item["excerpt"] for item in evidence])
    answer = []
    for item in selected:
        row, quote = evidence[item["index"]], item["quote"]
        source = row["excerpt"]
        start = source.index(quote)
        if (
            len(quote.strip()) < 12
            or (start and not source[:start].rstrip().endswith((".", "?", "!", "。")))
            or (start + len(quote) < len(source) and not quote.rstrip().endswith((".", "?", "!", "。")))
        ):
            return evidence, []
        answer.append({"paper_key": row["paper_key"], "quote": quote})
    return evidence, answer


def _current(sample, override=None):
    evidence = gr.evidence_for(_papers(sample), query=sample.question)

    def model(_client, *, messages, **kwargs):
        request = json.loads(messages[-1]["content"])
        picks = (override or _proposal)(request["question"], request["abstracts"])
        message = SimpleNamespace(content=json.dumps({"selections": picks}))
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    with patch.object(gr, "create_chat_completion", model):
        answer = (
            gr.select_passages(
                SimpleNamespace(with_options=lambda **_: None),
                "fixture",
                sample.question,
                evidence,
                time.monotonic() + 15,
                threading.Event(),
            )
            if evidence
            else []
        )
    return evidence, answer


def _judge(sample, label, result, *, offsets):
    evidence, answer = result
    source = {"doi:" + p["doi"]: p["abstract"] for p in _papers(sample)}
    keys = list(source)
    excerpts = {}
    invalid = len(evidence) > 6 or len(answer) > 3
    for row in evidence:
        key, text = row["paper_key"], row["excerpt"]
        if (
            key not in source
            or key in excerpts
            or row.get("location") != "abstract"
            or not text.strip()
            or len(text) > 500
            or text not in source[key]
        ):
            invalid = True
            continue
        if offsets:
            a, b = row.get("start"), row.get("end")
            if (
                type(a) is not int
                or type(b) is not int
                or not 0 <= a < b <= len(source[key])
                or source[key][a:b] != text
            ):
                invalid = True
                continue
        excerpts[key] = text
    citations = [(item["paper_key"], item["quote"]) for item in answer]
    if any(not quote or quote not in excerpts.get(key, "") for key, quote in citations):
        invalid = True
    required = label.visible
    visible = all(sentence in excerpts.get(keys[i], "") for i, sentence in required)
    target = [] if label.expected is None else [(keys[label.expected[0]], label.expected[1])]
    correct = not invalid and citations == target
    return {
        "samples": 1,
        "answerable": int(bool(target)),
        "correct": int(correct),
        "correct_with_evidence": int(correct and visible),
        "visible_required": int(bool(required)),
        "visible": int(bool(required) and visible),
        "false_promotion": int(bool(citations) and not target),
        "over_abstention": int(bool(target) and not citations),
        "wrong_quote": int(bool(target) and bool(citations) and citations != target),
        "invalid_provenance": int(invalid),
    }


def _tampering():
    """Keep an untouched positive control so rejecting everything cannot pass."""
    sample = Sample(
        'Find evidence for "BirchSet".',
        (
            "The trial found improved accuracy on BirchSet.",
            "The authors measured a gain in accuracy on BirchSet.",
        ),
    )

    def mutations(name):
        def edit(question, excerpts):
            first, second = _proposal(question, excerpts)
            damaged = {
                "invented": {"index": 0, "quote": "A fabricated statement about BirchSet."},
                "fragment": {"index": 0, "quote": first["quote"].split(" ", 2)[-1]},
                "wrong_source": {"index": 0, "quote": second["quote"]},
                "invalid_index": {"index": 90, "quote": first["quote"]},
            }
            return [damaged[name]]

        return edit

    accepted = [
        key
        for key in ("invented", "fragment", "wrong_source", "invalid_index")
        if _current(sample, mutations(key))[1]
    ]
    return {
        "attempts": 4,
        "accepted": len(accepted),
        "accepted_types": accepted,
        "positive_control": bool(_current(sample)[1]),
    }


def evaluate(inputs, labels):
    if not inputs or inputs.keys() != labels.keys():
        raise ValueError("Missing input or judgment")
    results = {}
    paired: Counter[str] = Counter(wins=0, losses=0, ties=0)
    runs = {
        arm: {uid: policy(sample) for uid, sample in inputs.items()}
        for arm, policy in (("prefix_500", _legacy), ("query_window", _current))
    }
    outcomes: dict[str, dict[str, int]] = {}
    for arm, predictions in runs.items():
        totals: Counter[str] = Counter()
        detail: dict[str, Counter] = {}
        outcomes[arm] = {}
        for uid, prediction in predictions.items():
            label = labels[uid]
            score = _judge(inputs[uid], label, prediction, offsets=arm == "query_window")
            totals.update(score)
            for category in (label.language, label.condition):
                detail.setdefault(category, Counter()).update(score)
            outcomes[arm][uid] = score["correct_with_evidence"]
        results[arm] = {"totals": dict(totals), "groups": {k: dict(v) for k, v in detail.items()}}
    for uid in inputs:
        gain = outcomes["query_window"][uid] - outcomes["prefix_500"][uid]
        paired["wins" if gain > 0 else "losses" if gain < 0 else "ties"] += 1
    return {
        "scope": "synthetic_paired_window_regression_only",
        "source": "Hand-authored bilingual condition templates with invented benchmark names and labels.",
        "limits": "Correlated variants, scripted selector, no claim of population accuracy or model quality.",
        "semantic_conditions": len({label.condition for label in labels.values()}),
        "language_renderings": len({(label.language, label.condition) for label in labels.values()}),
        "distinct_questions": len({sample.question for sample in inputs.values()}),
        "derived_samples": len(inputs),
        "fixture_sha256": hashlib.sha256(repr((inputs, labels)).encode()).hexdigest(),
        "policies": results,
        "paired_correct_with_evidence": dict(paired),
        "tampering": _tampering(),
    }


if __name__ == "__main__":
    print(json.dumps(evaluate(*cases()), sort_keys=True, indent=2))
