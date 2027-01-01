"""Mock the complete embedding client. No credentials, model downloads or paid requests."""
from decimal import localcontext
import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.assistant import research_embedding as adapter

DOCS = [("secret-A", "서울"), ("secret-B", "abcdefghi"), ("secret-C", "B")]
QUERIES = [
    ("private-1", "abc", "secret-A", "0.69"),
    ("private-2", "질문", "secret-B", "0.70"),
    ("private-3", "first", "secret-A", "1"),
]


@pytest.fixture(autouse=True)
def client(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "dummy-private-key")
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.0200")
    monkeypatch.setenv("RESEARCH_EMBEDDING_ENABLED", "1")
    monkeypatch.delenv("OPENAI_BASE_URL", raising=False)
    model = Mock()
    model.base_url = "https://api.openai.com/v1/"
    base = Mock()
    base.with_options.return_value = model
    monkeypatch.setattr(adapter, "get_openai_client", Mock(return_value=base))
    return model


def _quote():
    return adapter.quote_embedding(DOCS, QUERIES, top_k=2, threshold="0.70")


def _response():
    return SimpleNamespace(
        object="list", model=adapter.DEFAULT_EMBEDDING_MODEL,
        usage=SimpleNamespace(total_tokens=10, prompt_tokens=10),
        data=[
            SimpleNamespace(index=i, object="embedding", embedding=v)
            for i, v in enumerate([[1.0, 0], [500, 500], [0.01, 0]])
        ],
    )


def _call(quote=None, timeout=4.25):
    return adapter.rerank_embedding("질문", ["서울", "B"], quote=quote or _quote(), timeout=timeout)


@pytest.mark.parametrize(("key", "bad"), [
    ("OPENAI_API_KEY", None), ("OPENAI_API_KEY", " "),
    ("RESEARCH_EMBEDDING_ENABLED", None), ("RESEARCH_EMBEDDING_ENABLED", "true"),
    ("OPENAI_BASE_URL", "https://api.openai.com/v1//"),
    ("OPENAI_BASE_URL", "https://other.example/v1"), ("OPENAI_BASE_URL", "http://api.openai.com/v1"),
    *(("RESEARCH_EMBEDDING_USD_PER_MILLION", v) for v in [
        None, "", "0", "-0.01", "1e-2", "inf", "NaN", "1,000", "∞", "0.0000000000001"
    ]),
])
def test_opt_in_and_configuration_are_all_required(monkeypatch, key, bad):
    if bad is None:
        monkeypatch.delenv(key, raising=False)
    else:
        monkeypatch.setenv(key, bad)
    assert adapter.settings() == {
        "enabled": False, "model": adapter.DEFAULT_EMBEDDING_MODEL, "usd_per_million": None,
    }
    with pytest.raises(ValueError):
        _quote()
    adapter.get_openai_client.assert_not_called()


def test_quote_counts_only_routed_queries_and_rounds_up_per_request():
    assert _quote() == {
        "model": adapter.DEFAULT_EMBEDDING_MODEL, "usd_per_million": "0.02",
        "max_calls": 2, "max_tokens": (9 + 6 + 6) + (9 + 6 + 5), "max_cost_microusd": 2,
    }
    assert adapter.request_budget("질문", ["서울", "B"], _quote()) == (13, 1)
    for text in ["private", "secret", "dummy", "질문", "서울", "abcdefghi"]:
        assert text not in str(_quote())
        assert text not in str(adapter.settings())
    adapter.get_openai_client.assert_not_called()


def test_cost_boundary_is_integer_exact(monkeypatch):
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.1")
    assert adapter.request_budget("a", ["123456789"], _quote()) == (10, 1)
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.100000000001")
    assert adapter.request_budget("a", ["123456789"], _quote()) == (10, 2)
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.000000000001")
    assert adapter.request_budget("a", ["b"], _quote()) == (2, 1)


@pytest.mark.parametrize(("docs", "queries", "top_k", "threshold"), [
    (DOCS, QUERIES[:1], 2, "0.7"), (DOCS, [], 2, "0.7"), (DOCS, QUERIES, True, "0.7"),
    (DOCS, QUERIES, 101, "0.7"), (DOCS, QUERIES, 0, "0.7"), (DOCS, QUERIES, 2, "1.01"),
    (DOCS, QUERIES, 2, "-1"), (DOCS, QUERIES, 2, "NaN"),
    (DOCS, [("q", "x", "y", "2")], 2, "0.5"),
    (DOCS, [("q", "x" * 8193, "y", "1")], 2, "1"),
    (DOCS + [("d", " ")], QUERIES, 2, "0.7"),
    (DOCS + [("d", "\udfff")], QUERIES, 2, "0.7"),
    ([(str(i), "a" * 8000) for i in range(40)], QUERIES, 40, "0.7"),
])
def test_invalid_or_oversized_scope_does_not_start_client(docs, queries, top_k, threshold):
    with pytest.raises(ValueError):
        adapter.quote_embedding(docs, queries, top_k=top_k, threshold=threshold)
    adapter.get_openai_client.assert_not_called()


def test_one_sdk_call_fixed_model_cosine_actual_usage_and_stable_ties(client):
    client.embeddings.create.return_value = _response()
    assert _call() == (1, 10, 1)
    options = adapter.get_openai_client.return_value.with_options
    network = options.call_args.kwargs["http_client"]
    options.assert_called_once_with(http_client=network, timeout=4.25, max_retries=0)
    assert network.is_closed and not network.follow_redirects and not network.trust_env
    client.embeddings.create.assert_called_once_with(
        model=adapter.DEFAULT_EMBEDDING_MODEL, input=["질문", "서울", "B"], encoding_format="float"
    )
    # Raw dot product picks the first, whereas cosine picks the second. Exact ties preserve input order.
    client.embeddings.create.return_value.data[1].embedding = [500, 0]
    assert _call() == (0, 10, 1)


@pytest.mark.parametrize("change", [
    {"model": "other"}, {"max_tokens": 12}, {"usd_per_million": "0.01"},
    {"max_cost_microusd": 0}, {"max_calls": 0}, {"max_tokens": True},
])
def test_approval_bound_or_model_mismatch_is_refused_before_request(change):
    with pytest.raises(ValueError):
        _call({**_quote(), **change})
    adapter.get_openai_client.assert_not_called()


def test_rate_rotation_and_client_origin_change_block_requests(client, monkeypatch):
    approved = _quote()
    monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.03")
    with pytest.raises(ValueError):
        _call(approved)
    adapter.get_openai_client.assert_not_called()
    client.base_url = "https://other.example/v1"
    with pytest.raises(ValueError):
        _call()
    client.embeddings.create.assert_not_called()


@pytest.mark.parametrize("timeout", [0, -1, float("inf"), float("nan"), True, "2"])
def test_refuse_bad_deadline(timeout):
    with pytest.raises(ValueError):
        _call(timeout=timeout)
    adapter.get_openai_client.assert_not_called()


@pytest.mark.parametrize("mutation", [
    lambda r: setattr(r, "model", "another"),
    lambda r: setattr(r, "object", "unknown"),
    lambda r: setattr(r, "usage", None),
    lambda r: setattr(r.usage, "total_tokens", True),
    lambda r: setattr(r.usage, "prompt_tokens", 9),
    lambda r: setattr(r, "usage", SimpleNamespace(prompt_tokens=14, total_tokens=14)),
    lambda r: setattr(r, "usage", SimpleNamespace(prompt_tokens=0, total_tokens=0)),
    lambda r: r.data.pop(),
    lambda r: r.data.reverse(),
    lambda r: setattr(r.data[1], "index", True),
    lambda r: setattr(r.data[2], "index", 1),
    lambda r: setattr(r.data[0], "object", "unknown"),
    lambda r: setattr(r.data[1], "embedding", [1.0]),
    lambda r: setattr(r.data[1], "embedding", []),
    lambda r: setattr(r.data[1], "embedding", [0, 0]),
    lambda r: setattr(r.data[1], "embedding", [1, float("nan")]),
    lambda r: setattr(r.data[1], "embedding", [1, float("inf")]),
    lambda r: setattr(r.data[1], "embedding", [1, "private-text"]),
    lambda r: setattr(r.data[1], "embedding", [False, 1]),
])
def test_invalid_provider_outputs_fail_closed(client, mutation):
    result = _response()
    mutation(result)
    client.embeddings.create.return_value = result
    with pytest.raises(ValueError) as exc:
        _call()
    assert "private" not in str(exc.value)
    assert client.embeddings.create.call_count == 1


def test_provider_exception_does_not_retry_or_echo_data(client):
    client.embeddings.create.side_effect = TimeoutError("private-question dummy-private-key")
    with pytest.raises(ValueError) as exc:
        _call()
    assert "private" not in str(exc.value)
    assert "dummy" not in str(exc.value)
    assert client.embeddings.create.call_count == 1


def test_small_index_uses_available_documents_and_rate_ignores_decimal_context(monkeypatch):
    with localcontext() as ctx:
        ctx.prec = 2
        monkeypatch.setenv("RESEARCH_EMBEDDING_USD_PER_MILLION", "0.100000000001")
        data = adapter.quote_embedding(DOCS, QUERIES, top_k=100, threshold="1")
        assert data["usd_per_million"] == "0.100000000001"
        assert data["max_calls"] == 1 and data["max_tokens"] == 5 + 6 + 9 + 1
        assert data["max_cost_microusd"] == 3


@pytest.mark.parametrize("status", [200, 307, 308, 429, 500])
def test_real_sdk_on_mock_transport_has_no_hidden_retry_or_private_metadata(monkeypatch, status):
    import httpx
    import openai

    requests = []

    def handle(request):
        requests.append(request)
        if status in (307, 308):
            return httpx.Response(status, headers={"location": "https://other.invalid/another-endpoint"})
        if status != 200:
            return httpx.Response(status, json={"error": {"message": "private-provider-data"}})
        data = _response()
        return httpx.Response(200, json=json.loads(json.dumps(data, default=vars)))

    scoped = adapter._embedding_http_client(transport=httpx.MockTransport(handle))
    monkeypatch.setattr(adapter, "_embedding_http_client", lambda: scoped)
    inherited = Mock(side_effect=AssertionError("must not use the singleton transport"))
    with httpx.Client(transport=httpx.MockTransport(inherited), follow_redirects=True) as network:
        sdk = openai.OpenAI(api_key="dummy-key", http_client=network, base_url="https://api.openai.com/v1")
        monkeypatch.setattr(adapter, "get_openai_client", lambda: sdk)
        if status == 200:
            assert _call() == (1, 10, 1)
        else:
            with pytest.raises(ValueError) as exc:
                _call()
            assert "private-provider-data" not in str(exc.value)
        assert not network.is_closed and network.follow_redirects
        assert scoped.is_closed and not scoped.follow_redirects and not scoped.trust_env
        inherited.assert_not_called()

    assert len(requests) == 1
    assert str(requests[0].url) == "https://api.openai.com/v1/embeddings"
    assert json.loads(requests[0].content) == {
        "model": adapter.DEFAULT_EMBEDDING_MODEL, "input": ["질문", "서울", "B"], "encoding_format": "float"
    }
