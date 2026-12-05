"""
Token usage, normalized across providers, and the per-attempt usage log.

ONE ROW PER PROVIDER ATTEMPT in `ai_usage_events`, never one per action. An action that retried
three times made three requests the provider may bill for, and a row that only remembered the
final answer would under-report both the customer's token analytics and Vistaar's own cost. The
action itself (`ai_actions`) is what credits are charged against, once.

NOTHING HERE STORES CONTENT. No prompt, no reply, no conversation text, no key - only counts, the
provider and model, timing, and an error class. The platform dashboard reads this collection, and
it must never be able to show an operator what a customer's lead said.

THE NORMALIZED SHAPE, and why it never double counts:

  inputTokens        everything the model read, INCLUDING cached reads and cache writes
  cachedInputTokens  the part of inputTokens served from the provider's prompt cache (subset)
  cacheWriteTokens   the part of inputTokens written into the cache (subset)
  outputTokens       everything the model generated, INCLUDING reasoning/thinking tokens
  reasoningTokens    the part of outputTokens spent on hidden reasoning (subset)
  totalTokens        inputTokens + outputTokens. Never adds a subset on top.

The providers disagree on the first line. OpenAI and OpenRouter report `prompt_tokens` with cached
tokens already inside it (`prompt_tokens_details.cached_tokens` is a breakdown). Anthropic reports
`input_tokens` EXCLUDING cache reads and writes, which arrive as separate siblings. So Anthropic's
three numbers are summed into inputTokens, and OpenAI's are not. Reasoning works the other way
round: OpenAI's `completion_tokens` already includes `reasoning_tokens`; Anthropic folds thinking
into `output_tokens` and reports no breakdown, so its reasoningTokens is null (unknown), not 0.
"""
from __future__ import annotations

import logging
from typing import Any

from bson import ObjectId

from app import db

logger = logging.getLogger(__name__)

EVENTS = "ai_usage_events"

TOKEN_FIELDS = ("inputTokens", "outputTokens", "cachedInputTokens", "cacheWriteTokens", "reasoningTokens", "totalTokens")
ANTHROPIC_STYLE = {"anthropic"}
OPENAI_STYLE = {"openai", "openrouter", "groq", "grok", "xai"}
STATUSES = ("ok", "error", "timeout", "unknown")


def _int(value: Any) -> int | None:
    if type(value) is bool:
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, float) and value.is_integer() and value >= 0:
        return int(value)
    return None


def _get(raw: Any, *path: str) -> Any:
    current = raw
    for key in path:
        if isinstance(current, dict):
            current = current.get(key)
        else:
            current = getattr(current, key, None)
        if current is None:
            return None
    return current


def empty_usage() -> dict[str, Any]:
    return {
        "inputTokens": None, "outputTokens": None, "cachedInputTokens": None, "cacheWriteTokens": None,
        "reasoningTokens": None, "totalTokens": None, "usageReported": False, "providerCost": None,
    }


def normalize_usage(provider: str, raw: Any) -> dict[str, Any]:
    """
    A provider's raw `usage` object (dict or SDK model) in the shape above.

    `usageReported` is False when the provider sent nothing usable - a request with missing usage is
    a fact worth surfacing to the operator, so it is never silently recorded as zero tokens.
    """
    provider = (provider or "").lower()
    usage = empty_usage()
    if raw is None:
        return usage

    if provider in ANTHROPIC_STYLE:
        base = _int(_get(raw, "input_tokens"))
        output = _int(_get(raw, "output_tokens"))
        if base is None or output is None:
            return usage
        cache_read = _int(_get(raw, "cache_read_input_tokens")) or 0
        cache_write = _int(_get(raw, "cache_creation_input_tokens")) or 0
        total_input = base + cache_read + cache_write
        usage.update({
            "inputTokens": total_input, "outputTokens": output,
            "cachedInputTokens": cache_read, "cacheWriteTokens": cache_write,
            "reasoningTokens": None, "totalTokens": total_input + output, "usageReported": True,
        })
        return usage

    # OpenAI-compatible: OpenAI, OpenRouter, Groq, xAI.
    prompt = _int(_get(raw, "prompt_tokens"))
    completion = _int(_get(raw, "completion_tokens"))
    if prompt is None or completion is None:
        # The Responses API names them differently; accept that shape too.
        prompt = _int(_get(raw, "input_tokens"))
        completion = _int(_get(raw, "output_tokens"))
        if prompt is None or completion is None:
            return usage
        cached = _int(_get(raw, "input_tokens_details", "cached_tokens"))
        reasoning = _int(_get(raw, "output_tokens_details", "reasoning_tokens"))
    else:
        cached = _int(_get(raw, "prompt_tokens_details", "cached_tokens"))
        reasoning = _int(_get(raw, "completion_tokens_details", "reasoning_tokens"))
    cache_write = _int(_get(raw, "prompt_tokens_details", "cache_write_tokens"))
    # Subsets can never exceed what they are a subset of; a provider bug must not create tokens.
    cached = min(cached, prompt) if cached is not None else 0
    cache_write = min(cache_write, prompt - cached) if cache_write is not None else 0
    reasoning = min(reasoning, completion) if reasoning is not None else (0 if provider == "openai" else None)
    usage.update({
        "inputTokens": prompt, "outputTokens": completion, "cachedInputTokens": cached,
        "cacheWriteTokens": cache_write, "reasoningTokens": reasoning,
        "totalTokens": prompt + completion, "usageReported": True,
    })
    # OpenRouter reports what it billed for the request, in USD. That is a provider-reported cost;
    # every other provider's cost is estimated from the operator's rate table, or unavailable.
    if provider == "openrouter":
        cost = _get(raw, "cost")
        if isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost >= 0:
            usage["providerCost"] = {"amount": float(cost), "currency": "USD"}
    return usage


def from_brain_report(entry: dict[str, Any]) -> dict[str, Any]:
    """
    One attempt as ai-brain-service reports it in its `X-LLM-Usage` header: already normalized by
    the brain with the same rules as above. Re-validated rather than trusted, because a bad number
    in this collection is a wrong number on an invoice-adjacent screen.
    """
    usage = empty_usage()
    reported = entry.get("usageReported") is True
    if reported:
        values = {field: _int(entry.get(field)) for field in TOKEN_FIELDS}
        if values["inputTokens"] is None or values["outputTokens"] is None:
            reported = False
        else:
            input_tokens, output_tokens = values["inputTokens"], values["outputTokens"]
            usage.update({
                "inputTokens": input_tokens, "outputTokens": output_tokens,
                "cachedInputTokens": min(values["cachedInputTokens"] or 0, input_tokens),
                "cacheWriteTokens": min(values["cacheWriteTokens"] or 0, input_tokens),
                "reasoningTokens": (min(values["reasoningTokens"], output_tokens)
                                    if values["reasoningTokens"] is not None else None),
                "totalTokens": input_tokens + output_tokens, "usageReported": True,
            })
    cost = entry.get("providerCost")
    if reported and isinstance(cost, dict) and isinstance(cost.get("amount"), (int, float)) \
            and not isinstance(cost.get("amount"), bool) and cost["amount"] >= 0 and cost.get("currency") == "USD":
        usage["providerCost"] = {"amount": float(cost["amount"]), "currency": "USD"}
    return usage


def _clean_label(value: Any, fallback: str, limit: int = 120) -> str:
    text = str(value or "").strip()
    return text[:limit] if text else fallback


async def record_attempt(
    *,
    organization_id: ObjectId | None,
    action: dict[str, Any] | None,
    feature: str,
    billing_mode: str,
    provider: str,
    model: str,
    status: str,
    usage: dict[str, Any],
    attempt: int = 1,
    latency_ms: int | None = None,
    error_code: str | None = None,
    source: str = "crm-api",
    database=None,
) -> dict[str, Any]:
    """Append one attempt. Failure to record never fails the customer's request - it is logged."""
    database = database if database is not None else db.get_database()
    row = {
        "_id": ObjectId(),
        "organizationId": organization_id,
        "actionId": (action or {}).get("_id"),
        "feature": feature,
        "trigger": (action or {}).get("trigger"),
        "billingMode": billing_mode,
        "provider": _clean_label(provider, "unknown", 40).lower(),
        "model": _clean_label(model, "unknown"),
        "status": status if status in STATUSES else "unknown",
        "attempt": attempt if isinstance(attempt, int) and attempt > 0 else 1,
        "latencyMs": latency_ms if isinstance(latency_ms, int) and latency_ms >= 0 else None,
        "errorCode": _clean_label(error_code, "", 60) or None,
        "source": source,
        "createdAt": db.utc_now(),
        **{field: usage.get(field) for field in TOKEN_FIELDS},
        "usageReported": bool(usage.get("usageReported")),
        "providerCost": usage.get("providerCost"),
    }
    try:
        await database[EVENTS].insert_one(row)
    except Exception as exc:  # noqa: BLE001 - analytics must not break the request it describes
        logger.warning("AI usage event could not be recorded (%s)", type(exc).__name__)
    return row


async def ensure_indexes(database=None) -> None:
    database = database if database is not None else db.get_database()
    await database[EVENTS].create_index([("organizationId", 1), ("createdAt", -1)], name="ai_usage_org_recent")
    await database[EVENTS].create_index([("createdAt", -1)], name="ai_usage_recent")
    await database[EVENTS].create_index([("actionId", 1)], name="ai_usage_action")
