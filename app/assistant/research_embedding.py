"""Opt-in remote retrieval. The run owner must reserve every call before dispatch."""
from __future__ import annotations

from decimal import Decimal
import math
import os
import re

import httpx

from routers.deps.openai_client import get_openai_client
from src.utils.model_defaults import DEFAULT_EMBEDDING_MODEL
from .research_replay import _SCALE, _scaled

_BASE_URL = "https://api.openai.com/v1"
_ALLOWED_URLS = (_BASE_URL, _BASE_URL + "/")
_DISABLED = "외부 임베딩이 비활성 상태이거나 단가 설정이 올바르지 않습니다."
_CHANGED = "임베딩 모델 또는 단가가 변경되었습니다. 실행 조건을 다시 검토하세요."
_INVALID = "임베딩 입력 크기 또는 평가 대상을 확인하세요."
_ERROR = "외부 임베딩 결과나 사용량을 확인할 수 없습니다. 중복 청구를 피하기 위해 재시도하지 않습니다."


def settings() -> dict:
    """Only a server operator can enable the fixed provider and set its price."""
    price = os.getenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "").strip()
    enabled = (
        os.getenv("RESEARCH_EMBEDDING_ENABLED") == "1"
        and bool(os.getenv("OPENAI_API_KEY", "").strip())
        and os.getenv("OPENAI_BASE_URL", _BASE_URL) in _ALLOWED_URLS
        and bool(re.fullmatch(r"(?:[0-9]{1,8}(?:\.[0-9]{1,12})?|\.[0-9]{1,12})", price))
        and Decimal(price) > 0
    )
    # Keep all operator-specified digits even under a caller's reduced decimal precision.
    rate = format(Decimal(price), "f") if enabled else None
    if rate and "." in rate:
        rate = rate.rstrip("0").rstrip(".")
    return {"enabled": enabled, "model": DEFAULT_EMBEDDING_MODEL, "usd_per_million": rate}


def _rate(quote=None) -> dict:
    config = settings()
    if not config["enabled"]:
        raise ValueError(_DISABLED)
    if quote is not None and any(config[key] != quote.get(key) for key in ("model", "usd_per_million")):
        raise ValueError(_CHANGED)
    return config


def _cost(tokens: int, price: str) -> int:
    # A millionth of a dollar per token is one dollar per million tokens.
    # Round up once for each request, not once for the whole experiment.
    numerator, denominator = Decimal(price).as_integer_ratio()
    return (tokens * numerator + denominator - 1) // denominator


def _token_bound(text: str) -> int:
    # Byte-level BPE starts with one symbol per UTF-8 byte; merges only reduce the count.
    if not isinstance(text, str) or not text.strip():
        raise ValueError(_INVALID)
    try:
        size = len(text.encode("utf-8"))
    except UnicodeEncodeError:
        raise ValueError(_INVALID) from None
    if size > 8192:
        raise ValueError(_INVALID)
    return size


def _probability(raw: str) -> int:
    number = _scaled(raw, "분류 점수와 임계값")
    if number > _SCALE:
        raise ValueError("분류 점수와 임계값은 0~1이어야 합니다.")
    return number


def quote_embedding(docs: list[tuple[str, str]], queries: list[tuple[str, str, str, str]],
                    *, top_k: int, threshold: str) -> dict:
    config = _rate()
    if not 2 <= len(docs) <= 100 or not 1 <= len(queries) <= 100 or type(top_k) is not int or not 1 <= top_k <= 100:
        raise ValueError(_INVALID)
    limit = _probability(threshold)
    lengths = sorted((_token_bound(text) for _, text in docs), reverse=True)
    doc_tokens = sum(lengths[:top_k])
    bounds = [_token_bound(query) + doc_tokens for _, query, _, score in queries if _probability(score) >= limit]
    if not bounds:
        raise ValueError("후보 경로에 배정된 질문이 없습니다. 임계값을 확인하세요.")
    if max(bounds) > 300_000:
        raise ValueError(_INVALID)
    price = config["usd_per_million"]
    return {
        "model": config["model"], "usd_per_million": price, "max_calls": len(bounds),
        "max_tokens": sum(bounds), "max_cost_microusd": sum(_cost(n, price) for n in bounds),
    }


def request_budget(query: str, documents: list[str], quote: dict) -> tuple[int, int]:
    if not isinstance(quote, dict) or not isinstance(documents, list) or not 1 <= len(documents) <= 100:
        raise ValueError(_INVALID)
    config = _rate(quote)
    bound = _token_bound(query) + sum(_token_bound(text) for text in documents)
    cost = _cost(bound, config["usd_per_million"])
    if (any(type(quote.get(k)) is not int or quote[k] < 1 for k in ("max_calls", "max_tokens", "max_cost_microusd"))
            or bound > min(300_000, quote["max_tokens"]) or cost > quote["max_cost_microusd"]):
        raise ValueError("승인한 임베딩 예산을 초과합니다.")
    return bound, cost


def _unit_vector(values: list) -> list[float]:
    if not isinstance(values, list) or not 1 <= len(values) <= 3072:
        raise ValueError(_ERROR)
    if any(type(v) not in (int, float) or not math.isfinite(v) for v in values):
        raise ValueError(_ERROR)
    norm = math.hypot(*values)
    if not norm or not math.isfinite(norm):
        raise ValueError(_ERROR)
    return [v / norm for v in values]


def _embedding_http_client(*, transport: httpx.BaseTransport | None = None) -> httpx.Client:
    # An HTTP redirect can replay a private POST independently of the SDK retry budget.
    return httpx.Client(follow_redirects=False, trust_env=False, transport=transport)


def rerank_embedding(query: str, documents: list[str], *, timeout: float, quote: dict) -> tuple[int, int, int]:
    """One request only. Keep the reservation on every ambiguous failure."""
    bound, _ = request_budget(query, documents, quote)
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("임베딩 호출 시간이 만료되었습니다.")
    try:
        with _embedding_http_client() as network:
            client = get_openai_client().with_options(http_client=network, timeout=timeout, max_retries=0)
            if str(client.base_url) not in _ALLOWED_URLS:
                raise ValueError(_ERROR)
            response = client.embeddings.create(
                model=DEFAULT_EMBEDDING_MODEL, input=[query, *documents], encoding_format="float",
            )
        usage = response.usage
        tokens = usage.total_tokens
        if (response.model != DEFAULT_EMBEDDING_MODEL or response.object != "list"
                or type(tokens) is not int or type(usage.prompt_tokens) is not int
                or usage.prompt_tokens != tokens or not 0 < tokens <= bound
                or not isinstance(response.data, list) or len(response.data) != 1 + len(documents)):
            raise ValueError(_ERROR)
        vectors = []
        for i, item in enumerate(response.data):
            if type(item.index) is not int or item.index != i or item.object != "embedding":
                raise ValueError(_ERROR)
            vectors.append(_unit_vector(item.embedding))
        query_vector = vectors[0]
        scores = [math.fsum(a * b for a, b in zip(query_vector, v, strict=True)) for v in vectors[1:]]
        winner = max(range(len(scores)), key=scores.__getitem__)
        return winner, tokens, _cost(tokens, quote["usd_per_million"])
    except Exception:
        # Provider messages can contain user input or credentials. Never log or return them.
        raise ValueError(_ERROR) from None
