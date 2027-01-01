"""Label-side retrieval diagnostics. Never pass target sets to the search model."""
from __future__ import annotations

import json

from .research_inference import _inference
from .research_replay import MAX_FILE_BYTES, _records, normalize_query_id
from .research_retrieval import prepare_inputs

_PATHS = ("lexical", "incumbent5", "incumbent", "hybrid")


def prepare_discovery(corpus: str, queries: str):
    """Accept optional additional judgments; keep the single preassigned target untouched."""
    try:
        size = len(queries.encode("utf-8"))
    except (AttributeError, UnicodeEncodeError):
        raise ValueError("파일은 UTF-8 형식이어야 합니다.") from None
    if size > MAX_FILE_BYTES:
        raise ValueError("질문 파일은 1 MiB 이내여야 합니다.")
    rows, alternatives = [], []
    columns = None
    for row in _records(queries):
        if len(rows) >= 100:
            raise ValueError("문항은 최대 100개까지 평가할 수 있습니다.")
        if columns is None:
            columns = set(row)
        if set(row) != columns:
            raise ValueError("모든 질문의 열을 동일하게 맞추세요.")
        extra = row.pop("relevant_ids", "")
        if type(extra) is str:
            if not extra.isprintable():
                raise ValueError("추가 문서 ID에 제어 문자를 사용할 수 없습니다.")
            extra = extra.split("|") if extra.strip() else []
        if (not isinstance(extra, list) or len(extra) > 9
                or any(type(v) is not str or not v.strip() or not v.isprintable() or len(v) > 128 for v in extra)):
            raise ValueError("추가 관련 문서는 ID를 9개까지 지정하세요.")
        relevant = {normalize_query_id(s) for s in extra}
        if len(relevant) != len(extra):
            raise ValueError("중복된 관련 문서 ID가 있습니다.")
        # _records preserves JSON number tokens as a special str subclass. Do not
        # accidentally turn numeric identifiers into valid strings during re-encoding.
        if any(type(value) is not str for key, value in row.items() if key != "route_score"):
            raise ValueError("질문과 문서 식별자는 문자열로 지정하세요.")
        rows.append(row)
        alternatives.append(relevant)
    # The existing loader enforces the same field, identity and score checks as a v2 run.
    docs, questions = prepare_inputs(corpus, json.dumps(rows, ensure_ascii=False, separators=(",", ":")))
    ids = {key for key, _ in docs}
    for (_, _, target, _), others in zip(questions, alternatives, strict=True):
        if target in others or not others.issubset(ids):
            raise ValueError("추가 관련 문서는 지정 정답을 제외하고 문서 파일에 있는 ID만 사용하세요.")
        if len(others) + 1 >= len(ids) and others:
            raise ValueError("모든 문서를 정답 처리한 질문은 관련성 비교에 사용할 수 없습니다.")
    return docs, questions, alternatives


def ranks(engine, expected, others, top_k):
    """One-based positions in four policies; no document identifiers in this receipt."""
    result = {}
    for name, ranking in zip(_PATHS, (engine.lexical_ids, engine.rerank_only_top5_ids,
                                     engine.rerank_only_ranking_ids, engine.candidate_ranking_ids), strict=True):
        if len(ranking) > (5 if name == "incumbent5" else top_k) or len(set(ranking)) != len(ranking):
            raise ValueError("invalid ranking")
        result[name] = {
            "rank": ranking.index(expected) + 1 if expected in ranking else None,
            "relevant_rank": next((i for i, key in enumerate(ranking, 1) if key == expected or key in others), None),
        }
    return result


def discovery_summary(cases, top_k, multiple):
    """All comparisons use the same questions, cutoff, vectors and archived judgments."""
    count = len(cases)
    paths = {}
    for name in _PATHS:
        targets = [c["ranking"][name]["rank"] for c in cases]
        relevant = [c["ranking"][name]["relevant_rank"] for c in cases]
        paths[name] = {
            "depth": 5 if name == "incumbent5" else top_k,
            "top1": targets.count(1), "top5": sum(0 < (v or 0) <= 5 for v in targets),
            "topk": sum(v is not None for v in targets),
            "any1": relevant.count(1), "any5": sum(0 < (v or 0) <= 5 for v in relevant),
            "anyk": sum(v is not None for v in relevant),
            "mrr": sum(1 / v for v in targets if v is not None) / count,
        }
    wins = losses = 0
    for row in cases:
        earlier = row["ranking"]["incumbent5"]["rank"] == 1
        new = row["ranking"]["hybrid"]["rank"] == 1
        wins += new and not earlier
        losses += earlier and not new
    swapped = [row["ranking"]["hybrid"]["rank"] for row in cases if row["near_tie_swap"]]
    gained, lost = swapped.count(2), swapped.count(1)
    low, high, p = _inference(wins, losses, count)
    return {
        "k": top_k, "judged_multiple": multiple, "paths": paths,
        "near_ties": {"version": "ko-bigram-v1", "swaps": len(swapped), "wins": gained, "losses": lost,
                      "top1": paths["hybrid"]["top1"] + gained - lost},
        "paired": {"wins": wins, "losses": losses, "delta_pp": (wins - losses) * 100 / count,
                   "ci_low_pp": low, "ci_high_pp": high, "p_value": p},
    }
