"""Workspace enquiry forms and public submissions into the lead inbox."""

from datetime import date
from hashlib import sha256
import secrets
from typing import Annotated, Literal
from uuid import UUID

from bson import ObjectId
from fastapi import APIRouter, Depends, Path, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pymongo.errors import DuplicateKeyError

from app import cache, db
from app.contacts_repository import find_or_create_contact_by_provider_key
from app.conversations_repository import upsert_conversation_for_contact
from app.deps import AuthContext, require_permission, require_feature
from app.encryption import LEAD_SUBMISSION_PAYLOAD, encrypt_json
from app.features import workspace_feature_enabled
from app.permissions import ACCOUNTS_MANAGE, SETTINGS_MANAGE
from app.protected_pii import compute_contact_provider_key_from_phone, normalize_phone_number
from app.realtime import REALTIME_REASONS, enqueue_conversation_changed
from app.saas import atomic, error
from app.venue_bookings import zone_for

settings_router = APIRouter(dependencies=[Depends(require_feature("website_enquiries"))])
public_router = APIRouter()
_manage = require_permission(SETTINGS_MANAGE, ACCOUNTS_MANAGE)
PublicId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{32}$")]


async def ensure_indexes():
    database = db.get_database()
    await database.organizations.create_index("websiteForm.publicId", unique=True, sparse=True)
    await database.leadsubmissions.create_index(
        [("organizationId", 1), ("websiteRequestId", 1)], unique=True,
        partialFilterExpression={"websiteRequestId": {"$type": "string"}})


class FormConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    enabled: bool
    accountId: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{24}$")


class Enquiry(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    requestId: UUID
    name: str = Field(min_length=2, max_length=120)
    phone: str = Field(min_length=8, max_length=30, pattern=r"^\+?[\d ()-]+$")
    eventDate: date
    guestCount: int = Field(ge=1, le=100000, strict=True)
    budget: str = Field(pattern=r"^[0-9]{1,9}(\.[0-9]{1,2})?$")
    details: str = Field(default="", max_length=1000)
    source: str = Field(default="", max_length=120, pattern=r"^[\w .-]*$")
    website: str = Field(default="", max_length=120)
    consent: Literal[True]


def form_data(form: dict):
    return {"enabled": bool(form.get("enabled")), "id": form.get("publicId"),
            "accountId": str(form["accountId"]) if form.get("accountId") else None}


@settings_router.get("")
async def get_form(auth: AuthContext = Depends(_manage)):
    org = await db.get_database().organizations.find_one({"_id": auth.organization_id}, {"websiteForm": 1})
    return {"data": form_data((org or {}).get("websiteForm") or {})}


@settings_router.put("")
async def configure_form(body: FormConfig, auth: AuthContext = Depends(_manage)):
    database = db.get_database()
    scope = {"_id": auth.organization_id}

    async def save(session):
        org = await database.organizations.find_one(scope, {"websiteForm": 1}, session=session)
        current = org.get("websiteForm") or {}
        account_id = ObjectId(body.accountId) if body.accountId else current.get("accountId")
        if body.enabled and not await available_account(database, auth.organization_id, account_id, session):
            raise error(400, "WEBSITE_ACCOUNT_REQUIRED", "Select a WhatsApp account in this workspace to receive leads.")
        form = {"enabled": body.enabled, "accountId": account_id,
                "publicId": current.get("publicId") or secrets.token_urlsafe(24)}
        await database.organizations.update_one(scope, {"$set": {"websiteForm": form}}, session=session)
        return form

    return {"data": form_data(await atomic(save))}


async def available_account(database, org_id, account_id, session=None):
    if not account_id:
        return False
    return await database.whatsappaccounts.find_one(
        {"organizationId": org_id, "_id": account_id, "status": {"$ne": "removed"}},
        {"_id": 1}, session=session)


async def public_limit(request: Request, action: str, *, maximum: int, ttl: int):
    address = request.client.host if request.client else "unknown"
    key = f"public:{action}:{sha256(address.encode()).hexdigest()}"
    try:
        hits = await cache.get_client().eval(
            "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
            1, key, ttl)
    except Exception:
        raise error(503, "PUBLIC_FORM_UNAVAILABLE", "This page is temporarily unavailable.") from None
    if int(hits) > maximum:
        raise error(429, "PUBLIC_RATE_LIMITED", "Too many attempts. Try again later.")


def public_headers(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


def published(public_id):
    return {"websiteForm.publicId": public_id, "websiteForm.enabled": True, "status": "active"}


async def require_form_feature(public_id) -> None:
    """A locked Website enquiries feature makes the public form answer exactly as an unpublished one."""
    org = await db.get_database().organizations.find_one(published(public_id), {"_id": 1})
    if not org or not await workspace_feature_enabled(org["_id"], "website_enquiries"):
        raise error(404, "ENQUIRY_FORM_NOT_FOUND", "This enquiry form is unavailable.")


@public_router.get("/{public_id}")
async def form_info(public_id: PublicId, request: Request, response: Response):
    public_headers(response)
    await public_limit(request, "enquiry-info", maximum=120, ttl=60)
    await require_form_feature(public_id)
    org = await db.get_database().organizations.find_one(published(public_id), {"name": 1, "businessProfile": 1})
    if not org:
        raise error(404, "ENQUIRY_FORM_NOT_FOUND", "This enquiry form is unavailable.")
    return {"data": {"businessName": org["name"], "today": db.utc_now().astimezone(zone_for(org)).date()}}


@public_router.post("/{public_id}")
async def receive_enquiry(public_id: PublicId, body: Enquiry, request: Request, response: Response):
    public_headers(response)
    await public_limit(request, "enquiry-submit", maximum=20, ttl=600)
    if body.website:
        return {"data": {"received": True}}
    await require_form_feature(public_id)
    await save_enquiry(public_id, body)
    return {"data": {"received": True}}


async def save_enquiry(public_id, body: Enquiry):
    database = db.get_database()
    phone = normalize_phone_number(body.phone, "91")
    if not phone:
        raise error(400, "INVALID_PHONE", "Enter a valid phone number with country code.")
    lookup_key = compute_contact_provider_key_from_phone(phone)
    if not lookup_key:
        raise error(503, "ENQUIRY_UNAVAILABLE", "This enquiry form is temporarily unavailable.")
    request_id = str(body.requestId)

    async def save(session):
        # Conflicts with form changes and serializes intake for the same workspace.
        org = await database.organizations.find_one_and_update(
            published(public_id), {"$inc": {"websiteForm.revision": 1}}, session=session, return_document=True)
        if not org:
            raise error(404, "ENQUIRY_FORM_NOT_FOUND", "This enquiry form is unavailable.")
        org_id = org["_id"]
        if await database.leadsubmissions.find_one(
            {"organizationId": org_id, "websiteRequestId": request_id}, {"_id": 1}, session=session
        ):
            return
        account_id = org["websiteForm"]["accountId"]
        if not await available_account(database, org_id, account_id, session):
            raise error(503, "ENQUIRY_UNAVAILABLE", "This enquiry form is temporarily unavailable.")
        now = db.utc_now()
        if body.eventDate < now.astimezone(zone_for(org)).date():
            raise error(400, "INVALID_EVENT_DATE", "Choose today or a future event date.")
        contact_result = await find_or_create_contact_by_provider_key(
            organization_id=org_id, provider_contact_key=lookup_key,
            alternate_provider_contact_keys=[f"key:{phone}"], phone=phone,
            display_name=body.name, provider_jids=[f"{phone}@s.whatsapp.net"], source="website", session=session)
        contact = contact_result.contact
        facts = {"event_date": body.eventDate.isoformat(), "guest_count": str(body.guestCount),
                 "budget": body.budget}
        conversation = await upsert_conversation_for_contact(
            org_id, account_id, contact["_id"], contact.get("leadId"), contact.get("displayName"),
            defaults={"leadOrigin": "website", "aiAutomationEnabled": False, "aiFacts": facts},
            session=session)
        activity = {"$max": {"updatedAt": now, "lastWebsiteEnquiryAt": now}}
        if conversation.get("deletedAt"):
            activity["$set"] = {"deletedAt": None, "aiAutomationEnabled": False}
        await database.conversations.update_one(
            {"_id": conversation["_id"], "organizationId": org_id}, activity, session=session)
        fields = [
            {"key": "event_date", "label": "Event date", "value": facts["event_date"]},
            {"key": "guest_count", "label": "Guests", "value": facts["guest_count"]},
            {"key": "budget", "label": "Budget (INR)", "value": body.budget},
        ]
        if body.details:
            fields.append({"key": "details", "label": "Event details", "value": body.details})
        payload = encrypt_json(
            {"customFields": fields, "phone": phone, "contactConsent": body.consent}, LEAD_SUBMISSION_PAYLOAD)
        if not payload:
            raise error(503, "ENQUIRY_UNAVAILABLE", "This enquiry form is temporarily unavailable.")
        await database.leadsubmissions.insert_one(
            {"organizationId": org_id, "contactId": contact["_id"], "conversationId": conversation["_id"],
             "websiteRequestId": request_id, "externalId": "website:" + request_id,
             "platform": "website", "formName": "Website enquiry",
             "campaignName": body.source or None, "status": "imported", "isOrganic": True,
             "encryptedPayload": payload, "submittedAt": now, "createdAt": now, "updatedAt": now},
            session=session)
        await enqueue_conversation_changed(organization_id=org_id, conversation_id=conversation["_id"],
                                           assigned_to=conversation.get("assignedTo"),
                                           reason=REALTIME_REASONS["IMPORTED"], session=session)

    try:
        await atomic(save)
    except DuplicateKeyError:
        # A WhatsApp inbound can create the same contact at the same time.
        await atomic(save)
