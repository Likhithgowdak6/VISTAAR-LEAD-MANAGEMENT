"""
Single place where we call the model.

Ported from vistaar-agent's app/agent/llm.py. Unchanged: the provider handling (Groq/OpenAI-
compatible vs Anthropic), the reasoning-model empty-content retry, the JSON-mode helper.

WHOSE KEY (added with AI credits). Every request runs on a ROUTE, set per HTTP request by the
middleware in main.py from crm-api's X-LLM-* headers:
  - managed: Vistaar's own provider, key and model from settings (exactly as before);
  - byok:    the workspace's own OpenAI, Anthropic or OpenRouter key and the server-chosen model.
There is no path from a byok route to Vistaar's key: a byok route never reads settings.llm_api_key,
and a byok request whose key fails, fails.

EVERY BILLED ATTEMPT IS REPORTED. The SDKs' own retries are switched off (max_retries=0) and
retried here instead, so each request the provider may bill for is recorded with the provider's
own token counts. main.py returns them to crm-api in the X-LLM-Usage header; crm-api charges
credits per action, never per attempt. Nothing here stores or logs a prompt, a reply or a key.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import random
import re
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Callable

from app.config import settings

log = logging.getLogger(__name__)

_ctx: ContextVar[tuple[str, str | None]] = ContextVar("llm_ctx", default=("llm", None))


@contextmanager
def llm_context(purpose: str, conversation_id: str | None = None):
    token = _ctx.set((purpose, conversation_id))
    try:
        yield
    finally:
        _ctx.reset(token)


BASE_URLS = {
    "groq": "https://api.groq.com/openai/v1",
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
}

REASONING_HINTS = ("gpt-oss", "deepseek-r1", "qwen3", "o1", "o3", "o4", "gpt-5")
MIN_REASONING_TOKENS = 700
BYOK_PROVIDERS = ("openai", "anthropic", "openrouter")


# ---------------------------------------------------------------------------------------------
# The route: whose provider, key and model this request uses
# ---------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Route:
    mode: str                 # "managed" | "byok"
    provider: str             # "anthropic" | "openai" | "openrouter" | "groq" | ...
    model: str
    api_key: str | None = None  # byok only; managed reads settings
    feature: str | None = None

    def __repr__(self) -> str:  # never print a key, even by accident
        return f"Route(mode={self.mode!r}, provider={self.provider!r}, model={self.model!r})"


_route: ContextVar[Route | None] = ContextVar("llm_route", default=None)
_attempts: ContextVar[list[dict[str, Any]] | None] = ContextVar("llm_attempts", default=None)


def managed_route() -> Route:
    return Route(mode="managed", provider=settings.llm_provider.lower(), model=settings.llm_model)


def current_route() -> Route:
    return _route.get() or managed_route()


@contextmanager
def request_route(route: Route | None, attempts: list[dict[str, Any]]):
    """Set for one HTTP request by main.py. Propagates into the threadpool and LangGraph nodes."""
    route_token = _route.set(route)
    attempts_token = _attempts.set(attempts)
    try:
        yield
    finally:
        _route.reset(route_token)
        _attempts.reset(attempts_token)


def _is_anthropic(route: Route | None = None) -> bool:
    return (route or current_route()).provider == "anthropic"


def _is_reasoning_model(route: Route | None = None) -> bool:
    return any(h in (route or current_route()).model.lower() for h in REASONING_HINTS)


def _reasoning_effort() -> str:
    return os.getenv("LLM_REASONING_EFFORT", "low").strip().lower() or "low"


# ---------------------------------------------------------------------------------------------
# Clients
# ---------------------------------------------------------------------------------------------

_client: Any = None
_byok_clients: "OrderedDict[str, Any]" = OrderedDict()
_byok_lock = threading.Lock()
BYOK_CLIENT_CACHE = 32


def _build_client(provider: str, api_key: str, base_url: str | None):
    if provider == "anthropic":
        from anthropic import Anthropic

        kwargs: dict[str, Any] = {"api_key": api_key, "timeout": settings.llm_timeout_seconds, "max_retries": 0}
        if base_url:
            kwargs["base_url"] = base_url
        return Anthropic(**kwargs)
    from openai import OpenAI

    return OpenAI(api_key=api_key, base_url=base_url or BASE_URLS.get(provider, BASE_URLS["groq"]),
                  timeout=settings.llm_timeout_seconds, max_retries=0)


def _byok_base_url(provider: str) -> str | None:
    """Overridable only for the local preview's mock providers (see config.py)."""
    return {"openai": settings.byok_openai_base_url, "anthropic": settings.byok_anthropic_base_url,
            "openrouter": settings.byok_openrouter_base_url}.get(provider) or None


def _get_client(route: Route | None = None):
    route = route or current_route()
    if route.mode == "byok":
        if route.provider not in BYOK_PROVIDERS or not route.api_key:
            raise ProviderCallError("PROVIDER_KEY_MISSING", "No usable customer API key on this request.")
        # Cached by a hash of the key, never the key itself, so a rotated key gets a new client.
        cache_key = f"{route.provider}:{hashlib.sha256(route.api_key.encode()).hexdigest()}"
        with _byok_lock:
            client = _byok_clients.get(cache_key)
            if client is None:
                client = _build_client(route.provider, route.api_key, _byok_base_url(route.provider))
                _byok_clients[cache_key] = client
                while len(_byok_clients) > BYOK_CLIENT_CACHE:
                    _byok_clients.popitem(last=False)
            else:
                _byok_clients.move_to_end(cache_key)
        return client

    global _client
    if _client is not None:
        return _client
    _client = _build_client(route.provider, settings.llm_api_key, settings.llm_base_url or None)
    return _client


# ---------------------------------------------------------------------------------------------
# Errors and attempts
# ---------------------------------------------------------------------------------------------

class ProviderCallError(RuntimeError):
    """A provider refused or failed. `code` is stable and safe to show; no provider text is kept."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _status_of(exc: Exception) -> int | None:
    status = getattr(exc, "status_code", None)
    if isinstance(status, int):
        return status
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    return status if isinstance(status, int) else None


def _is_rate_limit(exc: Exception) -> bool:
    """
    True for a provider 429. Matched structurally where the SDK exposes a status code, and by
    class name otherwise, so this keeps working across the OpenAI and Anthropic clients without
    importing either at module load.
    """
    if _status_of(exc) == 429:
        return True
    return "ratelimit" in type(exc).__name__.replace("_", "").lower()


def _classify(exc: Exception) -> tuple[str, bool]:
    """(stable code, worth retrying) - the same codes crm-api uses for a customer key."""
    if isinstance(exc, ProviderCallError):
        return exc.code, False
    name = type(exc).__name__.lower()
    status = _status_of(exc)
    if "timeout" in name:
        return "PROVIDER_TIMEOUT", True
    if status in (401, 403) or "authentication" in name or "permissiondenied" in name:
        return "PROVIDER_AUTH_FAILED", False
    if status == 402:
        return "PROVIDER_NO_CREDIT", False
    if status == 404 or "notfound" in name:
        return "PROVIDER_MODEL_UNAVAILABLE", False
    if _is_rate_limit(exc):
        return "PROVIDER_RATE_LIMITED", True
    if status is not None and status >= 500 or "internalserver" in name or "overloaded" in name:
        return "PROVIDER_UNAVAILABLE", True
    if status in (408, 409):
        return "PROVIDER_UNAVAILABLE", True
    if "connection" in name:
        return "PROVIDER_NETWORK", True
    if status == 400 or "badrequest" in name:
        return "PROVIDER_BAD_REQUEST", False
    return "PROVIDER_UNEXPECTED", False


def _int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def usage_of(provider: str, resp: Any) -> dict[str, Any]:
    """
    The provider's own token counts, normalized so nothing is counted twice:
      - input includes cached input (Anthropic reports cache reads and writes separately, so
        they are added in; OpenAI's prompt_tokens already includes its cached tokens);
      - output includes reasoning (OpenAI's completion_tokens already does);
      - total = input + output.
    """
    usage = getattr(resp, "usage", None)
    empty = {"usageReported": False, "inputTokens": None, "outputTokens": None, "cachedInputTokens": None,
             "cacheWriteTokens": None, "reasoningTokens": None, "totalTokens": None, "providerCost": None}
    if usage is None:
        return empty
    if provider == "anthropic":
        base, output = _int(getattr(usage, "input_tokens", None)), _int(getattr(usage, "output_tokens", None))
        if base is None or output is None:
            return empty
        cache_read = _int(getattr(usage, "cache_read_input_tokens", None)) or 0
        cache_write = _int(getattr(usage, "cache_creation_input_tokens", None)) or 0
        total_input = base + cache_read + cache_write
        return {**empty, "usageReported": True, "inputTokens": total_input, "outputTokens": output,
                "cachedInputTokens": cache_read, "cacheWriteTokens": cache_write, "reasoningTokens": None,
                "totalTokens": total_input + output}
    prompt, completion = _int(getattr(usage, "prompt_tokens", None)), _int(getattr(usage, "completion_tokens", None))
    if prompt is None or completion is None:
        return empty
    prompt_details = getattr(usage, "prompt_tokens_details", None)
    completion_details = getattr(usage, "completion_tokens_details", None)
    cached = _int(getattr(prompt_details, "cached_tokens", None)) if prompt_details is not None else None
    reasoning = _int(getattr(completion_details, "reasoning_tokens", None)) if completion_details is not None else None
    result = {**empty, "usageReported": True, "inputTokens": prompt, "outputTokens": completion,
              "cachedInputTokens": min(cached, prompt) if cached is not None else None,
              "reasoningTokens": min(reasoning, completion) if reasoning is not None else None,
              "totalTokens": prompt + completion}
    # OpenRouter says what it charged (USD), when asked with usage.include.
    extra = getattr(usage, "model_extra", None) or {}
    cost = extra.get("cost") if isinstance(extra, dict) else None
    if isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost >= 0:
        result["providerCost"] = {"amount": float(cost), "currency": "USD"}
    return result


def _record(route: Route, *, attempt: int, status: str, usage: dict[str, Any] | None, latency_ms: int,
            error_code: str | None) -> None:
    attempts = _attempts.get()
    if attempts is None:
        return
    entry = {"status": status, "provider": route.provider, "model": route.model, "attempt": attempt,
             "latencyMs": latency_ms, "errorCode": error_code, "purpose": _ctx.get()[0]}
    entry.update(usage or {"usageReported": False})
    attempts.append(entry)


def _call(route: Route, do_call: Callable[[Any], Any], *, kind: str = "llm call") -> Any:
    """
    One provider request, retried here (not inside the SDK) on errors the provider calls
    temporary, so every attempt it may bill for is recorded.
    """
    retries = max(0, int(settings.llm_max_retries))
    purpose, conversation_id = _ctx.get()
    for attempt in range(1, retries + 2):
        t0 = time.monotonic()
        try:
            resp = do_call(_get_client(route))
        except Exception as exc:
            latency_ms = int((time.monotonic() - t0) * 1000)
            code, retryable = _classify(exc)
            _record(route, attempt=attempt, status="timeout" if code == "PROVIDER_TIMEOUT" else "error",
                    usage=None, latency_ms=latency_ms, error_code=code)
            if code == "PROVIDER_RATE_LIMITED":
                # A 429 is not a bug in the prompt or the code - it is the account's quota, and it
                # needs to read that way in the logs.
                log.error("llm RATE LIMITED purpose=%s conversation=%s mode=%s model=%s latency_ms=%s - the "
                          "provider refused on quota, not on the request. Lower the token budget, slow the "
                          "call rate, or raise the plan limit.",
                          purpose, conversation_id, route.mode, route.model, latency_ms)
            else:
                log.error("%s FAILED purpose=%s conversation=%s mode=%s model=%s latency_ms=%s error=%s code=%s",
                          kind, purpose, conversation_id, route.mode, route.model, latency_ms,
                          type(exc).__name__, code)
            if not retryable or attempt > retries:
                if route.mode == "byok":
                    # The customer's provider failed. Surface a stable code; never retry elsewhere.
                    raise ProviderCallError(code, f"The workspace's AI provider failed ({code}).") from None
                raise
            time.sleep(min(8.0, 0.5 * (2 ** (attempt - 1))) + random.random() * 0.25)
            continue
        latency_ms = int((time.monotonic() - t0) * 1000)
        _record(route, attempt=attempt, status="ok", usage=usage_of(route.provider, resp), latency_ms=latency_ms,
                error_code=None)
        log.info("%s purpose=%s conversation=%s mode=%s model=%s latency_ms=%s",
                 kind, purpose, conversation_id, route.mode, route.model, latency_ms)
        return resp
    raise AssertionError("unreachable")


# ---------------------------------------------------------------------------------------------
# Chat
# ---------------------------------------------------------------------------------------------

def _budget(requested: int, route: Route | None = None) -> int:
    return max(requested, MIN_REASONING_TOKENS) if _is_reasoning_model(route) else requested


def _extra(route: Route) -> dict:
    extra: dict[str, Any] = {}
    if route.provider == "openrouter":
        # Ask OpenRouter to report what it charged, so the cost is provider-reported.
        extra["usage"] = {"include": True}
    if not _is_reasoning_model(route) or route.provider == "anthropic":
        return extra
    if route.provider == "groq" or (route.mode == "managed" and route.provider not in ("openai", "openrouter")):
        extra.update({"reasoning_effort": _reasoning_effort(), "include_reasoning": False})
    return extra


def _chat_kwargs(route: Route, messages: list[dict], max_tokens: int, temperature: float,
                 json_mode: bool) -> dict[str, Any]:
    kwargs: dict[str, Any] = {"model": route.model, "messages": messages}
    if route.provider == "openai":
        # Every current OpenAI chat model takes max_completion_tokens; reasoning models refuse a
        # non-default temperature.
        kwargs["max_completion_tokens"] = max_tokens
        if not _is_reasoning_model(route):
            kwargs["temperature"] = temperature
        else:
            kwargs["reasoning_effort"] = _reasoning_effort()
    else:
        kwargs["max_tokens"] = max_tokens
        kwargs["temperature"] = temperature
    if json_mode:
        kwargs["response_format"] = {"type": "json_object"}
    extra = _extra(route)
    if extra:
        kwargs["extra_body"] = extra
    return kwargs


def _chat(messages: list[dict], max_tokens: int, temperature: float, json_mode: bool):
    route = current_route()
    kwargs = _chat_kwargs(route, messages, max_tokens, temperature, json_mode)
    return _call(route, lambda client: client.chat.completions.create(**kwargs))


def _content_of(resp) -> tuple[str, str]:
    choice = resp.choices[0]
    return (choice.message.content or "").strip(), (choice.finish_reason or "")


def _anthropic_messages(
    system: str,
    messages: list[dict],
    max_tokens: int,
    temperature: float,
) -> tuple[str, str]:
    """
    One Anthropic call, returning (text, stop_reason) so the callers below can treat a truncated
    or empty answer exactly as they do on the OpenAI path.
    """
    route = current_route()
    resp = _call(route, lambda client: client.messages.create(
        model=route.model, max_tokens=max_tokens, temperature=temperature, system=system, messages=messages,
    ))
    text = "".join(b.text for b in resp.content if b.type == "text").strip()
    return text, (resp.stop_reason or "")


def complete(system: str, user: str, max_tokens: int = 1200, temperature: float = 0.6) -> str:
    route = current_route()
    if _is_anthropic(route):
        messages = [{"role": "user", "content": user}]
        text, stop = _anthropic_messages(system, messages, max_tokens, temperature)

        if not text:
            log.warning(
                "empty content from %s (stop_reason=%s, max_tokens=%s) - retrying bigger",
                route.model, stop, max_tokens,
            )
            text, stop = _anthropic_messages(system, messages, max_tokens * 3, temperature)

        if not text:
            raise RuntimeError(
                f"{route.model} returned no text twice (stop_reason={stop})."
            )
        return text

    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
    budget = _budget(max_tokens, route)
    text, finish = _content_of(_chat(messages, budget, temperature, json_mode=False))

    if not text:
        log.warning(
            "empty content from %s (finish_reason=%s, max_tokens=%s) - retrying bigger",
            route.model, finish, budget,
        )
        text, finish = _content_of(_chat(messages, budget * 3, temperature, json_mode=False))

    if not text:
        raise RuntimeError(
            f"{route.model} returned no text twice (finish_reason={finish})."
        )
    return text


def complete_json(
    system: str,
    user: str,
    schema_hint: str,
    max_tokens: int = 2500,
    temperature: float = 0.4,
) -> dict[str, Any]:
    route = current_route()
    full_system = (
        f"{system}\n\n"
        f"Respond with JSON matching this shape and nothing else. "
        f"No markdown, no code fences, no commentary:\n{schema_hint}"
    )

    if _is_anthropic(route):
        # Prefilling the assistant turn with "{" is what stops Claude prefacing the JSON with a
        # sentence. The opening brace is not echoed back, so it is put back on below.
        messages = [
            {"role": "user", "content": user},
            {"role": "assistant", "content": "{"},
        ]
        body, stop = _anthropic_messages(full_system, messages, max_tokens, temperature)

        # stop_reason "max_tokens" means the JSON was cut off mid-object, so it will never parse.
        if not body or stop == "max_tokens":
            log.warning(
                "unusable JSON from %s (stop_reason=%s, max_tokens=%s) - retrying bigger",
                route.model, stop, max_tokens,
            )
            body, stop = _anthropic_messages(full_system, messages, max_tokens * 2, temperature)

        if not body:
            raise RuntimeError(
                f"{route.model} returned no JSON twice (stop_reason={stop})."
            )
        return _loads("{" + body)

    messages = [
        {"role": "system", "content": full_system},
        {"role": "user", "content": user},
    ]
    budget = _budget(max_tokens, route)
    raw, finish = _content_of(_chat(messages, budget, temperature, json_mode=True))

    if not raw:
        log.warning("empty JSON from %s (finish_reason=%s) - retrying bigger", route.model, finish)
        raw, finish = _content_of(_chat(messages, budget * 2, temperature, json_mode=True))

    if not raw:
        raise RuntimeError(f"{route.model} returned no JSON twice (finish_reason={finish}).")
    return _loads(raw)


def _loads(raw: str) -> dict[str, Any]:
    raw = raw.strip()
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        pass

    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.S)
    if fenced:
        try:
            return json.loads(fenced.group(1))
        except json.JSONDecodeError:
            pass

    match = re.search(r"\{.*\}", raw, re.S)
    if match:
        try:
            return json.loads(match.group(0))
        except json.JSONDecodeError:
            pass

    log.error("Model returned unparseable JSON: %s", raw[:800])
    raise ValueError("LLM did not return valid JSON")


def ping() -> str:
    return complete(
        system="You are a test. Reply with exactly one word and nothing else.",
        user="Say: working",
        max_tokens=800,
        temperature=0,
    )


# ---------------------------------------------------------------------------------------------
# Tool use
# ---------------------------------------------------------------------------------------------
#
# THE ASSISTANT'S LOOP IS NOT RUN HERE. This returns one turn - either the model's final text or
# the tools it wants called - and `crm-api` decides what to do next. It has to be that way
# round: the tools read MongoDB, and this service has no database and no business holding one.


def _openai_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"type": "function", "function": {"name": tool["name"], "description": tool.get("description", ""),
                                              "parameters": tool.get("input_schema") or {"type": "object"}}}
            for tool in tools]


def _openai_messages(system: str, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Anthropic's wire format (what crm-api keeps) to OpenAI's, turn by turn."""
    out: list[dict[str, Any]] = [{"role": "system", "content": system}] if system else []
    for message in messages:
        role, content = message.get("role"), message.get("content")
        if isinstance(content, str):
            out.append({"role": role, "content": content})
            continue
        blocks = content if isinstance(content, list) else []
        if role == "assistant":
            text = "".join(block.get("text", "") for block in blocks if block.get("type") == "text")
            calls = [{"id": block["id"], "type": "function",
                      "function": {"name": block["name"], "arguments": json.dumps(block.get("input") or {})}}
                     for block in blocks if block.get("type") == "tool_use"]
            entry: dict[str, Any] = {"role": "assistant", "content": text or None}
            if calls:
                entry["tool_calls"] = calls
            out.append(entry)
            continue
        # A user turn: tool results first (OpenAI requires them straight after the call), then text.
        for block in blocks:
            if block.get("type") == "tool_result":
                result = block.get("content")
                if isinstance(result, list):
                    result = "".join(part.get("text", "") for part in result if isinstance(part, dict))
                out.append({"role": "tool", "tool_call_id": block.get("tool_use_id"),
                            "content": result if isinstance(result, str) else json.dumps(result)})
        text = "".join(block.get("text", "") for block in blocks if block.get("type") == "text")
        if text:
            out.append({"role": "user", "content": text})
    return out


_FINISH_TO_STOP = {"tool_calls": "tool_use", "function_call": "tool_use", "stop": "end_turn", "length": "max_tokens"}


def _tools_via_openai_format(route: Route, system: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
                             max_tokens: int, temperature: float) -> dict[str, Any]:
    kwargs = _chat_kwargs(route, _openai_messages(system, messages), max_tokens, temperature, json_mode=False)
    kwargs["tools"] = _openai_tools(tools)
    resp = _call(route, lambda client: client.chat.completions.create(**kwargs), kind="llm tool call")
    choice = resp.choices[0]
    message = choice.message
    tool_calls: list[dict[str, Any]] = []
    for call in message.tool_calls or []:
        try:
            arguments = json.loads(call.function.arguments or "{}")
        except json.JSONDecodeError:
            arguments = {}
        tool_calls.append({"id": call.id, "name": call.function.name, "input": arguments if isinstance(arguments, dict) else {}})
    text = (message.content or "").strip()
    usage = usage_of(route.provider, resp)
    # Echoed back in Anthropic's block format, which is what crm-api appends to the running
    # conversation; the next turn is translated again on the way out.
    assistant_content: list[dict[str, Any]] = [{"type": "text", "text": text}] if text else []
    assistant_content += [{"type": "tool_use", "id": call["id"], "name": call["name"], "input": call["input"]}
                          for call in tool_calls]
    return {
        "stop_reason": "tool_use" if tool_calls else _FINISH_TO_STOP.get(choice.finish_reason or "", choice.finish_reason or ""),
        "text": text,
        "tool_calls": tool_calls,
        "usage": {"inputTokens": usage["inputTokens"] or 0, "outputTokens": usage["outputTokens"] or 0,
                  "cacheReadTokens": usage["cachedInputTokens"] or 0, "cacheCreationTokens": 0, "model": route.model},
        "assistant_content": assistant_content,
    }


def complete_with_tools(
    system: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    max_tokens: int = 2000,
    temperature: float = 0.2,
) -> dict[str, Any]:
    """
    One assistant turn, with tools offered.

    Returns `{"stop_reason": str, "text": str, "tool_calls": [{"id", "name", "input"}]}`.

    `messages` is the running conversation in Anthropic's own wire format, including prior
    `tool_use` and `tool_result` blocks - the caller owns that list.

    Anthropic natively; a customer's own OpenAI or OpenRouter key through a translation to the
    OpenAI tool format and back. Vistaar's managed Groq/OpenAI-compatible host is still refused:
    production runs Anthropic, and a clear refusal beats a path nobody exercises.
    """
    route = current_route()
    if not _is_anthropic(route):
        if route.mode == "byok" and route.provider in ("openai", "openrouter"):
            return _tools_via_openai_format(route, system, messages, tools, max_tokens, temperature)
        raise RuntimeError(
            f"Assistant tool use requires the anthropic provider; LLM_PROVIDER is "
            f"{settings.llm_provider!r}. The assistant is unavailable until that is changed."
        )

    resp = _call(route, lambda client: client.messages.create(
        model=route.model, max_tokens=max_tokens, temperature=temperature, system=system, messages=messages,
        tools=tools,
    ), kind="llm tool call")

    text_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []

    for block in resp.content:
        if block.type == "text":
            text_parts.append(block.text)
        elif block.type == "tool_use":
            tool_calls.append({"id": block.id, "name": block.name, "input": block.input or {}})

    # THE PROVIDER'S OWN COUNTS, passed through untouched. `getattr` because the cache fields are
    # absent on older response shapes, and a usage report must not break a question.
    usage = getattr(resp, "usage", None)

    return {
        "stop_reason": resp.stop_reason or "",
        "text": "".join(text_parts).strip(),
        "tool_calls": tool_calls,
        "usage": {
            "inputTokens": getattr(usage, "input_tokens", 0) or 0,
            "outputTokens": getattr(usage, "output_tokens", 0) or 0,
            "cacheReadTokens": getattr(usage, "cache_read_input_tokens", 0) or 0,
            "cacheCreationTokens": getattr(usage, "cache_creation_input_tokens", 0) or 0,
            "model": route.model,
        },
        # Echoed back so the caller can append it to the running message list verbatim.
        "assistant_content": [block.model_dump() for block in resp.content],
    }
