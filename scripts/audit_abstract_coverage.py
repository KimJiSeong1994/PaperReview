"""Offline KCI title-keyword location audit. Run python -B -m scripts.audit_abstract_coverage --db data/kci.db.

The sampling frame is the ordered article ID range. We take one successor
per equally spaced midpoint, then drop duplicates. This avoids OFFSET scans.
Query selection is complete before fetching the contents of any abstracts.
All metrics describe literal occurrence, never signed claims or QA accuracy.
"""

import argparse
from collections import Counter
from contextlib import closing
import math
from pathlib import Path
import re
import sqlite3
from time import perf_counter_ns

from app.SearchAgent.graph_research import evidence_for


_TOKEN = {"ko": re.compile(r"[가-힣]+"), "en": re.compile(r"(?<!\w)[a-z]+(?!\w)")}
_GENERIC = {
    "ko": set("연구 연구에서 연구를 분석 효과 결과 영향을 중심으로 관련 대한 고찰 연구방법".split()),
    "en": set(
        "about after among analysis based between effect effects impact research results study their these through using which within".split()
    ),
}
_FIRST_END = re.compile(r"[.!?。！？]+(?=\s|$)")
_PARTICLE = r"(?:에서|으로|에는|까지|부터|보다|에|은|는|이|가|와|과|을|를|의|로|도|만)?"


def _term(title, lang, used):
    """First longest non-generic token unique in that title and unused in the language."""
    tokens = Counter(_TOKEN[lang].findall((title or "").casefold()))
    minimum = 3 if lang == "ko" else 5
    return max(
        (
            term
            for term, n in tokens.items()
            if n == 1 and minimum <= len(term) <= 40 and term not in _GENERIC[lang] and term not in used
        ),
        key=len,
        default=None,
    )


def _sample(db, samples):
    low = db.execute("SELECT rowid FROM kci ORDER BY rowid LIMIT 1").fetchone()
    if low is None:
        raise ValueError("Empty index")
    (high,) = db.execute("SELECT rowid FROM kci ORDER BY rowid DESC LIMIT 1").fetchone()
    used: dict[str, set[str]] = {"ko": set(), "en": set()}
    titles = {}
    for i in range(samples):
        midpoint = low[0] + (high - low[0] + 1) * (2 * i + 1) // (2 * samples)
        row = db.execute(
            "SELECT rowid,title,title_en FROM kci WHERE rowid>=? ORDER BY rowid LIMIT 1",
            (midpoint,),
        ).fetchone()
        if not row or row[0] in titles:
            continue
        terms = {}
        for lang, title in zip(("ko", "en"), row[1:], strict=True):
            term = _term(title, lang, used[lang])
            if term:
                used[lang].add(term)
                terms[lang] = term
        titles[row[0]] = terms
    return titles


def _pattern(term, lang):
    token = re.escape(term)
    return re.compile(token if lang == "ko" else rf"(?<!\w){token}(?!\w)", re.IGNORECASE)


def _span(rows, article, abstract):
    if not rows:
        return None
    row = rows[0]
    a, b = row.get("start"), row.get("end")
    if (
        len(rows) != 1
        or row.get("location") != "abstract"
        or row.get("paper_key") != f"provider:kci:{article}"
        or type(a) is not int
        or type(b) is not int
        or not 0 <= a < b <= len(abstract)
        or b - a > 500
        or row.get("excerpt") != abstract[a:b]
    ):
        raise ValueError("Invalid source locator")
    return a, b


def _locate(article, text, term, times):
    paper = {"kci_id": article, "title": "KCI", "abstract": text}
    query = f'"{term}"'
    start = perf_counter_ns()
    rows = evidence_for([paper], query=query)
    times.append(perf_counter_ns() - start)
    return rows


def _score(abstract, term, lang, article, rows):
    # Evaluate word boundaries in the uncut source, not in a truncated prefix.
    pattern = _pattern(term, lang)
    matches = list(pattern.finditer(abstract))
    full = bool(matches)
    late = full and matches[0].start() >= 500
    prefix = full and matches[0].end() <= 500
    invalid = False
    try:
        span = _span(rows, article, abstract)
    except ValueError:
        invalid = True
        span = None
    hit = span is not None and any(span[0] <= match.start() and match.end() <= span[1] for match in matches)
    counts = {
        "evaluated": 1,
        "full_hit": int(full),
        "full_miss": int(not full),
        "prefix_hit": int(prefix),
        "prefix_missed": int(full and not prefix),
        "prefix_cut_false_hit": int(not prefix and bool(pattern.search(abstract[:500]))),
        "first_after_500": int(late),
        "first_crosses_cut": int(full and not prefix and not late),
        "v2_hit": int(hit),
        "v2_missed": int(full and not hit),
        "v2_late_recovered": int(late and hit),
        "v2_nonmatching_excerpt": int(span is not None and not hit),
        "v2_invalid_locator": int(invalid),
        "wins": int(hit and not prefix),
        "losses": int(prefix and not hit),
    }
    if lang == "ko":
        # Separate diagnostic. Keep the loose Korean substring oracle above unchanged.
        strict = re.compile(r"(?<!\w)" + re.escape(term) + _PARTICLE + r"(?!\w)")
        strict_matches = list(strict.finditer(abstract))
        counts["standalone_or_particle_hit"] = int(bool(strict_matches))
        counts["v2_standalone_or_particle_hit"] = int(
            span is not None and any(span[0] <= m.start() and m.end() <= span[1] for m in strict_matches)
        )
    return counts


def _timing(values):
    return {
        "n": len(values),
        "p95_ms": round(sorted(values)[math.ceil(0.95 * len(values)) - 1] / 1e6, 5) if values else None,
    }


def audit(path: Path, samples: int = 2000):
    if not 1 <= samples <= 20_000:
        raise ValueError("Outside audit budget")
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        frame = _sample(db, samples)
        counts: dict[str, Counter] = {lang: Counter() for lang in _TOKEN}
        times: dict[str, list[int]] = {lang: [] for lang in _TOKEN}
        sentence_times: dict[str, list[int]] = {lang: [] for lang in _TOKEN}
        for number, terms in frame.items():
            abstracts = db.execute("SELECT abstract,abstract_en FROM kci WHERE rowid=?", (number,)).fetchone()
            for lang, abstract in zip(("ko", "en"), abstracts, strict=True):
                totals = counts[lang]
                if lang not in terms:
                    totals["no_unique_title_term"] += 1
                    continue
                if not abstract or not _TOKEN[lang].search(abstract.casefold()):
                    totals["missing_or_other_script"] += 1
                    continue
                article = f"ART{number:09d}"
                term = terms[lang]
                rows = _locate(article, abstract, term, times[lang])
                totals.update(_score(abstract, term, lang, article, rows))
                end = _FIRST_END.search(abstract)
                if end:
                    _locate(article, abstract[: end.end()], term, sentence_times[lang])

    return {
        "scope": "local_kci_lexical_coverage_only",
        "sampling": "distinct successors of equal-width rowid midpoints; not a uniform random sample",
        "title_query": "first longest singleton token not used previously in that language, no abstract access",
        "oracle": "Korean substring and English word boundaries, case insensitive on intact source",
        "latency": "nearest-rank local evidence_for only, excluding SQL, network and model. First sentence uses punctuation.",
        "requested": samples,
        "sampled_articles": len(frame),
        "languages": {
            lang: {
                "counts": dict(stats),
                "abstract": _timing(times[lang]),
                "first_sentence": _timing(sentence_times[lang]),
            }
            for lang, stats in counts.items()
        },
        "locators_valid": all(
            c["evaluated"] and not c["v2_invalid_locator"] and not c["v2_nonmatching_excerpt"]
            for c in counts.values()
        ),
    }


if __name__ == "__main__":
    import json

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=Path("data/kci.db"))
    parser.add_argument("--samples", type=int, default=2000)
    args = parser.parse_args()
    try:
        report = audit(args.db, args.samples)
    except (sqlite3.Error, ValueError, OSError):
        parser.error("Cannot audit this local index or sample size")
    print(json.dumps(report, indent=2, sort_keys=True))
    raise SystemExit(int(not report["locators_valid"]))
