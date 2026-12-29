"""Read what a paper-search query expects to find: papers, an author, the subject.

A topic search retrieves by the words typed, so "ResNet paper" never fetches
"Deep Residual Learning for Image Recognition". The model knows that title; the
caller looks it up and only keeps a paper that really carries it.

This is a separate call, in a separate module, on purpose: the analyzer's own
reply is bound by the strict SkillOpt contract, where one unknown field fails
the whole analysis, and ``query_analyzer.py`` is pinned by hash to that contract.
"""
import json
import re
from typing import Any, Dict, List

from app.QueryAgent.query_analyzer import (
    QueryAnalyzer,
    _cache_key,
    _get_from_cache,
    _set_in_cache,
)
from src.utils.llm_usage import record_llm_usage
from src.utils.openai_responses_compat import create_chat_completion

_TIMEOUT = 5.0  # seconds; the search waits for this call beside its analysis
_PROMPT = """You read a paper-search query and say what the searcher expects to find.

Return JSON: {"papers": [], "author": null, "topic": "..."}

- papers: at most 2 papers this searcher most expects to see, each as {"title": its exact published title, "arxiv": its arXiv identifier such as "1706.03762", or null}. When the query names, abbreviates or describes a paper, that paper. When it is about a method or model, the paper that introduced it. List a paper only when you are certain one with exactly that title exists. Leave it empty when the query is about a field or an application with no founding paper.
- author: the name of the person whose papers are wanted, exactly as written in the query; null otherwise. A method named after a person (Kalman filter, Adam optimizer) has no author.
- topic: the subject in 2 to 6 English keywords, without author names and without words such as "paper", "research" or "latest"."""


def expected_papers(analyzer: QueryAnalyzer, query: str) -> Dict[str, Any]:
    """Return ``{"titles", "arxiv", "author", "topic"}`` for ``query``.

    ``{}`` when the analyzer has no model. A failed call or an unusable reply
    raises, so the caller can tell a query that names nothing from one never read.
    """
    if not analyzer.client or not query or not query.strip():
        return {}
    key = _cache_key("expected_papers", query)
    cached = _get_from_cache(key)
    if cached is not None:
        return cached
    response = create_chat_completion(
        analyzer.client,
        model=analyzer.model,
        messages=[
            {"role": "system", "content": _PROMPT},
            {"role": "user", "content": f"Query: {json.dumps(query, ensure_ascii=False)}"},
        ],
        temperature=0,
        response_format={"type": "json_object"},
        max_tokens=300,
        timeout=_TIMEOUT,
    )
    record_llm_usage("search_expected", analyzer.model, getattr(response, "usage", None))
    raw = json.loads(response.choices[0].message.content or "")
    if not isinstance(raw, dict) or not raw:
        raise ValueError("expected_papers reply is not a filled object")

    titles: List[str] = []
    arxiv: Dict[str, str] = {}
    papers = raw.get("papers")
    for paper in papers if isinstance(papers, list) else []:
        title = paper.get("title") if isinstance(paper, dict) else None
        title = " ".join(title.split()) if isinstance(title, str) else ""
        if not 5 <= len(title) <= 300 or title in titles or len(titles) == 2:
            continue
        titles.append(title)
        identifier = paper.get("arxiv")
        if isinstance(identifier, str) and re.fullmatch(r"\d{4}\.\d{4,5}", identifier.strip()):
            arxiv[title] = identifier.strip()

    author, topic = raw.get("author"), raw.get("topic")
    author = " ".join(author.split()) if isinstance(author, str) else ""
    spelled = r"\s+".join(map(re.escape, author.split()))
    result = {
        "titles": titles,
        "arxiv": arxiv,  # title -> arXiv identifier, where the model gave a well-formed one
        # A name the query does not spell out was inferred, not asked for.
        "author": author
        if author and re.search(rf"(?<!\w){spelled}(?!\w)", query, re.IGNORECASE)
        else None,
        "topic": " ".join(topic.split())
        if isinstance(topic, str) and topic.strip() and topic.isascii() and len(topic) <= 120
        else None,
    }
    _set_in_cache(key, result)
    return result
