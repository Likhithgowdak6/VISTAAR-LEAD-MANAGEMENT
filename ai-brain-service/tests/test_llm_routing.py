"""
Per-request routing (Vistaar's key or the workspace's own) and the per-attempt usage report.

No provider is contacted: `_build_client` is replaced by fakes shaped like the SDK responses.
"""
from __future__ import annotations

import base64
import json
import logging
from types import SimpleNamespace
from typing import TypedDict

import pytest
from fastapi.testclient import TestClient

from app import llm
from app.config import settings
from app.main import app

CUSTOMER_KEY = "sk-test-SYNTHETIC-customer-key-9Xy"
HEADERS = {"X-Service-Key": "test-service-key"}
BYOK = {**HEADERS, "X-LLM-Mode": "byok", "X-LLM-Provider": "openai", "X-LLM-Model": "gpt-4.1-mini",
        "X-LLM-Api-Key": CUSTOMER_KEY, "X-LLM-Feature": "lead_screening"}


class AuthenticationError(Exception):
    status_code = 401


class InternalServerError(Exception):
    status_code = 500


def openai_response(content: str, *, prompt=50, completion=10, cached=None, reasoning=None, cost=None, tool_calls=None,
                    finish="stop"):
    usage = SimpleNamespace(
        prompt_tokens=prompt, completion_tokens=completion,
        prompt_tokens_details=SimpleNamespace(cached_tokens=cached) if cached is not None else None,
        completion_tokens_details=SimpleNamespace(reasoning_tokens=reasoning) if reasoning is not None else None,
        model_extra={"cost": cost} if cost is not None else {},
    )
    message = SimpleNamespace(content=content, tool_calls=tool_calls)
    return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason=finish)], usage=usage)


class FakeOpenAI:
    def __init__(self, script):
        self.script = list(script)
        self.calls: list[dict] = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs):
        self.calls.append(kwargs)
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step


@pytest.fixture
def clients(monkeypatch):
    built: list[dict] = []
    fakes: dict[str, FakeOpenAI] = {}

    def build(provider, api_key, base_url):
        built.append({"provider": provider, "key": api_key, "base_url": base_url})
        return fakes[provider if api_key == CUSTOMER_KEY else "managed"]

    monkeypatch.setattr(llm, "_build_client", build)
    monkeypatch.setattr(llm, "_client", None)
    llm._byok_clients.clear()
    monkeypatch.setattr(settings, "llm_provider", "openai")
    monkeypatch.setattr(settings, "llm_model", "managed-model")
    monkeypatch.setattr(settings, "llm_api_key", "vistaar-managed-key-SYNTHETIC")
    monkeypatch.setattr(settings, "llm_max_retries", 1)
    monkeypatch.setattr(llm.time, "sleep", lambda _seconds: None)
    yield SimpleNamespace(built=built, fakes=fakes)
    llm._byok_clients.clear()


def usage_of(response) -> list[dict]:
    return json.loads(base64.b64decode(response.headers["X-LLM-Usage"]))


VERDICT = '{"intent": "sales_lead", "confidence": 0.9, "reason": "asked a price"}'


def post_intent(headers):
    return TestClient(app).post("/v1/intent", json={"message": "Wedding price?", "transcript": [],
                                                    "conversation_id": "c1"}, headers=headers)


def test_health_advertises_customer_key_routing():
    assert set(TestClient(app).get("/health").json()["capabilities"]) >= {"byok", "usage"}


def test_managed_request_uses_vistaar_settings_and_reports_usage(clients):
    clients.fakes["managed"] = FakeOpenAI([openai_response(VERDICT, prompt=80, completion=12, cached=30)])
    response = post_intent(HEADERS)
    assert response.status_code == 200
    assert clients.built == [{"provider": "openai", "key": "vistaar-managed-key-SYNTHETIC", "base_url": None}]
    [attempt] = usage_of(response)
    assert attempt["status"] == "ok" and attempt["model"] == "managed-model"
    assert attempt["inputTokens"] == 80 and attempt["cachedInputTokens"] == 30 and attempt["totalTokens"] == 92


def test_customer_key_reaches_the_threadpool_and_is_used_instead_of_vistaar(clients):
    clients.fakes["openai"] = FakeOpenAI([openai_response(VERDICT)])
    response = post_intent(BYOK)
    assert response.status_code == 200
    assert [entry["key"] for entry in clients.built] == [CUSTOMER_KEY]
    call = clients.fakes["openai"].calls[0]
    assert call["model"] == "gpt-4.1-mini" and "max_completion_tokens" in call and "max_tokens" not in call
    [attempt] = usage_of(response)
    assert attempt["provider"] == "openai" and attempt["status"] == "ok"


def test_failed_customer_key_never_falls_back_and_is_reported(clients, caplog):
    clients.fakes["openai"] = FakeOpenAI([AuthenticationError("401 from provider")])
    clients.fakes["managed"] = FakeOpenAI([openai_response(VERDICT)])
    with caplog.at_level(logging.DEBUG):
        response = post_intent(BYOK)
    assert response.status_code == 502 and response.json()["code"] == "PROVIDER_AUTH_FAILED"
    assert all(entry["key"] == CUSTOMER_KEY for entry in clients.built)  # Vistaar's client never built
    assert clients.fakes["managed"].calls == []
    assert [entry["errorCode"] for entry in usage_of(response)] == ["PROVIDER_AUTH_FAILED"]  # not retried
    assert CUSTOMER_KEY not in caplog.text and CUSTOMER_KEY not in response.text


def test_provider_retries_are_each_reported(clients):
    clients.fakes["managed"] = FakeOpenAI([InternalServerError("busy"), openai_response(VERDICT)])
    response = post_intent(HEADERS)
    assert response.status_code == 200
    assert [(entry["status"], entry["errorCode"]) for entry in usage_of(response)] == [
        ("error", "PROVIDER_UNAVAILABLE"), ("ok", None)]


def test_incomplete_customer_route_is_refused_before_any_call(clients):
    headers = {**BYOK}
    del headers["X-LLM-Api-Key"]
    response = post_intent(headers)
    assert response.status_code == 400 and clients.built == []


def test_route_reaches_parallel_langgraph_nodes():
    from langgraph.graph import END, START, StateGraph

    class State(TypedDict):
        a: str
        b: str

    graph = StateGraph(State)
    graph.add_node("node_a", lambda _state: {"a": llm.current_route().mode})
    graph.add_node("node_b", lambda _state: {"b": llm.current_route().provider})
    graph.add_edge(START, "node_a")
    graph.add_edge(START, "node_b")
    graph.add_edge("node_a", END)
    graph.add_edge("node_b", END)
    route = llm.Route(mode="byok", provider="openrouter", model="m", api_key=CUSTOMER_KEY)
    with llm.request_route(route, []):
        assert graph.compile().invoke({"a": "", "b": ""}) == {"a": "byok", "b": "openrouter"}
    assert llm.current_route().mode == "managed"
    assert CUSTOMER_KEY not in repr(route)


def test_openai_tool_format_round_trip(clients):
    call = SimpleNamespace(id="call_1", function=SimpleNamespace(name="count_leads", arguments='{"stage": "new"}'))
    clients.fakes["openai"] = FakeOpenAI([openai_response("", tool_calls=[call], finish="tool_calls")])
    route = llm.Route(mode="byok", provider="openai", model="gpt-4.1-mini", api_key=CUSTOMER_KEY)
    history = [
        {"role": "user", "content": "How many new leads?"},
        {"role": "assistant", "content": [{"type": "tool_use", "id": "call_0", "name": "count_leads", "input": {}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "call_0", "content": "4"}]},
    ]
    tools = [{"name": "count_leads", "description": "Count leads", "input_schema": {"type": "object"}}]
    with llm.request_route(route, []):
        result = llm.complete_with_tools(system="You help.", messages=history, tools=tools)
    assert result["stop_reason"] == "tool_use"
    assert result["tool_calls"] == [{"id": "call_1", "name": "count_leads", "input": {"stage": "new"}}]
    assert result["assistant_content"] == [{"type": "tool_use", "id": "call_1", "name": "count_leads",
                                            "input": {"stage": "new"}}]
    sent = clients.fakes["openai"].calls[0]
    assert sent["tools"][0]["function"]["name"] == "count_leads"
    assert [m["role"] for m in sent["messages"]] == ["system", "user", "assistant", "tool"]
    assert sent["messages"][2]["tool_calls"][0]["id"] == "call_0" and sent["messages"][3]["tool_call_id"] == "call_0"


def test_managed_non_anthropic_tool_use_is_still_refused(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "groq")
    with pytest.raises(RuntimeError, match="anthropic"):
        llm.complete_with_tools(system="s", messages=[{"role": "user", "content": "hi"}], tools=[])


def test_normalization_counts_nothing_twice():
    anthropic = SimpleNamespace(usage=SimpleNamespace(input_tokens=100, output_tokens=40, cache_read_input_tokens=300,
                                                      cache_creation_input_tokens=50))
    usage = llm.usage_of("anthropic", anthropic)
    assert (usage["inputTokens"], usage["cachedInputTokens"], usage["cacheWriteTokens"], usage["totalTokens"]) == (450, 300, 50, 490)
    openai = openai_response("x", prompt=1000, completion=300, cached=600, reasoning=200)
    usage = llm.usage_of("openai", openai)
    assert (usage["inputTokens"], usage["outputTokens"], usage["reasoningTokens"], usage["totalTokens"]) == (1000, 300, 200, 1300)
    routed = llm.usage_of("openrouter", openai_response("x", cost=0.0012))
    assert routed["providerCost"] == {"amount": 0.0012, "currency": "USD"}
    assert llm.usage_of("openai", SimpleNamespace(usage=None))["usageReported"] is False
