"""
Direct model calls made by crm-api itself: the inbox reply draft, and the connection test for a
customer's own API key. Everything else goes through ai-brain-service, which has its own client.

ONE FUNCTION, `complete_text`, for every provider. It returns the text, the normalized token usage
(see ai_usage.py) and timing, or raises `ProviderError` carrying a customer-safe message and a
stable code. A provider's own error text is NEVER passed on: it can quote the request back, and
the request may contain a customer's conversation.

THE KEY IS AN ARGUMENT, never a module global, never logged, never put in an exception. A request
made with a customer's key and one made with Vistaar's differ only in that argument, which is what
makes "never fall back to Vistaar's key" checkable: there is no code path here that reads a key
from settings when one was passed.
"""
from __future__ import annotations

import asyncio
import random
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

import httpx

from app.ai_usage import empty_usage, normalize_usage
from app.config import settings

BYOK_PROVIDERS = ("openai", "anthropic", "openrouter")
PROVIDER_LABELS = {"openai": "OpenAI", "anthropic": "Anthropic", "openrouter": "OpenRouter",
                   "groq": "Groq", "grok": "xAI"}
ANTHROPIC_VERSION = "2023-06-01"
REASONING_PREFIXES = ("o1", "o3", "o4", "gpt-5")


class ProviderError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False, http_status: int | None = None,
                 attempts: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable
        self.http_status = http_status
        self.attempts = attempts or []


@dataclass
class Completion:
    text: str
    stop_reason: str
    provider: str
    model: str
    usage: dict[str, Any]
    latency_ms: int
    attempts: list[dict[str, Any]] = field(default_factory=list)


def base_url(provider: str) -> str:
    urls = {
        "openai": settings.ai_openai_base_url,
        "anthropic": settings.ai_anthropic_base_url,
        "openrouter": settings.ai_openrouter_base_url,
        "groq": "https://api.groq.com/openai/v1",
        "grok": "https://api.x.ai/v1",
    }
    url = (urls.get(provider) or "").rstrip("/")
    if not url:
        raise ProviderError("PROVIDER_UNSUPPORTED", "This AI provider is not supported.")
    # A customer's key must never cross the network in clear text. Plain http is allowed only for
    # a loopback mock outside production (local development and the preview kit).
    parsed = urlparse(url)
    loopback = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and loopback and settings.node_env != "production"):
        raise ProviderError("PROVIDER_URL_INVALID", "The AI provider address is misconfigured.")
    return url


def default_model(provider: str, feature: str | None = None) -> str:
    """
    The server's choice of model per provider. Customers never pick one. A feature-specific
    override exists only for compatibility (BYOK_MODEL_OVERRIDES, e.g. a provider whose default
    model cannot use tools); it is empty unless an operator sets it.
    """
    overrides = settings.byok_model_override_map()
    if feature and overrides.get(provider, {}).get(feature):
        return overrides[provider][feature]
    return {
        "openai": settings.byok_openai_model,
        "anthropic": settings.byok_anthropic_model,
        "openrouter": settings.byok_openrouter_model,
    }[provider]


def _is_reasoning(model: str) -> bool:
    name = model.lower().split("/")[-1]
    return name.startswith(REASONING_PREFIXES)


def _classify(provider: str, status: int, model: str) -> ProviderError:
    label = PROVIDER_LABELS.get(provider, "The provider")
    if status in (401, 403):
        return ProviderError("PROVIDER_AUTH_FAILED",
                             f"{label} rejected this API key. Check that you copied the whole key and that it is still active.",
                             http_status=status)
    if status == 402:
        return ProviderError("PROVIDER_NO_CREDIT", f"Your {label} account has no credit left. Add credit with {label}, then test again.",
                             http_status=status)
    if status == 404:
        return ProviderError("PROVIDER_MODEL_UNAVAILABLE",
                             f"This key cannot use the model Aiware Os runs ({model}). Check the key's project or model access with {label}.",
                             http_status=status)
    if status == 429:
        return ProviderError("PROVIDER_RATE_LIMITED",
                             f"{label} is rate limiting this key, or its quota is used up. Try again shortly or raise the limit with {label}.",
                             retryable=True, http_status=status)
    if status >= 500:
        return ProviderError("PROVIDER_UNAVAILABLE", f"{label} is not responding properly right now. Try again in a minute.",
                             retryable=True, http_status=status)
    if status == 400:
        return ProviderError("PROVIDER_BAD_REQUEST", f"{label} refused the request. The key may not have access to the model Aiware Os uses.",
                             http_status=status)
    return ProviderError("PROVIDER_UNEXPECTED", f"{label} returned an unexpected response (HTTP {status}).", http_status=status)


def _request(provider: str, api_key: str, model: str, system: str, messages: list[dict[str, Any]],
             max_tokens: int, temperature: float | None) -> tuple[str, dict[str, str], dict[str, Any]]:
    url = base_url(provider)
    if provider == "anthropic":
        payload: dict[str, Any] = {"model": model, "max_tokens": max_tokens, "system": system, "messages": messages}
        if temperature is not None:
            payload["temperature"] = temperature
        return f"{url}/messages", {"x-api-key": api_key, "anthropic-version": ANTHROPIC_VERSION,
                                    "content-type": "application/json"}, payload
    chat = [{"role": "system", "content": system}, *messages] if system else list(messages)
    payload = {"model": model, "messages": chat}
    if provider == "openai":
        # max_completion_tokens is what every current OpenAI chat model accepts; reasoning models
        # reject both max_tokens and a non-default temperature.
        payload["max_completion_tokens"] = max_tokens
        if temperature is not None and not _is_reasoning(model):
            payload["temperature"] = temperature
    else:
        payload["max_tokens"] = max_tokens
        if temperature is not None:
            payload["temperature"] = temperature
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    if provider == "openrouter":
        # Ask OpenRouter to report what it charged, so the cost is provider-reported, not estimated.
        payload["usage"] = {"include": True}
        headers["X-Title"] = "Aiware Os"
    return f"{url}/chat/completions", headers, payload


def _parse(provider: str, data: Any) -> tuple[str, str, Any]:
    if not isinstance(data, dict):
        raise ValueError("unreadable")
    if provider == "anthropic":
        blocks = data.get("content") or []
        text = "".join(block.get("text", "") for block in blocks
                       if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str))
        return text.strip(), str(data.get("stop_reason") or ""), data.get("usage")
    choice = (data.get("choices") or [{}])[0]
    message = choice.get("message") or {}
    text = message.get("content") if isinstance(message.get("content"), str) else ""
    return text.strip(), str(choice.get("finish_reason") or ""), data.get("usage")


async def complete_text(
    *,
    provider: str,
    api_key: str,
    model: str,
    system: str,
    user: str,
    max_tokens: int = 1000,
    temperature: float | None = None,
    timeout_seconds: float = 30.0,
    max_retries: int = 0,
    client: httpx.AsyncClient | None = None,
) -> Completion:
    """
    One completion, retried only on errors the provider says are temporary. Every attempt is
    reported in `attempts` - including failed ones - so the caller can log each request the
    provider may bill for, while the customer-facing action is still charged once.
    """
    if not api_key:
        raise ProviderError("PROVIDER_KEY_MISSING", "No API key is configured for this provider.")
    url, headers, payload = _request(provider, api_key, model, system,
                                     [{"role": "user", "content": user}], max_tokens, temperature)
    attempts: list[dict[str, Any]] = []
    started = time.monotonic()
    for attempt in range(1, max_retries + 2):
        t0 = time.monotonic()
        try:
            if client is not None:
                response = await client.post(url, json=payload, headers=headers, timeout=timeout_seconds)
            else:
                async with httpx.AsyncClient() as owned:
                    response = await owned.post(url, json=payload, headers=headers, timeout=timeout_seconds)
        except httpx.TimeoutException:
            attempts.append({"attempt": attempt, "status": "timeout", "usage": empty_usage(),
                             "latencyMs": int((time.monotonic() - t0) * 1000), "errorCode": "PROVIDER_TIMEOUT"})
            error = ProviderError("PROVIDER_TIMEOUT", f"{PROVIDER_LABELS.get(provider, 'The provider')} took too long to answer.",
                                  retryable=True)
        except httpx.HTTPError:
            attempts.append({"attempt": attempt, "status": "error", "usage": empty_usage(),
                             "latencyMs": int((time.monotonic() - t0) * 1000), "errorCode": "PROVIDER_NETWORK"})
            error = ProviderError("PROVIDER_NETWORK", f"Could not reach {PROVIDER_LABELS.get(provider, 'the provider')}.",
                                  retryable=True)
        else:
            latency = int((time.monotonic() - t0) * 1000)
            try:
                data = response.json()
            except ValueError:
                data = None
            if response.status_code >= 400:
                error = _classify(provider, response.status_code, model)
                # A refused request is not billed by any of these providers, but a usage block on
                # an error body is recorded if one was sent.
                usage = normalize_usage(provider, (data or {}).get("usage") if isinstance(data, dict) else None)
                attempts.append({"attempt": attempt, "status": "error", "usage": usage, "latencyMs": latency,
                                 "errorCode": error.code})
            else:
                try:
                    text, stop, raw_usage = _parse(provider, data)
                except (ValueError, AttributeError, TypeError, IndexError):
                    attempts.append({"attempt": attempt, "status": "error", "usage": empty_usage(),
                                     "latencyMs": latency, "errorCode": "PROVIDER_UNREADABLE"})
                    raise ProviderError("PROVIDER_UNREADABLE", "The provider sent a response that could not be read.",
                                        attempts=attempts) from None
                usage = normalize_usage(provider, raw_usage)
                attempts.append({"attempt": attempt, "status": "ok", "usage": usage, "latencyMs": latency,
                                 "errorCode": None})
                return Completion(text=text, stop_reason=stop, provider=provider, model=model, usage=usage,
                                  latency_ms=int((time.monotonic() - started) * 1000), attempts=attempts)
        if not error.retryable or attempt > max_retries:
            error.attempts = attempts
            raise error
        await asyncio.sleep(min(4.0, 0.5 * (2 ** (attempt - 1))) + random.random() * 0.25)
    raise AssertionError("unreachable")


async def test_connection(*, provider: str, api_key: str, client: httpx.AsyncClient | None = None) -> Completion:
    """
    The connection test: a real, one-word completion with the exact model Vistaar will use.

    A models-list call would prove only that the key exists. This proves the key can use the
    model, which is the failure customers actually hit (a project without access, an account
    with no credit). It costs the customer a fraction of a cent on their own bill.
    """
    if provider not in BYOK_PROVIDERS:
        raise ProviderError("PROVIDER_UNSUPPORTED", "Choose OpenAI, Anthropic or OpenRouter.")
    return await complete_text(
        provider=provider, api_key=api_key, model=default_model(provider), system="Reply with one word.",
        user="Say: connected", max_tokens=16, temperature=0, timeout_seconds=20.0, max_retries=0, client=client,
    )
