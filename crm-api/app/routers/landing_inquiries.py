"""
Enquiries from the public VISTAAR CRM website: contact, demo, pricing and plan requests.

ONE PUBLIC ENDPOINT, NO AUTHENTICATION, SO IT IS BUILT DEFENSIVELY:
  - per-address rate limit through Redis, failing closed when Redis is down
  - a honeypot field bots fill and people never see; a filled one is answered "received" and
    dropped, so the bot learns nothing
  - every field length- and pattern-bounded; unknown fields refused
  - idempotent on the client's request id: a double click or a retry after a lost response
    stores one enquiry, and the second call gets the same reference back
  - contact details (name, email, phone, message) are encrypted at rest, as lead submissions are

STORED FIRST, ROUTED SECOND. An enquiry is written to `landing_inquiries` on its own, and the
visitor is told "received" only after that write succeeds. Filing it as a CRM lead is a separate
step with its own transaction, and its outcome is recorded on the enquiry (`lead.status`):

  filed           a contact, conversation and lead submission exist in the configured workspace
  not_configured  LANDING_INQUIRY_WORKSPACE_SLUG is empty - the enquiry is only stored
  skipped         the configured workspace cannot take it (`lead.reason` says why)
  failed          filing raised; nothing was half-written, and it can be retried
  pending         stored, filing not finished (a crash in between) - retried on the next attempt

Nothing is lost when routing does not work: the platform admin lists every enquiry with this
status under Enquiries, and can file one again once the workspace is fixed. A retry of the same
request, or an operator's retry, never creates a second lead: the lead submission's external id
is the request id.

ONLY THE CONFIGURED WORKSPACE. The slug is the single way a workspace is chosen. A wrong slug, an
inactive workspace, a locked Website enquiries feature, a form that is off or a removed WhatsApp
account all leave the enquiry stored and filed nowhere - never in some other workspace.

WHAT A VISITOR'S PLAN MEANS. The plan builder sends requirements (seats, WhatsApp numbers, AI
requests, features) and which public plan it recommended. No price is accepted from a browser;
prices live in the platform admin's plans.
"""

import hashlib
import logging
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pymongo.errors import DuplicateKeyError

from app import db
from app.config import settings
from app.contacts_repository import find_or_create_contact_by_provider_key
from app.conversations_repository import upsert_conversation_for_contact
from app.encryption import LEAD_SUBMISSION_PAYLOAD, decrypt_json, encrypt_json
from app.features import FEATURE_KEYS, FEATURES_BY_KEY, workspace_feature_enabled
from app.protected_pii import compute_contact_provider_key_from_phone, normalize_phone_number
from app.realtime import REALTIME_REASONS, enqueue_conversation_changed
from app.routers.website_enquiries import available_account, public_headers, public_limit
from app.saas import atomic, error
from app.serialization import serialize_date

logger = logging.getLogger("crm-api.landing-inquiries")
router = APIRouter()

INQUIRIES = "landing_inquiries"
EXTERNAL_PREFIX = "vistaar-site:"

KIND_LABELS = {
    "general": "Website — General Inquiry",
    "demo": "Website — Demo Request",
    "custom_plan": "Website — Custom Plan",
    "pricing": "Website — Pricing Inquiry",
    "registration": "Website — Registration",
}

TEAM_SIZES = ("1", "2-5", "6-15", "16-50", "51+")
PLANS = ("basic", "mid", "max", "custom", "undecided")
PLAN_LABELS = {"basic": "Basic", "mid": "Mid", "max": "Max", "custom": "Their own plan (website builder)",
               "undecided": "Not sure yet"}

# Why an enquiry was stored but not filed, in the words an operator sees.
SKIP_REASONS = {
    "workspace_not_found": "No workspace has the configured slug.",
    "workspace_inactive": "The configured workspace is not active.",
    "feature_locked": "Website enquiries is not enabled for the configured workspace.",
    "form_disabled": "The website enquiry form is switched off in the configured workspace.",
    "account_unavailable": "The website form's WhatsApp account is missing or removed.",
}
RETRYABLE = ("pending", "failed", "skipped", "not_configured")


async def ensure_indexes(database=None):
    database = database if database is not None else db.get_database()
    await database[INQUIRIES].create_index("requestId", unique=True)
    await database[INQUIRIES].create_index([("createdAt", -1)])
    await database[INQUIRIES].create_index([("lead.status", 1), ("createdAt", -1)])


class Requirements(BaseModel):
    model_config = ConfigDict(extra="forbid")
    users: int = Field(ge=1, le=1000, strict=True)
    whatsappAccounts: int = Field(ge=0, le=50, strict=True)
    aiRequests: int = Field(ge=0, le=1_000_000, strict=True)


class PlanSnapshot(BaseModel):
    """What the visitor chose in the plan builder: requirements, never a price."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    billing: Literal["monthly", "yearly"]
    requirements: Requirements
    features: list[str] = Field(default_factory=list, max_length=len(FEATURE_KEYS))
    recommendedPlan: Literal["basic", "mid", "max", "custom"]
    recommendation: str = Field(default="", max_length=300)

    @field_validator("features")
    @classmethod
    def known_features(cls, value):
        unknown = [key for key in value if key not in FEATURES_BY_KEY]
        if unknown:
            raise ValueError(f"Unknown features: {', '.join(unknown[:5])}")
        return [key for key in FEATURE_KEYS if key in set(value)]


class Inquiry(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    requestId: UUID
    kind: Literal["general", "demo", "custom_plan", "pricing", "registration"]
    name: str = Field(min_length=2, max_length=120)
    businessName: str = Field(min_length=2, max_length=160)
    email: str = Field(min_length=5, max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$")
    phone: str = Field(min_length=8, max_length=30, pattern=r"^\+?[\d ()-]+$")
    teamSize: Literal[TEAM_SIZES]  # type: ignore[valid-type]
    industry: str = Field(default="", max_length=80)
    interestedPlan: Literal[PLANS] = "undecided"  # type: ignore[valid-type]
    message: str = Field(default="", max_length=2000)
    plan: PlanSnapshot | None = None
    page: str = Field(default="", max_length=120, pattern=r"^[\w ./#?=&-]*$")
    website: str = Field(default="", max_length=120)  # honeypot
    consent: Literal[True]


def reference_for(request_id: str) -> str:
    return "VW-" + hashlib.sha256(request_id.encode()).hexdigest()[:8].upper()


def plan_summary(snapshot: dict | None) -> str | None:
    """One line an operator can read: what the visitor said they need."""
    if not snapshot:
        return None
    needs = snapshot.get("requirements") or {}
    features = [FEATURES_BY_KEY[key]["label"] for key in snapshot.get("features") or () if key in FEATURES_BY_KEY]
    plan = PLAN_LABELS.get(snapshot.get("recommendedPlan"), "-")
    if snapshot.get("recommendedPlan") == "custom":
        plan = "Beyond Max - needs a custom plan"
    parts = [f"Suggested: {plan}", f"{needs.get('users', '?')} seats",
             f"{needs.get('whatsappAccounts', 0)} WhatsApp numbers",
             f"{needs.get('aiRequests', 0):,} AI requests a month", f"billed {snapshot.get('billing', 'monthly')}"]
    line = ", ".join(parts)
    return line + (f". Features: {', '.join(features)}" if features else "")


def crm_fields(inquiry: dict, contact: dict) -> list[dict]:
    fields = [
        {"key": "business_name", "label": "Business", "value": inquiry["businessName"]},
        {"key": "email", "label": "Email", "value": contact.get("email", "")},
        {"key": "team_size", "label": "Team size", "value": inquiry["teamSize"]},
        {"key": "interested_plan", "label": "Interested plan",
         "value": PLAN_LABELS.get(inquiry.get("interestedPlan"), inquiry.get("interestedPlan"))},
        {"key": "website_reference", "label": "Website reference", "value": inquiry["reference"]},
    ]
    if inquiry.get("industry"):
        fields.append({"key": "industry", "label": "Industry", "value": inquiry["industry"]})
    summary = plan_summary(inquiry.get("planSnapshot"))
    if summary:
        fields.append({"key": "plan_builder", "label": "Plan builder (from website)", "value": summary})
    if contact.get("message"):
        fields.append({"key": "message", "label": "Message", "value": contact["message"]})
    return fields


@router.post("")
async def submit_inquiry(body: Inquiry, request: Request, response: Response):
    public_headers(response)
    await public_limit(request, "landing-inquiry", maximum=8, ttl=600)
    reference = reference_for(str(body.requestId))
    if body.website:
        # Bots get the same answer as people, and nothing is kept.
        return {"data": {"received": True, "reference": reference}}

    phone = normalize_phone_number(body.phone, "91")
    if not phone:
        raise error(400, "INVALID_PHONE", "Enter a valid phone number with its country code.")
    encrypted = encrypt_json({
        "name": body.name, "email": body.email, "phone": phone, "message": body.message,
        "contactConsent": body.consent,
    }, LEAD_SUBMISSION_PAYLOAD)
    if not encrypted:
        raise error(503, "INQUIRY_UNAVAILABLE", "Enquiries are temporarily unavailable. Please email us instead.")

    database = db.get_database()
    request_id = str(body.requestId)
    existing = await database[INQUIRIES].find_one({"requestId": request_id})
    if existing:
        # The same enquiry again (a retry after a lost response, or a double click). If its
        # routing did not finish, this is a chance to finish it; it is never stored twice.
        if (existing.get("lead") or {}).get("status") in ("pending", "failed"):
            await route_to_crm(database, existing)
        return {"data": {"received": True, "reference": reference}}

    now = db.utc_now()
    address = request.client.host if request.client else "unknown"
    document = {
        "requestId": request_id, "reference": reference, "kind": body.kind, "sourceLabel": KIND_LABELS[body.kind],
        "businessName": body.businessName, "teamSize": body.teamSize, "industry": body.industry or None,
        "interestedPlan": body.interestedPlan, "page": body.page or None,
        "planSnapshot": body.plan.model_dump() if body.plan else None,
        "encryptedContact": encrypted, "addressHash": hashlib.sha256(address.encode()).hexdigest(),
        "lead": {"status": "pending", "attempts": 0}, "createdAt": now, "updatedAt": now,
    }
    try:
        result = await database[INQUIRIES].insert_one(document)
        document["_id"] = result.inserted_id
    except DuplicateKeyError:
        # A concurrent submission of the same request won; it is the same enquiry.
        return {"data": {"received": True, "reference": reference}}

    # Stored. Routing problems from here on are recorded on the enquiry, not shown to the visitor.
    await route_to_crm(database, document)
    return {"data": {"received": True, "reference": reference}}


async def resolve_workspace(database, slug: str) -> tuple[dict | None, Any, str | None]:
    """The configured workspace and its website-form account, or the reason it cannot take leads."""
    org = await database.organizations.find_one({"slug": slug}, {"name": 1, "slug": 1, "status": 1, "websiteForm": 1})
    if not org:
        return None, None, "workspace_not_found"
    if org.get("status") != "active":
        return org, None, "workspace_inactive"
    if not await workspace_feature_enabled(org["_id"], "website_enquiries", database=database):
        return org, None, "feature_locked"
    form = org.get("websiteForm") or {}
    if not form.get("enabled"):
        return org, None, "form_disabled"
    account_id = form.get("accountId")
    if not await available_account(database, org["_id"], account_id):
        return org, None, "account_unavailable"
    return org, account_id, None


async def route_to_crm(database, inquiry: dict) -> dict:
    """
    Files a stored enquiry as a lead in the configured workspace and records what happened.
    Never raises: the enquiry is already safe, and the outcome is written onto it.
    """
    slug = settings.landing_inquiry_workspace_slug.strip()
    attempts = int((inquiry.get("lead") or {}).get("attempts") or 0) + 1
    base = {"workspaceSlug": slug or None, "attempts": attempts, "attemptedAt": db.utc_now()}
    try:
        if not slug:
            outcome = {**base, "status": "not_configured", "reason": None}
        else:
            org, account_id, reason = await resolve_workspace(database, slug)
            named = {"organizationId": org["_id"], "workspaceName": org.get("name")} if org else {}
            if reason:
                logger.warning("Website enquiry %s stored but not filed as a lead: %s (%s).",
                               inquiry["reference"], reason, slug)
                outcome = {**base, **named, "status": "skipped", "reason": reason}
            else:
                async def save(session):
                    # Serialize concurrent retries before creating any records in the CRM.
                    current = await database[INQUIRIES].find_one_and_update(
                        {"_id": inquiry["_id"]}, {"$inc": {"filingRevision": 1}},
                        return_document=True, session=session)
                    if (current.get("lead") or {}).get("status") == "filed":
                        return current["lead"]
                    filed = await file_as_lead(database, current, org, account_id, session)
                    recorded = {**base, **named, **filed, "status": "filed", "reason": None}
                    await database[INQUIRIES].update_one(
                        {"_id": inquiry["_id"]},
                        {"$set": {"lead": recorded, "updatedAt": db.utc_now()}}, session=session)
                    return recorded

                return await atomic(save)
    except Exception as exc:  # noqa: BLE001 - recorded, logged and retryable; the visitor's enquiry is stored
        logger.exception("Website enquiry %s stored but filing it as a lead failed.", inquiry.get("reference"))
        outcome = {**base, "status": "failed", "reason": type(exc).__name__}
    result = await database[INQUIRIES].update_one(
        {"_id": inquiry["_id"], "lead.status": {"$ne": "filed"}},
        {"$set": {"lead": outcome, "updatedAt": db.utc_now()}})
    if not result.matched_count:
        current = await database[INQUIRIES].find_one({"_id": inquiry["_id"]}, {"lead": 1})
        if current and (current.get("lead") or {}).get("status") == "filed":
            return current["lead"]
    return outcome


class FilingError(RuntimeError):
    """The enquiry could not be turned into a lead (the contact key or payload could not be made)."""


async def file_as_lead(database, inquiry: dict, org: dict, account_id, session) -> dict:
    """Creates the contact, conversation and lead submission - once, whatever the number of attempts."""
    org_id, now = org["_id"], db.utc_now()
    external_id = EXTERNAL_PREFIX + inquiry["requestId"]
    already = await database.leadsubmissions.find_one(
        {"organizationId": org_id, "externalId": external_id}, {"contactId": 1, "conversationId": 1}, session=session)
    if already:
        return {"contactId": already["contactId"], "conversationId": already["conversationId"],
                "leadSubmissionId": already["_id"]}

    contact_details = decrypt_json(inquiry["encryptedContact"], LEAD_SUBMISSION_PAYLOAD) or {}
    phone = contact_details.get("phone")
    lookup_key = compute_contact_provider_key_from_phone(phone) if phone else None
    if not lookup_key:
        raise FilingError("contact key unavailable")
    contact = (await find_or_create_contact_by_provider_key(
        organization_id=org_id, provider_contact_key=lookup_key,
        alternate_provider_contact_keys=[f"key:{phone}"], phone=phone, display_name=contact_details.get("name"),
        provider_jids=[f"{phone}@s.whatsapp.net"], source="website", session=session)).contact
    conversation = await upsert_conversation_for_contact(
        org_id, account_id, contact["_id"], contact.get("leadId"), contact.get("displayName"),
        defaults={"leadOrigin": "website", "aiAutomationEnabled": False}, session=session)
    await database.conversations.update_one(
        {"_id": conversation["_id"], "organizationId": org_id},
        {"$max": {"updatedAt": now, "lastWebsiteEnquiryAt": now}}, session=session)
    payload = encrypt_json({"customFields": crm_fields(inquiry, contact_details), "phone": phone,
                            "contactConsent": bool(contact_details.get("contactConsent"))}, LEAD_SUBMISSION_PAYLOAD)
    if not payload:
        raise FilingError("encryption unavailable")
    submission = await database.leadsubmissions.insert_one({
        "organizationId": org_id, "contactId": contact["_id"], "conversationId": conversation["_id"],
        "websiteRequestId": inquiry["requestId"], "externalId": external_id,
        "platform": "website", "formName": inquiry["sourceLabel"], "campaignName": inquiry.get("page"),
        "status": "imported", "isOrganic": True, "encryptedPayload": payload,
        "submittedAt": inquiry.get("createdAt") or now, "createdAt": now, "updatedAt": now,
    }, session=session)
    await enqueue_conversation_changed(organization_id=org_id, conversation_id=conversation["_id"],
                                       assigned_to=conversation.get("assignedTo"),
                                       reason=REALTIME_REASONS["IMPORTED"], session=session)
    return {"contactId": contact["_id"], "conversationId": conversation["_id"],
            "leadSubmissionId": submission.inserted_id}


def operator_row(inquiry: dict) -> dict:
    """An enquiry as the platform admin shows it: contact details decrypted, routing explained."""
    contact = decrypt_json(inquiry.get("encryptedContact"), LEAD_SUBMISSION_PAYLOAD) or {}
    lead = inquiry.get("lead") or {}
    status = lead.get("status") or "pending"
    reason = lead.get("reason")
    explanation = {
        "filed": "Filed as a lead.",
        "not_configured": "Stored only: LANDING_INQUIRY_WORKSPACE_SLUG is not set on the server.",
        "skipped": SKIP_REASONS.get(reason or "", "Stored only."),
        "failed": f"Filing failed ({reason}). Fix the cause, then file it again." if reason else "Filing failed.",
        "pending": "Stored; filing did not finish.",
    }.get(status, "")
    return {
        "id": str(inquiry["_id"]), "reference": inquiry.get("reference"), "kind": inquiry.get("kind"),
        "source": inquiry.get("sourceLabel"), "createdAt": serialize_date(inquiry.get("createdAt")),
        "name": contact.get("name"), "email": contact.get("email"), "phone": contact.get("phone"),
        "message": contact.get("message") or None, "businessName": inquiry.get("businessName"),
        "teamSize": inquiry.get("teamSize"), "industry": inquiry.get("industry"),
        "interestedPlan": PLAN_LABELS.get(inquiry.get("interestedPlan"), inquiry.get("interestedPlan")),
        "planSummary": plan_summary(inquiry.get("planSnapshot")),
        "lead": {
            "status": status, "reason": reason, "explanation": explanation,
            "workspaceSlug": lead.get("workspaceSlug"), "workspaceName": lead.get("workspaceName"),
            "workspaceId": str(lead["organizationId"]) if lead.get("organizationId") else None,
            "conversationId": str(lead["conversationId"]) if lead.get("conversationId") else None,
            "attempts": lead.get("attempts", 0), "canRetry": status in RETRYABLE,
        },
    }
