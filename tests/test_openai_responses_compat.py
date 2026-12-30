"""Compatibility tests for supported-model Responses routing."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

from src.utils.openai_responses_compat import (
    async_create_chat_completion,
    create_chat_completion,
)


def test_gpt5_family_routes_real_like_client_to_responses_api():
    class _Responses:
        def __init__(self):
            self.kwargs = None

        def create(self, **kwargs):
            self.kwargs = kwargs
            return SimpleNamespace(output_text='{"ok": true}', usage={"total_tokens": 3})

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())

    response = create_chat_completion(
        client,
        model="gpt-5.5",
        messages=[{"role": "user", "content": "Return JSON"}],
        response_format={"type": "json_object"},
        max_tokens=20,
        temperature=0.2,
    )

    assert client.responses.kwargs["model"] == "gpt-5.5"
    assert client.responses.kwargs["input"] == [{"role": "user", "content": "Return JSON"}]
    assert client.responses.kwargs["text"] == {"format": {"type": "json_object"}}
    assert client.responses.kwargs["max_output_tokens"] == 20
    assert "temperature" not in client.responses.kwargs
    assert client.responses.kwargs["reasoning"] == {"effort": "low"}
    assert response.choices[0].message.content == '{"ok": true}'
    assert not client.chat.completions.create.called


def test_gpt6_luna_routes_to_responses_and_adapts_json_usage():
    class _Responses:
        def __init__(self):
            self.kwargs = None

        def create(self, **kwargs):
            self.kwargs = kwargs
            return SimpleNamespace(
                output_text='{"ok": true}',
                usage=SimpleNamespace(input_tokens=7, output_tokens=5, total_tokens=12),
            )

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())

    response = create_chat_completion(
        client,
        model="gpt-6-luna",
        messages=[{"role": "user", "content": "Return JSON"}],
        response_format={"type": "json_object"},
        max_tokens=20,
        temperature=0.2,
        top_p=0.8,
    )

    assert client.responses.kwargs["model"] == "gpt-6-luna"
    assert client.responses.kwargs["input"] == [
        {"role": "user", "content": "Return JSON"}
    ]
    assert client.responses.kwargs["text"] == {"format": {"type": "json_object"}}
    assert client.responses.kwargs["max_output_tokens"] == 20
    assert client.responses.kwargs["reasoning"] == {"effort": "none"}
    assert "temperature" not in client.responses.kwargs
    assert "top_p" not in client.responses.kwargs
    assert response.choices[0].message.content == '{"ok": true}'
    assert response.usage.prompt_tokens == 7
    assert response.usage.completion_tokens == 5
    assert response.usage.total_tokens == 12
    assert not client.chat.completions.create.called


def test_gpt6_luna_async_routes_to_responses_and_adapts_result():
    class _Responses:
        def __init__(self):
            self.kwargs = None

        async def create(self, **kwargs):
            self.kwargs = kwargs
            return SimpleNamespace(
                output_text="async result",
                usage=SimpleNamespace(input_tokens=3, output_tokens=2, total_tokens=5),
            )

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())

    response = asyncio.run(
        async_create_chat_completion(
            client,
            model="gpt-6-luna",
            messages=[{"role": "user", "content": "Answer"}],
            response_format={
                "type": "json_schema",
                "json_schema": {"name": "answer", "schema": {"type": "object"}},
            },
            max_completion_tokens=32,
            temperature=0.3,
            top_p=0.9,
        )
    )

    assert client.responses.kwargs["model"] == "gpt-6-luna"
    assert client.responses.kwargs["input"] == [
        {"role": "user", "content": "Answer"}
    ]
    assert client.responses.kwargs["text"] == {
        "format": {
            "name": "answer",
            "schema": {"type": "object"},
            "type": "json_schema",
        }
    }
    assert client.responses.kwargs["max_output_tokens"] == 32
    assert client.responses.kwargs["reasoning"] == {"effort": "none"}
    assert "temperature" not in client.responses.kwargs
    assert "top_p" not in client.responses.kwargs
    assert response.choices[0].message.content == "async result"
    assert response.usage.total_tokens == 5
    assert not client.chat.completions.create.called


def test_gpt5_mini_uses_minimal_reasoning_for_speed():
    class _Responses:
        def __init__(self):
            self.kwargs = None

        def create(self, **kwargs):
            self.kwargs = kwargs
            return SimpleNamespace(output_text="{}")

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())

    create_chat_completion(
        client,
        model="gpt-5.4-mini",
        messages=[{"role": "user", "content": "Classify"}],
    )

    assert client.responses.kwargs["reasoning"] == {"effort": "none"}


def test_mock_clients_stay_on_chat_completions():
    client = MagicMock()
    client.chat.completions.create.return_value = "chat-response"

    assert create_chat_completion(client, model="gpt-5.5", messages=[]) == "chat-response"
    client.chat.completions.create.assert_called_once_with(model="gpt-5.5", messages=[])


def test_unsupported_gpt6_model_stays_on_chat_completions():
    class _Responses:
        def create(self, **_kwargs):
            raise AssertionError("unsupported model must not use Responses")

    chat = MagicMock()
    chat.completions.create.return_value = "chat-response"
    client = SimpleNamespace(responses=_Responses(), chat=chat)

    assert create_chat_completion(
        client,
        model="gpt-6-preview",
        messages=[],
        temperature=0.2,
        top_p=0.8,
    ) == "chat-response"
    client.chat.completions.create.assert_called_once_with(
        model="gpt-6-preview", messages=[], temperature=0.2, top_p=0.8
    )


def test_responses_adapter_maps_max_completion_tokens():
    class _Responses:
        def __init__(self):
            self.kwargs = None

        def create(self, **kwargs):
            self.kwargs = kwargs
            return SimpleNamespace(output_text="{}")

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())

    create_chat_completion(
        client,
        model="gpt-5.4",
        messages=[{"role": "user", "content": "Build curriculum"}],
        max_completion_tokens=4096,
    )

    assert client.responses.kwargs["max_output_tokens"] == 4096


def test_streaming_adapter_skips_terminal_full_text_events():
    class _Responses:
        def create(self, **_kwargs):
            return iter([
                SimpleNamespace(type="response.output_text.delta", delta="Hel"),
                SimpleNamespace(type="response.output_text.delta", delta="lo"),
                SimpleNamespace(type="response.output_text.done", text="Hello"),
                SimpleNamespace(type="response.completed"),
            ])

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())

    chunks = list(
        create_chat_completion(
            client,
            model="gpt-5.5",
            messages=[{"role": "user", "content": "hi"}],
            stream=True,
        )
    )

    assert [chunk.choices[0].delta.content for chunk in chunks if chunk.choices] == ["Hel", "lo"]


def test_chat_like_stream_yields_usage_on_completed():
    usage = SimpleNamespace(input_tokens=11, output_tokens=4, total_tokens=15)

    class _Responses:
        def create(self, **_kwargs):
            return iter([
                SimpleNamespace(type="response.output_text.delta", delta="Hi"),
                SimpleNamespace(type="response.output_text.done", text="Hi"),
                SimpleNamespace(type="response.completed", response=SimpleNamespace(usage=usage, output_text="Hi")),
            ])

    client = SimpleNamespace(responses=_Responses(), chat=MagicMock())
    chunks = list(create_chat_completion(client, model="gpt-5.5", messages=[], stream=True))

    assert [c.choices[0].delta.content for c in chunks if c.choices] == ["Hi"]  # no duplicated full text
    final = chunks[-1]
    assert final.choices == []
    assert (final.usage.prompt_tokens, final.usage.completion_tokens, final.usage.total_tokens) == (11, 4, 15)


def test_sol_routes_both_decisions_and_streaming_through_responses():
    class Responses:
        def create(self, **kwargs):
            assert kwargs["model"] == "gpt-6.1-sol"
            assert kwargs["reasoning"] == {"effort": "low"}
            assert "temperature" not in kwargs and "stream_options" not in kwargs
            if kwargs.get("stream"):
                return iter([SimpleNamespace(type="response.output_text.delta", delta="선택 근거")])
            return SimpleNamespace(output_text='{"scope":"comparison"}')

    client = SimpleNamespace(responses=Responses(), chat=MagicMock())
    params = dict(model="gpt-6.1-sol", messages=[], temperature=0.3)
    result = create_chat_completion(client, **params)
    assert result.choices[0].message.content == '{"scope":"comparison"}'
    chunks = list(create_chat_completion(client, **params, stream=True, stream_options={"include_usage": True}))
    assert chunks[0].choices[0].delta.content == "선택 근거"
    assert not client.chat.completions.create.called


def test_marked_text_reaches_other_models_as_a_plain_string():
    """Only gpt-6 on the Responses API takes the cache mark; elsewhere it could fail the request."""
    marked = [{"role": "user", "content": [
        {"type": "input_text", "text": "본문", "prompt_cache_breakpoint": {"mode": "explicit"}}]}]
    for model, expected in (("gpt-6.1-sol", marked), ("gpt-5.5", [{"role": "user", "content": "본문"}])):
        client = SimpleNamespace(responses=SimpleNamespace(create=MagicMock()), chat=MagicMock())
        create_chat_completion(client, model=model, messages=marked)
        assert client.responses.create.call_args.kwargs["input"] == expected
    for model in ("gpt-4.1", "gpt-6-unknown"):
        client = SimpleNamespace(responses=SimpleNamespace(create=MagicMock()), chat=MagicMock())
        create_chat_completion(client, model=model, messages=marked)
        assert client.chat.completions.create.call_args.kwargs["messages"] == [{"role": "user", "content": "본문"}]
