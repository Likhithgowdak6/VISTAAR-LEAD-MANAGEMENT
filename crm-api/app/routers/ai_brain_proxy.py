"""
Internal: Node's route to ai-brain-service, so every AI request is billed in one place.

WHY THIS EXISTS. Node owns the inbound WhatsApp pipeline (lead replies, intent screening, the
owner's assistant) and used to call the brain directly. Credits, the monthly automation limit and
a workspace's own API key all live here in crm-api - the only service that can decrypt that key -
so Node sends the same POST here instead and this forwards it through `ai_brain._post`, the
billing-aware client every Python caller already uses. Same request body, same response body,
same status code; a paused workspace answers 402/409 with the usual error JSON.

AUTH. The shared internal service key, exactly as /internal/v1/payments. Public ingress must not
expose /internal/* (Caddy routes only /api/*).

WHAT NODE TELLS US, in headers so the brain body is forwarded unchanged:
  X-AI-Organization  the workspace (24-hex). Checked against the conversation when both are known.
  X-AI-Action-Key    an idempotency key for the action (e.g. "inbound:<conv>:<message>"), so a
                     redelivered webhook or a retried job is not charged twice.
  X-AI-Trigger       "automation" or "interactive" - only automations count toward the limit.
  X-AI-Timeout-Ms    Node's own timeout, so the brain call gives up when Node does.

ENTITLEMENT. A brain action that belongs to a catalog feature (`_ENTITLED_BRAIN_FEATURES`) is
refused with 403 FEATURE_LOCKED when the workspace's CURRENT entitlement lacks it - before
`ai_brain._post`, so a refused call holds no credits and counts no monthly request. Node checks
too; this is the last line for a queued job or an older Node that did not.

  X-AI-Count-Request "1" from a Node that leaves the plan's monthly AI request to crm-api. It is
                     then counted here, after credits or the workspace's key are confirmed and
                     right before the brain is called - so a refused request costs neither.
                     Without it (a Node from before this change, which counted the request
                     itself) the request is not counted a second time (`skip_quota`).
"""
from __future__ import annotations

import hmac
import logging
import re
from typing import Any

import httpx
from bson import ObjectId
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app import ai_brain, db, features
from app.ai_billing import AUTOMATION, INTERACTIVE, billing_error
from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter()

_KEY_PATTERN = re.compile(r"^[A-Za-z0-9:_\-.]{1,160}$")
_PATH_PATTERN = re.compile(r"^v1/[A-Za-z0-9_\-/]{1,200}$")

# Brain actions that exist only as part of a catalog feature. Every other action is covered by its
# own route's gate or is core. Lead replies, screening and greetings are WhatsApp work: the delivery
# gate would drop the reply anyway, so refusing here stops the credits being spent on it first.
_ENTITLED_BRAIN_FEATURES: dict[str, str] = {
    "knowledge_optimize": "ai_knowledge",
    "follow_up": "ai_followups",
    "lead_reply": "whatsapp",
    "lead_screening": "whatsapp",
    "lead_greeting": "whatsapp",
    # An owner "edit" revises a WhatsApp draft; its card and the revised reply are WhatsApp sends.
    "draft_revision": "whatsapp",
}

# Commitment and rejection share the lead_screening action with intent, but they feed Reminders
# tasks and the "lead said no" safety stop rather than a WhatsApp reply, so a WhatsApp lock must not
# refuse them (Node treats a 4xx as terminal and the owner's Reminders task would silently vanish).
_SCREENING_PATHS_OUTSIDE_WHATSAPP = re.compile(r"/v1/(commitment|rejection)")


def _require_service(request: Request) -> None:
    key = settings.whatsapp_gateway_service_key or settings.ai_brain_service_key
    if not key:
        raise billing_error(503, "SERVICE_NOT_CONFIGURED", "Internal authentication is not configured.")
    if not hmac.compare_digest(request.headers.get("x-service-key", "").encode(), key.encode()):
        raise billing_error(401, "SERVICE_AUTH_REQUIRED", "Invalid service key.")


def _object_id(value: str | None, field: str) -> ObjectId | None:
    if not value:
        return None
    if not ObjectId.is_valid(value):
        raise billing_error(400, "AI_PROXY_INVALID", f"{field} is not a valid id.")
    return ObjectId(value)


async def _locked_reason(organization_id: ObjectId, key: str) -> str:
    """The admin-facing reason for a refusal; a missing workspace reads as "not in plan"."""
    organization = await db.get_database().organizations.find_one(
        {"_id": organization_id}, {"saasPlan": 1, "featureOverrides": 1},
    )
    if not organization:
        return features.REASON_NOT_IN_PLAN
    return (await features.workspace_decision(organization))[key]["reason"]


async def _require_entitlement(brain_path: str, body: dict[str, Any], organization_id: ObjectId | None,
                               conversation_oid: ObjectId | None) -> None:
    """403 FEATURE_LOCKED for a brain action whose feature the workspace does not have right now."""
    try:
        action = ai_brain.brain_feature(brain_path, body)
    except ai_brain.UnknownBrainPath:
        raise billing_error(404, "AI_PROXY_NOT_FOUND", "Unknown AI endpoint.") from None
    key = _ENTITLED_BRAIN_FEATURES.get(action or "")
    if key == "whatsapp" and _SCREENING_PATHS_OUTSIDE_WHATSAPP.fullmatch(brain_path):
        key = None
    if key is None:
        return
    workspace = organization_id
    if workspace is None and conversation_oid is not None:
        # Node names the workspace only inside an AI action context; the conversation always does.
        owner = await db.get_database().conversations.find_one({"_id": conversation_oid}, {"organizationId": 1})
        workspace = owner.get("organizationId") if owner else None
    if workspace is None:
        # Nobody to check against - and nobody `_post` would bill either. Node's knowledge route
        # calls without a workspace and is gated by its own `requireFeature('ai_knowledge')`.
        return
    if not await features.workspace_feature_enabled(workspace, key):
        raise features.feature_locked_error(key, await _locked_reason(workspace, key))


@router.post("/{path:path}")
async def proxy_brain_post(path: str, request: Request) -> Any:
    _require_service(request)
    if not _PATH_PATTERN.fullmatch(path) or ".." in path:
        raise billing_error(404, "AI_PROXY_NOT_FOUND", "Unknown AI endpoint.")
    brain_path = f"/{path}"

    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise billing_error(400, "AI_PROXY_INVALID", "The request body must be a JSON object.")

    organization_id = _object_id(request.headers.get("x-ai-organization"), "X-AI-Organization")
    conversation_id = path.split("/")[2] if path.startswith("v1/conversations/") else body.get("conversation_id")
    conversation_oid = ObjectId(str(conversation_id)) if ObjectId.is_valid(str(conversation_id or "")) else None

    # TENANT CHECK. The charge goes to the workspace Node names, so a conversation from another
    # workspace is refused rather than billed to the wrong one.
    if organization_id is not None and conversation_oid is not None:
        owner = await db.get_database().conversations.find_one({"_id": conversation_oid}, {"organizationId": 1})
        if owner is not None and owner.get("organizationId") != organization_id:
            raise billing_error(403, "AI_PROXY_TENANT_MISMATCH", "That conversation belongs to another workspace.")

    await _require_entitlement(brain_path, body, organization_id, conversation_oid)

    if organization_id and conversation_oid and brain_path.endswith("/lead-message"):
        from app.meeting_calendar import sales_slot_hint
        import asyncio
        try:
            hint = await asyncio.wait_for(sales_slot_hint(organization_id, conversation_oid, body.get("text")), timeout=5)
        except Exception:
            hint = "No verified calendar availability. Ask the team before confirming."
        if hint:
            body["rules_text"] = (body.get("rules_text") or "") + "\n" + hint

    action_key = request.headers.get("x-ai-action-key") or None
    if action_key is not None and not _KEY_PATTERN.fullmatch(action_key):
        raise billing_error(400, "AI_PROXY_INVALID", "X-AI-Action-Key is not a valid key.")
    trigger = request.headers.get("x-ai-trigger") or None
    if trigger not in (None, AUTOMATION, INTERACTIVE):
        raise billing_error(400, "AI_PROXY_INVALID", "X-AI-Trigger is automation or interactive.")
    timeout_ms: int | None = None
    if request.headers.get("x-ai-timeout-ms"):
        try:
            timeout_ms = max(1000, min(120_000, int(request.headers["x-ai-timeout-ms"])))
        except ValueError:
            raise billing_error(400, "AI_PROXY_INVALID", "X-AI-Timeout-Ms is a number of milliseconds.") from None

    try:
        result = await ai_brain._post(  # noqa: SLF001 - the one billing-aware brain client
            brain_path, body, timeout_ms, organization_id=organization_id,
            skip_quota=request.headers.get("x-ai-count-request") != "1",
            action_key=f"node:{action_key}" if action_key else None, trigger=trigger,
        )
    except ai_brain.UnknownBrainPath:
        raise billing_error(404, "AI_PROXY_NOT_FOUND", "Unknown AI endpoint.") from None
    except ai_brain.AiBrainNotConfiguredError:
        raise billing_error(409, "AI_BRAIN_NOT_CONFIGURED", "The AI brain is not configured.") from None
    except ai_brain.AiBrainRequestError as failure:
        # The brain's own answer, passed through unchanged - Node already knows how to read it.
        return JSONResponse(status_code=failure.status_code, content=failure.body)
    except httpx.TimeoutException:
        raise billing_error(504, "AI_BRAIN_TIMEOUT", "The AI brain did not answer in time.") from None
    except httpx.HTTPError:
        raise billing_error(502, "AI_BRAIN_UNREACHABLE", "The AI brain could not be reached.") from None
    return JSONResponse(status_code=200, content=result)
