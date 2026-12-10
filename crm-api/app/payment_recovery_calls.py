"""Place voice follow-ups for approved, overdue invoices."""

import hashlib
import hmac
import logging
import re
import secrets
from datetime import timedelta
from urllib.parse import urlsplit

from bson import ObjectId
from pymongo import ReturnDocument

from app import db, encryption
from app.config import settings
from app.features import workspace_feature_enabled
from app.invoice_payment_chase import balance_due, delivery_reason, payment_promise, utc
from app.protected_pii import normalize_phone_number
from app.voicelink_client import VoiceLinkClient, supports_number

logger = logging.getLogger(__name__)
FIRST_CALL_AFTER = timedelta(days=6)
REPEAT_AFTER = timedelta(hours=2)
MEDIA_TICKET_LIFETIME = timedelta(minutes=5)


def _eligible(now):
    return {
        "status": {"$in": ["issued", "sent"]},
        "deletedAt": None,
        "dueDate": {"$lte": now - FIRST_CALL_AFTER},
        "paymentChase.state": "active",
        "paymentChase.approvedAt": {"$type": "date"},
        "$or": [{"paymentCall.nextAt": None}, {"paymentCall.nextAt": {"$lte": now}}],
    }


async def payment_call_context(database, invoice, now):
    chase = invoice.get("paymentChase") or {}
    if chase.get("state") != "active" or not utc(chase.get("approvedAt")) or not chase.get("generation"):
        return None
    org = invoice["organizationId"]
    workspace = await database.organizations.find_one({"_id": org, "status": "active"}, {"name": 1})
    if not workspace or not await workspace_feature_enabled(org, "billing", database=database):
        return None
    conversation = await database.conversations.find_one({
        "_id": invoice.get("conversationId"), "organizationId": org, "contactId": invoice.get("contactId"),
    })
    if not conversation:
        return None
    contact = await database.contacts.find_one({"_id": invoice.get("contactId"), "organizationId": org})
    if not contact or contact.get("paymentRecoveryCallsOptedOutAt"):
        return None
    promise = payment_promise(conversation)
    if promise and utc(promise["dueAt"]) >= now:
        return None
    balance = await balance_due(database, invoice)
    if balance <= 0:
        return None
    reason = await delivery_reason({
        "organizationId": org, "conversationId": invoice["conversationId"], "contactId": invoice["contactId"],
        "paymentContext": {
            "invoiceId": invoice["_id"], "generation": chase["generation"],
            "amountDuePaise": balance, "commitmentKey": promise.get("key") if promise else None,
        },
    }, conversation, now, database=database)
    if reason:
        return None
    # A due-date edit invalidates the claim even when the amount stays the same.
    latest = await database.invoices.find_one({
        "_id": invoice["_id"], "organizationId": org, "status": {"$in": ["issued", "sent"]},
        "deletedAt": None, "dueDate": {"$lte": now - FIRST_CALL_AFTER}, "paymentChase.state": "active",
    }, {"_id": 1})
    if not latest:
        return None
    return workspace, contact


def contact_call_number(contact):
    phone = encryption.decrypt_string(contact.get("encryptedPhone"), encryption.CONTACT_PHONE)
    digits = normalize_phone_number(phone) if re.fullmatch(r"\+?[0-9\s().-]+", phone or "") else None
    return "+" + digits if digits and supports_number("+" + digits) else None


def media_destination_hash(token, number):
    return hmac.digest(token.encode(), number.encode(), "sha256").hex()


async def _dial(database, invoice, client, now):
    context = await payment_call_context(database, invoice, now)
    if not context:
        return "skipped", None
    _, contact = context
    number = contact_call_number(contact)
    if not number:
        return "skipped", None
    org = invoice["organizationId"]
    # Multiple invoices for the same contact share the same call cadence.
    contact_claim = await database.contacts.update_one({
        "_id": contact["_id"], "organizationId": org, "paymentRecoveryCallsOptedOutAt": None,
        "$or": [{"paymentRecoveryCallNextAt": None}, {"paymentRecoveryCallNextAt": {"$lte": now}}],
    }, {"$set": {"paymentRecoveryCallNextAt": now + REPEAT_AFTER}})
    if not contact_claim.matched_count:
        return "skipped", None
    token = secrets.token_urlsafe(32)
    attempt = await database.invoices.update_one({
        "_id": invoice["_id"], "organizationId": org, "paymentCall.lastAttemptAt": now,
    }, {"$set": {
        "paymentCall.mediaTokenHash": hashlib.sha256(token.encode()).hexdigest(),
        "paymentCall.mediaDestinationHash": media_destination_hash(token, number),
        "paymentCall.mediaExpiresAt": now + MEDIA_TICKET_LIFETIME,
    }})
    if not attempt.matched_count:
        return "skipped", None
    call_id = await client.place_call(to_number=number, media_ticket=f"{invoice['_id']}.{token}")
    return "requested", call_id


async def sweep_payment_recovery_calls(*, client, workspace_id, database=None, clock=db.utc_now, limit=50):
    database = database if database is not None else db.get_database()
    result = {"requested": 0, "skipped": 0, "unconfirmed": 0}
    for _ in range(limit):
        now = clock()
        # Write the next permitted time before the request. Another worker or a process
        # restart must not replay a call with an unknown submission outcome.
        invoice = await database.invoices.find_one_and_update(
            {"organizationId": workspace_id, **_eligible(now)}, {"$set": {
                "paymentCall.lastAttemptAt": now, "paymentCall.nextAt": now + REPEAT_AFTER,
                "paymentCall.lastStatus": "unconfirmed",
            }, "$unset": {"paymentCall.lastCallId": "", "paymentCall.mediaTokenHash": ""}},
            sort=[("paymentCall.nextAt", 1), ("dueDate", 1), ("_id", 1)],
            return_document=ReturnDocument.AFTER,
        )
        if not invoice:
            break
        try:
            status, call_id = await _dial(database, invoice, client, now)
        except Exception as exc:
            logger.warning("Payment recovery call could not be confirmed (%s)", type(exc).__name__)
            result["unconfirmed"] += 1
            continue
        result[status] += 1
        update = {"paymentCall.lastStatus": status}
        if call_id:
            update.update({"paymentCall.lastCallId": call_id, "paymentCall.nextAt": clock() + REPEAT_AFTER})
        await database.invoices.update_one({
            "_id": invoice["_id"], "organizationId": invoice["organizationId"], "paymentCall.lastAttemptAt": now,
        }, {"$set": update})
    return result


def create_payment_recovery_calls_runner():
    from app.runners import IntervalRunner

    if not settings.payment_recovery_calls_enabled:
        return None
    try:
        media_url = urlsplit(settings.voicelink_payment_media_url)
    except ValueError:
        logger.warning("Payment recovery calls disabled because the VoiceLink media URL is invalid")
        return None
    if not (settings.payment_recovery_openai_api_key and settings.voicelink_api_token
            and settings.voicelink_payment_did and ObjectId.is_valid(settings.payment_recovery_workspace_id)
            and media_url.scheme == "wss" and media_url.hostname
            and media_url.path == "/api/v1/payment-recovery-calls/media"
            and not (media_url.username or media_url.password or media_url.query or media_url.fragment)):
        logger.warning("Payment recovery calls disabled because VoiceLink, voice model, or workspace settings are incomplete")
        return None
    client = VoiceLinkClient(token=settings.voicelink_api_token, did=settings.voicelink_payment_did,
                            media_url=settings.voicelink_payment_media_url)
    workspace_id = ObjectId(settings.payment_recovery_workspace_id)
    return IntervalRunner(
        name="payment_recovery_calls", interval_seconds=60,
        tick=lambda: sweep_payment_recovery_calls(client=client, workspace_id=workspace_id),
    )
