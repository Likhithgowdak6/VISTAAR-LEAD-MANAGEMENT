"""
HTTP client for ai-brain-service.

A PORT OF the transport half of backend/src/modules/ai-brain/ai-brain.client.ts. Like that file,
this is the ONLY place in the Python service that knows ai-brain-service's URL shape.

WHY A CLIENT RATHER THAN CALLING AN LLM DIRECTLY. ai-brain-service already exists, already runs
on this box, and already owns every prompt, every model choice and every retry policy. Giving
`crm-api` its own LLM SDK would duplicate all of that and create a second place where a prompt
can drift - and the two services would then disagree about what the assistant says depending on
which one answered. The brain stays the single owner of AI behaviour; this service asks it
questions.

NODE AND PYTHON MAY BOTH CALL IT AT ONCE, SAFELY. `/v1/templates/price` is a pure function: it
writes nothing, holds no session, and returns four candidate messages. Nothing is saved until
the owner picks one and POSTs it back. So there is no "exactly one owner" constraint here, which
is why this route can move before the rest of the AI work.

THE TWO ERROR CASES ARE DIFFERENT ON PURPOSE and the controller maps them to different statuses:

  - not configured -> 409. The operator has not turned the brain on. Retrying will not help.
  - upstream error -> 502, carrying the brain's own body as `details`. Retrying might help.

Collapsing them into one 500 would tell the owner "try again" for a condition no amount of
trying will fix.
"""

import base64
import json
import re
import time
from typing import Any

import httpx
from bson import ObjectId

from app import ai_billing
from app.ai_usage import empty_usage, from_brain_report
from app.config import settings
from app.saas_subscription import quota_workspace, reserve_ai_request


class AiBrainNotConfiguredError(Exception):
    """`AI_BRAIN_ENABLED` is false or no URL is set. Maps to 409."""


class AiBrainRequestError(Exception):
    """The brain answered, but not with a success. Maps to 502, carrying its body."""

    def __init__(self, message: str, status_code: int, body: Any) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.body = body


def _base_url() -> str:
    if not settings.ai_brain_enabled or not settings.ai_brain_service_url:
        raise AiBrainNotConfiguredError("AI_BRAIN_NOT_CONFIGURED")

    return settings.ai_brain_service_url.rstrip("/")


# Which billable AI action each brain endpoint is. The rate card prices these, not endpoints.
# `/v1/proposals/render` makes no model call; `owner-decision` makes one only for an edit.
_BRAIN_FEATURES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"/v1/conversations/[^/]+/lead-message"), "lead_reply"),
    (re.compile(r"/v1/(intent|commitment|rejection)"), "lead_screening"),
    (re.compile(r"/v1/assistant/(plan|answer)"), "owner_assistant"),
    (re.compile(r"/v1/assistant/agent-turn"), "assistant_question"),
    (re.compile(r"/v1/templates/price"), "template_generation"),
    (re.compile(r"/v1/knowledge/optimize"), "knowledge_optimize"),
    (re.compile(r"/v1/proposals/(generate|revise)"), "proposal"),
    (re.compile(r"/v1/conversations/[^/]+/outcome"), "outcome_check"),
    (re.compile(r"/v1/conversations/[^/]+/followup"), "follow_up"),
    # A hello from a new contact, priced like the other first message to a lead.
    (re.compile(r"/v1/conversations/[^/]+/greeting"), "lead_greeting"),
    (re.compile(r"/v1/conversations/[^/]+/summary"), "summary"),
)

USAGE_HEADER = "x-llm-usage"
MAX_REPORTED_ATTEMPTS = 64
_KEY_FAILURES = ("PROVIDER_AUTH_FAILED", "PROVIDER_NO_CREDIT", "PROVIDER_MODEL_UNAVAILABLE")


class UnknownBrainPath(ValueError):
    """A brain endpoint with no billing classification. Fails closed rather than run unmetered."""


def brain_feature(path: str, body: dict[str, Any]) -> str | None:
    """The billable action for a brain request, or None when it makes no model call at all."""
    if path == "/v1/proposals/render":
        return None
    if re.fullmatch(r"/v1/conversations/[^/]+/owner-decision", path):
        return "draft_revision" if body.get("verdict") == "edit" else None
    for pattern, feature in _BRAIN_FEATURES:
        if pattern.fullmatch(path):
            return feature
    raise UnknownBrainPath(path)


async def _billing_workspace(organization_id: Any, conversation_id: Any) -> ObjectId | None:
    workspace = await quota_workspace(organization_id=organization_id, conversation_id=conversation_id)
    if workspace is None:
        return None
    return workspace["_id"] if isinstance(workspace.get("_id"), ObjectId) else None


_capabilities: dict[str, Any] = {"checkedAt": 0.0, "byok": False}


async def _brain_supports_byok(base: str) -> bool:
    """
    Asked of the brain before the first customer-key request (and once a minute after).

    THIS IS THE GUARD AGAINST THE ONE SILENT FALLBACK THAT COULD EXIST. A brain from before
    customer keys ignores the X-LLM-* headers and would answer on Vistaar's own key. So a
    customer-key request is refused outright unless the brain says it routes them.
    """
    now = time.monotonic()
    if _capabilities["byok"] and now - _capabilities["checkedAt"] < 60:
        return True
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.get(f"{base}/health")
        capabilities = (response.json() or {}).get("capabilities") or []
    except (httpx.HTTPError, ValueError, AttributeError):
        capabilities = []
    _capabilities.update({"checkedAt": now, "byok": "byok" in capabilities})
    return _capabilities["byok"]


def _route_headers(action: ai_billing.ActionHandle) -> dict[str, str]:
    if not action.byok:
        return {"X-LLM-Mode": "managed", "X-LLM-Feature": action.feature}
    route = action.route or {}
    return {
        "X-LLM-Mode": "byok",
        "X-LLM-Feature": action.feature,
        "X-LLM-Provider": route["provider"],
        "X-LLM-Model": route["model"],
        # Loopback only, to a service authenticated by X-Service-Key. Never logged on either side.
        "X-LLM-Api-Key": route["apiKey"],
    }


def parse_usage_header(value: str | None) -> list[dict[str, Any]] | None:
    """
    The brain's per-attempt usage report: base64 JSON. None when the header is absent - which is
    different from an empty list (the brain made no provider call at all).
    """
    if value is None:
        return None
    try:
        entries = json.loads(base64.b64decode(value.encode("ascii"), validate=True).decode("utf-8"))
    except (ValueError, UnicodeError):
        return [{"status": "unknown", "usage": empty_usage(), "provider": "unknown", "model": "unknown",
                 "attempt": 1, "errorCode": "USAGE_UNREADABLE"}]
    if not isinstance(entries, list):
        return []
    attempts = []
    for entry in entries[:MAX_REPORTED_ATTEMPTS]:
        if not isinstance(entry, dict):
            continue
        status = entry.get("status") if entry.get("status") in ("ok", "error", "timeout") else "unknown"
        attempts.append({
            "status": status, "usage": from_brain_report(entry),
            "provider": str(entry.get("provider") or "unknown")[:40],
            "model": str(entry.get("model") or "unknown")[:120],
            "attempt": entry.get("attempt") if isinstance(entry.get("attempt"), int) else 1,
            "latencyMs": entry.get("latencyMs") if isinstance(entry.get("latencyMs"), int) else None,
            "errorCode": str(entry.get("errorCode"))[:60] if entry.get("errorCode") else None,
        })
    return attempts


async def _note_key_failure(action: ai_billing.ActionHandle, attempts: list[dict[str, Any]]) -> None:
    if not action.byok or not action.route:
        return
    for entry in attempts:
        if entry.get("errorCode") in _KEY_FAILURES:
            from app.ai_provider_keys import mark_runtime_failure
            from app.llm_providers import PROVIDER_LABELS

            label = PROVIDER_LABELS.get(action.route["provider"], "The provider")
            await mark_runtime_failure(
                action.organization_id, key_version=action.route.get("keyVersion", 0), code=entry["errorCode"],
                message=f"{label} rejected the workspace's API key during AI work ({entry['errorCode']}).",
            )
            return


async def _post(
    path: str, body: dict[str, Any], timeout_ms: int | None = None, *, organization_id: Any = None,
    skip_quota: bool = False, action_key: str | None = None, trigger: str | None = None,
) -> Any:
    """
    One POST, with the shared timeout - run as a billable AI action.

    `timeout_ms` is an OVERRIDE, not a new default - the same contract the Node client has.
    `AI_BRAIN_REQUEST_TIMEOUT_MS` is sized for the slowest thing the brain does; only callers
    that must give up sooner pass their own.

    BILLING. The request runs inside an AI action (ai_billing.py): managed credits are reserved,
    or the workspace's own key is resolved - at execution time, never from a queued payload - and
    the brain's per-attempt usage report settles or releases it.

    The plan's monthly request counter (`reserve_ai_request`) is taken only AFTER those checks
    pass, immediately before the brain is called: a request refused for credits, a missing or
    rejected key, or a brain that cannot route customer keys never reached a provider, so it uses
    neither credits nor a monthly AI request. A plan refusal (allowance used up, subscription
    expired) is raised inside the action, so the held credits are released. `skip_quota` is for
    a Node caller that has already counted the request itself (a Node older than this change).
    """
    url = f"{_base_url()}{path}"
    feature = brain_feature(path, body)
    conversation_id = path.split("/")[3] if path.startswith("/v1/conversations/") else body.get(
        "conversation_id"
    )
    headers = {"Content-Type": "application/json"}

    # Sent only when configured, matching Node. An empty header is not the same as an absent one
    # to a service checking for its presence.
    if settings.ai_brain_service_key:
        headers["X-Service-Key"] = settings.ai_brain_service_key

    timeout = (timeout_ms or settings.ai_brain_request_timeout_ms) / 1000

    if feature is None:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(url, json=body, headers=headers)
        return _parsed(response, path)

    workspace_id = await _billing_workspace(organization_id, conversation_id)
    conversation_oid = ObjectId(str(conversation_id)) if ObjectId.is_valid(str(conversation_id or "")) else None
    async with ai_billing.ai_action(workspace_id, feature, key=action_key, trigger=trigger,
                                    conversation_id=conversation_oid) as action:
        await action.before_call()
        if action.byok and not await _brain_supports_byok(_base_url()):
            raise ai_billing.billing_error(
                503, "AI_BYOK_UNAVAILABLE",
                "Your own API key cannot be used for this AI feature yet. Nothing was sent to any provider.")
        if not skip_quota:
            await reserve_ai_request(organization_id=organization_id, conversation_id=conversation_id)
        headers.update(_route_headers(action))
        provider_label = (action.route or {}).get("provider", "unknown") if action.byok else "managed"
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(url, json=body, headers=headers)
        except httpx.HTTPError as exc:
            # The brain may or may not have reached the provider. Unknown is recorded as such -
            # missing usage the operator can see - and the action is not charged.
            await action.record([{
                "status": "timeout" if isinstance(exc, httpx.TimeoutException) else "unknown",
                "usage": empty_usage(), "provider": provider_label, "model": "unknown", "attempt": 1,
                "errorCode": "BRAIN_TIMEOUT" if isinstance(exc, httpx.TimeoutException) else "BRAIN_UNREACHABLE",
            }], source="brain")
            raise
        attempts = parse_usage_header(response.headers.get(USAGE_HEADER))
        if attempts is None:
            # A brain that does not report usage. A success still delivered an answer, so the
            # action is charged; the missing tokens are flagged rather than recorded as zero.
            attempts = [{"status": "ok", "usage": empty_usage(), "provider": provider_label, "model": "unknown",
                         "attempt": 1, "errorCode": "USAGE_MISSING"}] if response.status_code < 400 else []
        await action.record(attempts, source="brain")
        await _note_key_failure(action, attempts)
        return _parsed(response, path)


def _parsed(response: httpx.Response, path: str) -> Any:
    # `response.text` then parse, rather than `response.json()`, because the brain answers some
    # errors with an empty body and Node treats that as null rather than as a parse failure.
    text = response.text
    parsed = response.json() if text else None

    if response.status_code >= 400:
        raise AiBrainRequestError(
            f"ai-brain-service returned {response.status_code} for {path}.",
            response.status_code,
            parsed,
        )

    return parsed


async def _get(path: str, timeout_ms: int | None = None) -> Any:
    """One GET, with shared timeout and authentication."""
    url = f"{_base_url()}{path}"

    headers = {}
    if settings.ai_brain_service_key:
        headers["X-Service-Key"] = settings.ai_brain_service_key

    timeout = (timeout_ms or settings.ai_brain_request_timeout_ms) / 1000

    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.get(url, headers=headers)

    text = response.text
    parsed = response.json() if text else None

    if response.status_code >= 400:
        raise AiBrainRequestError(
            f"ai-brain-service returned {response.status_code} for {path}.",
            response.status_code,
            parsed,
        )

    return parsed


async def generate_price_templates(
    raw_details: str, rejected: list[str] | None = None
) -> dict[str, Any]:
    """
    `generatePriceTemplates`. Note the snake_case wire field - the brain is a Python service and
    its contract is `raw_details`, not `rawDetails`.
    """
    return await _post(
        "/v1/templates/price",
        {"raw_details": raw_details, "rejected": list(rejected or [])},
    )


async def optimize_knowledge(
    raw_text: str,
    category_options: list[str] | tuple[str, ...],
) -> dict[str, Any]:
    """
    `optimizeKnowledge`.
    POST /v1/knowledge/optimize with { raw_text, category_options }.
    Returns { label: str, content: str, category: str, notes: str }.
    """
    return await _post(
        "/v1/knowledge/optimize",
        {
            "raw_text": raw_text,
            "category_options": list(category_options),
        },
    )


async def classify_commitment(
    *,
    conversation_id: str,
    message: str,
    transcript: list[dict[str, Any]] | None = None,
    timeout_ms: int = 8_000,
) -> dict[str, Any]:
    """
    `classifyCommitment`.

    POST /v1/commitment with { message, transcript, conversation_id }.
    Returns { action: 'contact_lead' | 'await_lead' | 'none', when, task, quote, confidence }.
    """
    return await _post(
        "/v1/commitment",
        {
            "message": message,
            "transcript": list(transcript or []),
            "conversation_id": conversation_id,
        },
        timeout_ms=timeout_ms,
    )


async def classify_rejection(
    *,
    conversation_id: str,
    message: str,
    transcript: list[dict[str, Any]] | None = None,
    timeout_ms: int = 8_000,
) -> dict[str, Any]:
    """
    `classifyRejection`.

    POST /v1/rejection with { message, transcript, conversation_id }.
    Returns { verdict: 'firm_rejection' | 'none', quote: str, confidence: float }.
    """
    return await _post(
        "/v1/rejection",
        {
            "message": message,
            "transcript": list(transcript or []),
            "conversation_id": conversation_id,
        },
        timeout_ms=timeout_ms,
    )


async def get_followup(
    conversation_id: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    """
    `getFollowup`.

    POST /v1/conversations/{conversation_id}/followup with snake_case fields.
    """
    body = {
        "facts": params.get("facts", {}),
        "transcript": params.get("transcript", []),
        "step": params.get("step", 1),
        "total": params.get("total", 1),
        "days_silent": params.get("daysSilent", params.get("days_silent", 0)),
        "knowledge_text": params.get("knowledgeText", params.get("knowledge_text", "")),
        "style_examples": params.get("styleExamples", params.get("style_examples", "")),
        "promise_context": params.get("promiseContext", params.get("promise_context", "")),
        "business_name": params.get("businessName", params.get("business_name", "")),
        "rules_text": params.get("rulesText", params.get("rules_text", "")),
        "today": params.get("today", ""),
    }
    return await _post(f"/v1/conversations/{conversation_id}/followup", body)


async def get_greeting(conversation_id: str, params: dict[str, Any]) -> dict[str, Any]:
    """`getGreeting`. POST /v1/conversations/{conversation_id}/greeting. Returns { message }."""
    body = {
        "text": params.get("text", ""),
        "transcript": params.get("transcript", []),
        "returning": bool(params.get("returning")),
        "lead_name": params.get("leadName", ""),
        "business_name": params.get("businessName", ""),
        "knowledge_text": params.get("knowledgeText", ""),
        "rules_text": params.get("rulesText", ""),
        "style_examples": params.get("styleExamples", ""),
        "today": params.get("today", ""),
    }
    return await _post(f"/v1/conversations/{conversation_id}/greeting", body)


async def send_lead_message(
    conversation_id: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    """
    `sendLeadMessage`.
    POST /v1/conversations/{conversation_id}/lead-message.
    """
    body = {
        "text": params.get("text"),
        "category": params.get("category") or "unknown",
        "recent_transcript": params.get("recentTranscript"),
        "lead_name": params.get("leadName", params.get("lead_name", "")),
        "facts": params.get("facts", {}),
        "required_fields": params.get("requiredFields", params.get("required_fields", [])),
        "catalog_text": params.get("catalogText", params.get("catalog_text", "")),
        "knowledge_text": params.get("knowledgeText", params.get("knowledge_text", "")),
        "rules_text": params.get("rulesText", params.get("rules_text", "")),
        "service_brief": params.get("serviceBrief", params.get("service_brief", "")),
        "style_examples": params.get("styleExamples", params.get("style_examples", "")),
        "today": params.get("today", ""),
        "owner_instruction": params.get("ownerInstruction", params.get("owner_instruction", "")),
        "category_options": params.get("categoryOptions", params.get("category_options", [])),
    }
    return await _post(f"/v1/conversations/{conversation_id}/lead-message", body)


async def classify_intent(
    *,
    conversation_id: str,
    message: str,
    transcript: list[dict[str, Any]] | None = None,
    timeout_ms: int | None = None,
) -> dict[str, Any]:
    """
    `classifyIntent`.
    POST /v1/intent with { message, transcript, conversation_id }.
    """
    return await _post(
        "/v1/intent",
        {
            "message": message,
            "transcript": list(transcript or []),
            "conversation_id": conversation_id,
        },
        timeout_ms=timeout_ms or settings.ai_brain_intent_timeout_ms,
    )


async def send_owner_decision(
    conversation_id: str,
    verdict: str,
    instruction: str = "",
) -> dict[str, Any]:
    """
    `sendOwnerDecision`.
    POST /v1/conversations/{conversation_id}/owner-decision with { verdict, instruction }.
    """
    return await _post(
        f"/v1/conversations/{conversation_id}/owner-decision",
        {"verdict": verdict, "instruction": instruction},
    )


async def get_pending(conversation_id: str) -> dict[str, Any]:
    """
    `getPending`.
    GET /v1/conversations/{conversation_id}/pending.
    """
    return await _get(f"/v1/conversations/{conversation_id}/pending")


async def get_outcome(
    conversation_id: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    """
    `getOutcome`.
    POST /v1/conversations/{conversation_id}/outcome.
    """
    body = {
        "facts": params.get("facts", {}),
        "transcript": params.get("transcript", []),
        "knowledge_text": params.get("knowledgeText", params.get("knowledge_text", "")),
        "style_examples": params.get("styleExamples", params.get("style_examples", "")),
        "days_silent": params.get("daysSilent", params.get("days_silent", 0)),
        "who_spoke_last": params.get("whoSpokeLast", params.get("who_spoke_last", "unknown")),
    }
    return await _post(f"/v1/conversations/{conversation_id}/outcome", body)


async def get_summary(
    conversation_id: str,
    params: dict[str, Any],
) -> dict[str, Any]:
    """
    `getSummary`.
    POST /v1/conversations/{conversation_id}/summary.
    """
    body = {
        "facts": params.get("facts", {}),
        "transcript": params.get("transcript", []),
        "category": params.get("category", "unknown"),
        "knowledge_text": params.get("knowledgeText", params.get("knowledge_text", "")),
    }
    return await _post(f"/v1/conversations/{conversation_id}/summary", body,
                       organization_id=params.get("organizationId"), trigger="interactive")


async def plan_assistant_action(params: dict[str, Any]) -> dict[str, Any]:
    """
    `planAssistantAction`.
    POST /v1/assistant/plan.
    """
    body = {
        "question": params.get("question", ""),
        "stages": list(params.get("stages", [])),
        "categories": list(params.get("categories", [])),
        "score_bands": list(params.get("scoreBands", params.get("score_bands", []))),
        "parked_lead_name": params.get("parkedLeadName", params.get("parked_lead_name", "")),
    }
    organization_id = params.get("organizationId")
    if organization_id is None:
        return await _post("/v1/assistant/plan", body)
    return await _post("/v1/assistant/plan", body, organization_id=organization_id)


async def answer_assistant_question(params: dict[str, Any]) -> dict[str, Any]:
    """
    `answerAssistantQuestion`.
    POST /v1/assistant/answer.
    """
    body = {
        "question": params.get("question", ""),
        "restated": params.get("restated", ""),
        "data": params.get("data", ""),
    }
    organization_id = params.get("organizationId")
    if organization_id is None:
        return await _post("/v1/assistant/answer", body)
    return await _post("/v1/assistant/answer", body, organization_id=organization_id)


async def assistant_agent_turn(params: dict[str, Any]) -> dict[str, Any]:
    """
    One step of the multi-step assistant.
    POST /v1/assistant/agent-turn.

    The brain decides; `assistant_agent.run_assistant` executes and calls back here. The whole
    conversation is sent each time because the brain holds no assistant state — which is the
    point: it has no database and cannot be given one.
    """
    body = {
        "messages": list(params.get("messages", [])),
        "tools": list(params.get("tools", [])),
        "conversation_id": str(params.get("conversationId", params.get("conversation_id", ""))),
    }

    if params.get("maxTokens") or params.get("max_tokens"):
        body["max_tokens"] = int(params.get("maxTokens") or params.get("max_tokens"))

    return await _post("/v1/assistant/agent-turn", body)


async def generate_proposal(params: dict[str, Any]) -> dict[str, Any]:
    """
    `generateProposal`.
    POST /v1/proposals/generate.
    """
    body = {
        "category": params.get("category", ""),
        "facts": params.get("facts", {}),
        "transcript": params.get("transcript", []),
        "pricing_json": params.get("pricingJson", params.get("pricing_json", "")),
        "client_name": params.get("clientName", params.get("client_name", "")),
    }
    return await _post("/v1/proposals/generate", body)


async def revise_proposal(
    content: dict[str, Any],
    instruction: str,
) -> dict[str, Any]:
    """
    `reviseProposal`.
    POST /v1/proposals/revise with { content, instruction }.
    """
    return await _post("/v1/proposals/revise", {"content": content, "instruction": instruction})


async def render_proposal(params: dict[str, Any]) -> dict[str, Any]:
    """
    `renderProposal`.
    POST /v1/proposals/render.
    """
    body = {
        "content": params.get("content", {}),
        "template_base64": params.get("templateBase64", params.get("template_base64", "")),
        "version": params.get("version", 1),
    }
    return await _post("/v1/proposals/render", body)

