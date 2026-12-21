"""
AI credit top-ups: a customer buys a pack, pays on a Razorpay payment link, and the credits land
once - only after the payment is verified with Razorpay.

WHOSE MONEY. These are collected on VISTAAR's Razorpay account (VISTAAR_RAZORPAY_*), not the
workspace's own. A workspace's Razorpay connection collects ITS customers' invoices
(razorpay_service.py) and is never touched here; the two never share a key, a collection or a
webhook. That separation is the point of a separate module rather than a flag on invoices.

THE ONE RULE: NOTHING IS TRUSTED THAT RAZORPAY HAS NOT CONFIRMED.
  - The payer's redirect back to the app only asks the server to check (`sync_order`).
  - A webhook is authenticated by HMAC, then also only asks the server to check.
  - "Check" means fetching the link, then the payment, with Vistaar's own key, and requiring a
    captured payment of exactly the pack price in INR against this order's link.

EXACTLY ONCE. Every balance change is a ledger row with an idempotency key - `topup:<order>`,
`refund:<refund id>`, `dispute:<dispute id>` - so the webhook, the redirect and the reconciler can
all race on the same payment and the credits move once (ai_billing._ledger_mutation).

PRICES ARE THE SERVER'S. The order snapshots the pack's credits and price when it is created; a
pack edited afterwards changes nothing about an order already paid for.

REFUNDS take back credits in proportion to the amount refunded (rounded down - a part refund
never takes more than it paid for), and a full refund takes back the whole pack. CHARGEBACKS take
back the disputed share when the dispute opens and return it if Vistaar wins. Credits already
spent stay spent: the purchased bucket may go negative, and the next top-up pays that back first.
"""
from __future__ import annotations

import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app import ai_billing, db
from app import razorpay_client as rzp
from app.ai_billing_config import find_pack, load_config
from app.config import settings

logger = logging.getLogger(__name__)

ORDERS = "ai_credit_orders"
WEBHOOK_EVENTS = "ai_credit_webhook_events"
PURPOSE = "vistaar_ai_credits"
REFERENCE_PREFIX = "aic_"

CREATING, PENDING, PAID, EXPIRED, CANCELLED, FAILED = "creating", "pending", "paid", "expired", "cancelled", "failed"
OPEN_STATES = (CREATING, PENDING)

LINK_LIFETIME = timedelta(days=2)
REFUND_WATCH = timedelta(days=45)
LATE_CAPTURE_WATCH = timedelta(days=7)
MAX_OPEN_ORDERS_PER_HOUR = 5


def _database(database=None):
    return database if database is not None else db.get_database()


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _base_url_override() -> tuple[bool, str | None]:
    """
    (usable, url). An override of Razorpay's address is for the local preview's mock only: a
    loopback address, and never in production. Anything else disables top-ups rather than send
    Vistaar's Razorpay secret somewhere unexpected.
    """
    from urllib.parse import urlparse

    url = (settings.vistaar_razorpay_api_base_url or "").strip()
    if not url:
        return True, None
    parsed = urlparse(url)
    loopback = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if settings.node_env == "production" or not loopback or parsed.scheme not in ("http", "https"):
        logger.error("VISTAAR_RAZORPAY_API_BASE_URL is only allowed for a loopback mock outside production; top-ups are off")
        return False, None
    return True, url


def configured() -> bool:
    return bool(settings.vistaar_razorpay_key_id and settings.vistaar_razorpay_key_secret and _base_url_override()[0])


def purchases_enabled() -> bool:
    """May a workspace buy credits right now? Off for the free pilot regardless of the keys."""
    return bool(settings.ai_credit_purchases_enabled) and configured()


def _credentials() -> dict[str, Any]:
    if not configured():
        raise ai_billing.billing_error(503, "AI_TOPUP_NOT_CONFIGURED",
                                       "Buying credits is not available yet. Contact Aiware Os support.")
    return {"key_id": settings.vistaar_razorpay_key_id, "key_secret": settings.vistaar_razorpay_key_secret,
            "base_url": _base_url_override()[1]}


def serialize_order(order: dict[str, Any]) -> dict[str, Any]:
    """What a workspace admin sees. No provider keys; the payment link is theirs to open."""
    return {
        "id": str(order["_id"]),
        "packId": order.get("packId"),
        "label": order.get("label"),
        "credits": int(order.get("credits") or 0),
        "pricePaise": int(order.get("pricePaise") or 0),
        "currency": order.get("currency", "INR"),
        "status": order.get("status"),
        "paymentUrl": order.get("shortUrl") if order.get("status") == PENDING else None,
        "createdAt": order.get("createdAt"),
        "paidAt": order.get("paidAt"),
        "expiresAt": order.get("expiresAt"),
        "refundedPaise": int(order.get("refundedPaise") or 0),
        "creditsReversed": int(order.get("creditsReversed") or 0),
        "disputed": bool(order.get("disputes")),
    }


# ---------------------------------------------------------------------------------------------
# Creating an order
# ---------------------------------------------------------------------------------------------

def _return_url(order_id: ObjectId) -> str | None:
    base = (settings.ai_credits_return_url or "").strip()
    if not base:
        # As documented: the first configured frontend origin's Settings page. The return is
        # only a convenience; credits are added from verified payment evidence either way.
        origin = next((part.strip().rstrip("/") for part in (settings.frontend_origin or "").split(",")
                       if part.strip().startswith(("https://", "http://"))), "")
        if not origin:
            return None
        base = f"{origin}/settings"
    joiner = "&" if "?" in base else "?"
    return f"{base}{joiner}topup={order_id}"


async def create_order(organization_id: ObjectId, *, pack_id: str, actor_id: ObjectId, request_id: str | None = None,
                       client=None, database=None) -> dict[str, Any]:
    if not settings.ai_credit_purchases_enabled:
        # Checked first, before any read or write: with purchases off, no order exists to sync,
        # be paid or be credited, so the dormant payment path cannot add credits.
        raise ai_billing.billing_error(403, "AI_TOPUP_DISABLED",
                                       "Buying AI credits is not available. Connect your own API key to keep using AI.")
    database = _database(database)
    account = await ai_billing.get_account(organization_id, database=database)
    if not ai_billing.is_metered(account):
        raise ai_billing.billing_error(409, "AI_TOPUP_NOT_AVAILABLE",
                                       "This workspace is not on AI credits, so there is nothing to top up.")
    config = await load_config(database=database)
    pack = find_pack(config, pack_id)
    if pack is None or not pack.get("active"):
        raise ai_billing.billing_error(404, "AI_PACK_UNAVAILABLE", "That credit pack is not on sale. Refresh and choose again.")
    credentials = _credentials()

    if request_id:
        # The browser's own retry of the same click: return the order it already made.
        existing = await database[ORDERS].find_one({"organizationId": organization_id, "requestId": request_id})
        if existing:
            return await _ensure_link(existing, credentials, client=client, database=database)

    now = db.utc_now()
    recent = await database[ORDERS].count_documents({
        "organizationId": organization_id, "status": {"$in": list(OPEN_STATES)},
        "createdAt": {"$gte": now - timedelta(hours=1)},
    })
    if recent >= MAX_OPEN_ORDERS_PER_HOUR:
        raise ai_billing.billing_error(429, "AI_TOPUP_TOO_MANY",
                                       "Several payments are already open. Finish or wait for one of those first.")

    order_id = ObjectId()
    order = {
        "_id": order_id, "organizationId": organization_id, "packId": pack["id"], "label": pack["label"],
        "credits": int(pack["credits"]), "pricePaise": int(pack["pricePaise"]), "currency": "INR",
        "configRevision": config.get("revision", 0), "status": CREATING,
        "referenceId": f"{REFERENCE_PREFIX}{order_id}", "createdBy": actor_id, "createdAt": now, "updatedAt": now,
        "nextCheckAt": now + timedelta(minutes=2), "refundedPaise": 0, "creditsReversed": 0, "disputes": [],
    }
    if request_id:
        order["requestId"] = request_id
    try:
        await database[ORDERS].insert_one(order)
    except DuplicateKeyError:
        existing = await database[ORDERS].find_one({"organizationId": organization_id, "requestId": request_id})
        return await _ensure_link(existing, credentials, client=client, database=database)

    from app.audit import create_audit_log

    await create_audit_log(organization_id=organization_id, event_type="AI_CREDITS_ORDER_CREATED", actor_id=actor_id,
                           metadata={"orderId": str(order_id), "packId": pack["id"], "credits": int(pack["credits"]),
                                     "pricePaise": int(pack["pricePaise"])})
    return await _ensure_link(order, credentials, client=client, database=database)


async def _ensure_link(order: dict[str, Any], credentials: dict[str, Any], *, client=None, database=None) -> dict[str, Any]:
    """Give a `creating` order its payment link: adopt one Razorpay already has, or create it."""
    database = _database(database)
    if order.get("status") != CREATING:
        return order
    link = await _find_link_by_reference(order, credentials, client=client)
    if link is None:
        expires = db.utc_now() + LINK_LIFETIME
        try:
            link = await rzp.create_payment_link(
                key_id=credentials["key_id"], key_secret=credentials["key_secret"], base_url=credentials["base_url"],
                amount_paise=int(order["pricePaise"]), description=f"Aiware Os AI credits - {order['label']}",
                reference_id=order["referenceId"],
                notes={"purpose": PURPOSE, "orderId": str(order["_id"]), "organizationId": str(order["organizationId"])},
                expire_by=expires, callback_url=_return_url(order["_id"]), client=client,
            )
        except rzp.RazorpayError as failure:
            if failure.retryable:
                # Razorpay may or may not have made it. The reference id is unique there, so the
                # next attempt (the browser's retry or the reconciler) adopts it rather than
                # making a second link.
                raise ai_billing.billing_error(503, "AI_TOPUP_PROVIDER_UNAVAILABLE",
                                               "Razorpay is not answering right now. Try again in a minute.") from None
            await database[ORDERS].update_one({"_id": order["_id"], "status": CREATING},
                                              {"$set": {"status": FAILED, "lastError": failure.code,
                                                        "nextCheckAt": None, "updatedAt": db.utc_now()}})
            raise ai_billing.billing_error(502, "AI_TOPUP_FAILED",
                                           "The payment could not be set up. Nothing was charged. Contact Aiware Os support.") from None
    return await _adopt_link(order, link, database=database)


async def _find_link_by_reference(order, credentials, *, client=None) -> dict[str, Any] | None:
    try:
        found = await rzp.list_payment_links(key_id=credentials["key_id"], key_secret=credentials["key_secret"],
                                             base_url=credentials["base_url"], reference_id=order["referenceId"],
                                             client=client)
    except rzp.RazorpayError as failure:
        if failure.retryable:
            raise ai_billing.billing_error(503, "AI_TOPUP_PROVIDER_UNAVAILABLE",
                                           "Razorpay is not answering right now. Try again in a minute.") from None
        raise
    for link in found.get("payment_links") or found.get("items") or []:
        if isinstance(link, dict) and link.get("reference_id") == order["referenceId"]:
            return link
    return None


async def _adopt_link(order, link, *, database) -> dict[str, Any]:
    expire_by = link.get("expire_by")
    updated = await database[ORDERS].find_one_and_update(
        {"_id": order["_id"], "status": CREATING},
        {"$set": {"status": PENDING, "providerLinkId": link.get("id"), "shortUrl": link.get("short_url"),
                  "expiresAt": datetime.fromtimestamp(int(expire_by), tz=timezone.utc) if expire_by else None,
                  "updatedAt": db.utc_now(), "nextCheckAt": db.utc_now() + timedelta(minutes=2)}},
        return_document=ReturnDocument.AFTER,
    )
    return updated or await database[ORDERS].find_one({"_id": order["_id"]})


# ---------------------------------------------------------------------------------------------
# Verifying and applying
# ---------------------------------------------------------------------------------------------

def _verified_capture(order: dict[str, Any], payment: dict[str, Any]) -> bool:
    notes = payment.get("notes") if isinstance(payment.get("notes"), dict) else {}
    return (
        payment.get("status") == "captured"
        and int(payment.get("amount") or 0) == int(order["pricePaise"])
        and str(payment.get("currency") or "").upper() == "INR"
        # Razorpay copies the link's notes onto its payments. When they are present they must
        # name this order; a payment for some other order is never credited here.
        and (not notes.get("orderId") or notes.get("orderId") == str(order["_id"]))
    )


async def sync_order(order: dict[str, Any], *, client=None, database=None) -> dict[str, Any]:
    """Ask Razorpay what happened to this order and apply it. Safe to run any number of times."""
    database = _database(database)
    credentials = _credentials()
    if order.get("status") == CREATING:
        order = await _ensure_link(order, credentials, client=client, database=database)
        if order.get("status") == CREATING:
            return order
    if order.get("status") == FAILED or not order.get("providerLinkId"):
        return order

    link = await rzp.fetch_payment_link(key_id=credentials["key_id"], key_secret=credentials["key_secret"],
                                        base_url=credentials["base_url"], link_id=order["providerLinkId"], client=client)
    if link.get("reference_id") not in (None, order["referenceId"]):
        logger.error("AI credit order %s: link reference mismatch; nothing applied", order["_id"])
        return order

    payment_id = order.get("providerPaymentId")
    if not payment_id:
        for entry in link.get("payments") or []:
            if not isinstance(entry, dict) or entry.get("status") != "captured":
                continue
            payment = await rzp.fetch_payment(key_id=credentials["key_id"], key_secret=credentials["key_secret"],
                                              base_url=credentials["base_url"], payment_id=entry.get("payment_id"),
                                              client=client)
            if _verified_capture(order, payment):
                order = await _mark_paid(order, payment, database=database)
                payment_id = payment["id"]
                break

    if payment_id:
        payment = await rzp.fetch_payment(key_id=credentials["key_id"], key_secret=credentials["key_secret"],
                                          base_url=credentials["base_url"], payment_id=payment_id, client=client)
        if _verified_capture(order, payment) or payment.get("status") == "refunded":
            order = await _apply_refunds(order, credentials, client=client, database=database)
        return await _schedule(order, database=database)

    state = str(link.get("status") or "")
    if state in ("expired", "cancelled") and order.get("status") == PENDING:
        order = await database[ORDERS].find_one_and_update(
            {"_id": order["_id"], "status": PENDING},
            {"$set": {"status": EXPIRED if state == "expired" else CANCELLED, "updatedAt": db.utc_now()}},
            return_document=ReturnDocument.AFTER) or order
    return await _schedule(order, database=database)


async def _mark_paid(order, payment, *, database) -> dict[str, Any]:
    # Credits first, keyed by the order: if this crashes before the status write, the next sync
    # replays the ledger key (no second credit) and then writes the status.
    await ai_billing.apply_purchase(order["organizationId"], order_id=order["_id"], credits=int(order["credits"]),
                                    payment_id=payment["id"], database=database)
    now = db.utc_now()
    updated = await database[ORDERS].find_one_and_update(
        {"_id": order["_id"], "status": {"$ne": PAID}},
        {"$set": {"status": PAID, "providerPaymentId": payment["id"], "paidAt": now, "creditedAt": now,
                  "paymentMethod": payment.get("method"), "updatedAt": now}},
        return_document=ReturnDocument.AFTER)
    if updated is not None:
        from app.audit import create_audit_log

        await create_audit_log(organization_id=order["organizationId"], event_type="AI_CREDITS_PURCHASED",
                               metadata={"orderId": str(order["_id"]), "credits": int(order["credits"]),
                                         "pricePaise": int(order["pricePaise"])})
        return updated
    return await database[ORDERS].find_one({"_id": order["_id"]})


def _credits_for(order, cumulative_paise: int) -> int:
    price, credits = int(order["pricePaise"]), int(order["credits"])
    if cumulative_paise >= price:
        return credits
    return credits * cumulative_paise // price


async def _apply_refunds(order, credentials, *, client=None, database) -> dict[str, Any]:
    """
    One ledger row per processed refund, in Razorpay's order, each worth the change in the
    proportional total. Deterministic from the refund list, so concurrent syncs agree and the
    per-refund keys make each apply once.
    """
    try:
        listed = await rzp._request(method="GET", path=f"payments/{order['providerPaymentId']}/refunds",  # noqa: SLF001
                                    key_id=credentials["key_id"], key_secret=credentials["key_secret"],
                                    base_url=credentials["base_url"], client=client)
    except rzp.RazorpayError as failure:
        logger.warning("AI credit order %s: refunds unreadable (%s)", order["_id"], failure.code)
        return order
    refunds = sorted((item for item in listed.get("items") or [] if isinstance(item, dict)
                      and item.get("status") == "processed"), key=lambda item: (item.get("created_at") or 0, item.get("id")))
    cumulative, reversed_so_far = 0, 0
    for refund in refunds:
        cumulative += int(refund.get("amount") or 0)
        target = _credits_for(order, cumulative)
        delta = target - reversed_so_far
        reversed_so_far = target
        if delta > 0:
            await ai_billing.reverse_purchase(order["organizationId"], key=f"refund:{refund['id']}", kind="refund",
                                              credits=delta, order_id=order["_id"],
                                              note=f"Refund of {int(refund.get('amount') or 0)} paise", database=database)
    if cumulative > int(order.get("refundedPaise") or 0):
        order = await database[ORDERS].find_one_and_update(
            {"_id": order["_id"]},
            {"$max": {"refundedPaise": cumulative, "creditsReversedForRefunds": reversed_so_far},
             "$set": {"updatedAt": db.utc_now()}},
            return_document=ReturnDocument.AFTER) or order
        await _refresh_reversed(order, database=database)
    return await database[ORDERS].find_one({"_id": order["_id"]}) or order


async def _refresh_reversed(order, *, database) -> None:
    """The order's net credits taken back, read from the ledger so it can never drift from it."""
    rows = database[ai_billing.LEDGER].find({"organizationId": order["organizationId"], "orderId": order["_id"],
                                             "type": {"$in": ["refund", "dispute", "dispute_won"]}, "status": "applied"})
    net = 0
    async for row in rows:
        net -= int(row.get("credits") or 0)
    await database[ORDERS].update_one({"_id": order["_id"]}, {"$set": {"creditsReversed": max(net, 0)}})


async def _schedule(order, *, database) -> dict[str, Any]:
    """When the reconciler should look at this order again, if ever."""
    now = db.utc_now()
    status = order.get("status")
    if status in OPEN_STATES:
        expires = _utc(order.get("expiresAt"))
        next_check = now + (timedelta(minutes=5) if not expires or expires > now else timedelta(minutes=30))
    elif status == PAID and (_utc(order.get("paidAt")) or now) + REFUND_WATCH > now:
        next_check = now + timedelta(days=1)
    elif status in (EXPIRED, CANCELLED) and (_utc(order.get("createdAt")) or now) + LATE_CAPTURE_WATCH > now:
        next_check = now + timedelta(days=1)
    else:
        next_check = None
    await database[ORDERS].update_one({"_id": order["_id"]}, {"$set": {"nextCheckAt": next_check}})
    order["nextCheckAt"] = next_check
    return order


# ---------------------------------------------------------------------------------------------
# Chargebacks
# ---------------------------------------------------------------------------------------------

async def apply_dispute(order: dict[str, Any], dispute_id: str, *, client=None, database=None) -> dict[str, Any]:
    database = _database(database)
    credentials = _credentials()
    dispute = await rzp.fetch_dispute(key_id=credentials["key_id"], key_secret=credentials["key_secret"],
                                      base_url=credentials["base_url"], dispute_id=dispute_id, client=client)
    if dispute.get("payment_id") != order.get("providerPaymentId"):
        logger.error("AI credit order %s: dispute names another payment; ignored", order["_id"])
        return order
    status = str(dispute.get("status") or "")
    credits = _credits_for(order, int(dispute.get("amount") or 0))
    if credits > 0:
        await ai_billing.reverse_purchase(order["organizationId"], key=f"dispute:{dispute_id}", kind="dispute",
                                          credits=credits, order_id=order["_id"], note="Chargeback opened",
                                          database=database)
        if status == "won":
            await ai_billing.restore_purchase(order["organizationId"], key=f"dispute_won:{dispute_id}", credits=credits,
                                              order_id=order["_id"], note="Chargeback won", database=database)
    await database[ORDERS].update_one(
        {"_id": order["_id"]},
        {"$pull": {"disputes": {"id": dispute_id}}, "$set": {"updatedAt": db.utc_now()}})
    await database[ORDERS].update_one(
        {"_id": order["_id"]},
        {"$push": {"disputes": {"id": dispute_id, "status": status, "credits": credits, "checkedAt": db.utc_now()}}})
    await _refresh_reversed(order, database=database)
    return await database[ORDERS].find_one({"_id": order["_id"]}) or order


# ---------------------------------------------------------------------------------------------
# Webhook
# ---------------------------------------------------------------------------------------------

def _entity(payload: dict[str, Any], name: str) -> dict[str, Any]:
    value = ((payload.get("payload") or {}).get(name) or {}).get("entity")
    return value if isinstance(value, dict) else {}


async def _order_for_event(payload: dict[str, Any], database) -> dict[str, Any] | None:
    link = _entity(payload, "payment_link")
    payment = _entity(payload, "payment")
    dispute = _entity(payload, "dispute")
    refund = _entity(payload, "refund")
    reference = str(link.get("reference_id") or "")
    if reference.startswith(REFERENCE_PREFIX) and ObjectId.is_valid(reference[len(REFERENCE_PREFIX):]):
        return await database[ORDERS].find_one({"_id": ObjectId(reference[len(REFERENCE_PREFIX):])})
    notes = payment.get("notes") if isinstance(payment.get("notes"), dict) else {}
    if notes.get("purpose") == PURPOSE and ObjectId.is_valid(str(notes.get("orderId") or "")):
        return await database[ORDERS].find_one({"_id": ObjectId(notes["orderId"])})
    payment_id = payment.get("id") or dispute.get("payment_id") or refund.get("payment_id")
    if payment_id:
        return await database[ORDERS].find_one({"providerPaymentId": payment_id})
    if link.get("id"):
        return await database[ORDERS].find_one({"providerLinkId": link["id"]})
    return None


async def handle_webhook(*, raw: bytes, signature: str | None, event_id: str | None, client=None,
                         database=None) -> dict[str, Any]:
    from app.razorpay_webhook import verify_signature

    database = _database(database)
    secret = settings.vistaar_razorpay_webhook_secret
    if not secret:
        raise ai_billing.billing_error(503, "WEBHOOK_NOT_CONFIGURED", "Webhook verification is not configured.")
    if len(raw) > 512 * 1024:
        raise ai_billing.billing_error(413, "WEBHOOK_TOO_LARGE", "Webhook payload is too large.")
    if not verify_signature(raw, signature, secret):
        raise ai_billing.billing_error(401, "WEBHOOK_SIGNATURE_INVALID", "Invalid webhook signature.")
    import json

    try:
        payload = json.loads(raw)
    except ValueError:
        raise ai_billing.billing_error(400, "WEBHOOK_INVALID", "Webhook body is not JSON.") from None
    if not isinstance(payload, dict):
        raise ai_billing.billing_error(400, "WEBHOOK_INVALID", "Webhook body is not an object.")

    event = str(payload.get("event") or "")
    if event_id:
        try:
            await database[WEBHOOK_EVENTS].insert_one({"_id": event_id[:120], "event": event, "receivedAt": db.utc_now()})
        except DuplicateKeyError:
            return {"handled": False, "duplicate": True}

    try:
        order = await _order_for_event(payload, database)
        if order is None:
            # Vistaar's account also receives events that are not top-ups. Acknowledge them.
            return {"handled": False}
        if event.startswith("payment.dispute."):
            dispute_id = _entity(payload, "dispute").get("id")
            if dispute_id and order.get("providerPaymentId"):
                await apply_dispute(order, dispute_id, client=client, database=database)
        else:
            await sync_order(order, client=client, database=database)
        return {"handled": True}
    except Exception:
        # Forget the event so Razorpay's retry processes it again. The reconciler would also find
        # a payment or refund on its own; a dispute it would not.
        if event_id:
            await database[WEBHOOK_EVENTS].delete_one({"_id": event_id[:120]})
        raise


# ---------------------------------------------------------------------------------------------
# Reconciliation
# ---------------------------------------------------------------------------------------------

async def reconcile_orders(*, database=None, client=None, limit: int = 50) -> dict[str, int]:
    """
    The safety net for a webhook that never came: leased, bounded, and only ever calls
    `sync_order`, so it applies nothing a payer's redirect or a webhook would not.
    """
    database = _database(database)
    result = {"checked": 0, "paid": 0, "errors": 0}
    if not configured():
        return result
    for _ in range(min(max(limit, 0), 100)):
        now, lease = db.utc_now(), secrets.token_hex(16)
        row = await database[ORDERS].find_one_and_update(
            {"nextCheckAt": {"$ne": None, "$lte": now},
             "$or": [{"leaseUntil": None}, {"leaseUntil": {"$lte": now}}]},
            {"$set": {"leaseToken": lease, "leaseUntil": now + timedelta(minutes=5),
                      "nextCheckAt": now + timedelta(minutes=10)}},
            sort=[("nextCheckAt", 1)], return_document=ReturnDocument.AFTER)
        if not row:
            break
        result["checked"] += 1
        was_paid = row.get("status") == PAID
        try:
            synced = await sync_order(row, client=client, database=database)
            if synced.get("status") == PAID and not was_paid:
                result["paid"] += 1
        except Exception as exc:  # noqa: BLE001 - one order's failure must not stop the sweep
            result["errors"] += 1
            await database[ORDERS].update_one({"_id": row["_id"]},
                                              {"$set": {"lastError": getattr(exc, "code", type(exc).__name__)}})
            logger.warning("AI credit reconciliation failed (%s)", type(exc).__name__)
        finally:
            await database[ORDERS].update_one({"_id": row["_id"], "leaseToken": lease},
                                              {"$unset": {"leaseUntil": "", "leaseToken": ""}})
    return result


def create_ai_credit_reconciliation_runner():
    from app.runners import IntervalRunner

    return IntervalRunner(name="ai_credit_reconciliation", tick=reconcile_orders, interval_seconds=300)


async def ensure_indexes(database=None) -> None:
    database = _database(database)
    await database[ORDERS].create_index([("organizationId", 1), ("createdAt", -1)], name="ai_orders_org_recent")
    await database[ORDERS].create_index([("organizationId", 1), ("requestId", 1)], unique=True,
                                        partialFilterExpression={"requestId": {"$type": "string"}},
                                        name="ai_orders_request")
    await database[ORDERS].create_index([("referenceId", 1)], unique=True, name="ai_orders_reference")
    await database[ORDERS].create_index([("providerPaymentId", 1)], sparse=True, name="ai_orders_payment")
    await database[ORDERS].create_index([("providerLinkId", 1)], sparse=True, name="ai_orders_link")
    await database[ORDERS].create_index([("nextCheckAt", 1)], name="ai_orders_due")
    await database[WEBHOOK_EVENTS].create_index([("receivedAt", 1)], expireAfterSeconds=60 * 60 * 24 * 30,
                                                name="ai_webhook_events_ttl")
