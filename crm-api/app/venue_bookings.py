"""Venue holds, customer quotes and staff approval against the invoice ledger."""

from datetime import date, datetime, time, timedelta, timezone
from hashlib import sha256
import secrets
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from bson import ObjectId
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from app import db, razorpay_service
from app.features import workspace_feature_enabled
from app.encryption import decrypt_string, encrypt_string
from app.payment_links_repository import LINKS
from app.payments_repository import sum_payments_for_invoice
from app.saas import atomic, error
from app.saas_subscription import utc
from app.serialization import serialize_date

QUOTE_TOKEN = "wam-crm-ai:v1:venueBooking.quote.shareToken"
CHECKOUT_GRACE = timedelta(minutes=2)
ISSUED = ("issued", "sent", "paid")


def zone_for(org: dict) -> ZoneInfo:
    try:
        return ZoneInfo((org.get("businessProfile") or {}).get("timezone") or "Asia/Kolkata")
    except ZoneInfoNotFoundError:
        return ZoneInfo("Asia/Kolkata")


def local_time(value: datetime, zone: ZoneInfo) -> datetime:
    if value.tzinfo is not None:
        raise error(400, "INVALID_EVENT_TIME", "Use the workspace's local date and time.")
    first, second = [value.replace(tzinfo=zone, fold=fold) for fold in (0, 1)]
    if first.utcoffset() != second.utcoffset():
        raise error(400, "INVALID_EVENT_TIME", "Choose a time outside the daylight-saving clock change.")
    try:
        return first.astimezone(timezone.utc)
    except OverflowError:
        raise error(400, "INVALID_EVENT_TIME", "Choose a valid date and time.") from None


def event_window(day: date, days: int, zone: ZoneInfo):
    try:
        return (datetime.combine(day, time.min, zone).astimezone(timezone.utc),
                datetime.combine(day + timedelta(days=days), time.min, zone).astimezone(timezone.utc))
    except (OverflowError, ValueError):
        raise error(400, "INVALID_CALENDAR_DATE", "Choose a valid calendar date.") from None


def digest(token: str) -> str:
    return sha256(token.encode()).hexdigest()


async def ensure_indexes():
    database = db.get_database()
    await database.venue_halls.create_index([("organizationId", 1), ("normalizedName", 1)], unique=True)
    await database.venue_bookings.create_index([("organizationId", 1), ("startAt", 1)])
    await database.venue_bookings.create_index([("organizationId", 1), ("hallId", 1), ("endAt", 1)])
    await database.venue_bookings.create_index([("organizationId", 1), ("requestId", 1)], unique=True)
    await database.venue_bookings.create_index("quote.tokenHash", unique=True, sparse=True)
    await database.venue_bookings.create_index(
        [("organizationId", 1), ("quote.invoiceId", 1)], unique=True,
        partialFilterExpression={"quote.invoiceId": {"$type": "objectId"}})


async def create_hall(org_id, name: str) -> dict:
    row = {"_id": ObjectId(), "organizationId": org_id, "name": name, "normalizedName": name.casefold()}
    try:
        await db.get_database().venue_halls.insert_one(row)
    except DuplicateKeyError:
        raise error(409, "HALL_ALREADY_EXISTS", "A hall with that name already exists.") from None
    return hall_data(row)


def hall_data(row):
    return {"id": str(row["_id"]), "name": row["name"]}


async def lock_hall(database, scope, hall_id, session):
    # All changes that can reserve a slot write the same document inside the transaction.
    hall = await database.venue_halls.find_one_and_update(
        {**scope, "_id": hall_id}, {"$inc": {"revision": 1}}, session=session, return_document=True)
    if not hall:
        raise error(404, "HALL_NOT_FOUND", "Hall not found.")
    return hall


async def deposit(database, row, session=None):
    quote = row.get("quote")
    if not quote:
        return None, 0, None
    scope = {"organizationId": row["organizationId"], "invoiceId": quote["invoiceId"]}
    invoice = await database.invoices.find_one(
        {"organizationId": row["organizationId"], "_id": quote["invoiceId"], "deletedAt": None},
        session=session)
    test_links = await database[LINKS].distinct("providerLinkId", {**scope, "isLive": False}, session=session)
    paid = await sum_payments_for_invoice(
        organization_id=row["organizationId"], invoice_id=quote["invoiceId"],
        db_override=database, session=session, exclude_provider_link_ids=tuple(test_links))
    link = await database[LINKS].find_one({**scope, "$or": [
        {"activeInvoiceId": quote["invoiceId"]}, {"idempotencyKey": checkout_key(row)},
    ]}, sort=[("activeInvoiceId", -1)], session=session)
    if link and link["state"] == "paid" and link.get("providerLinkId"):
        refunded = await database.payments.find_one(
            {**scope, "providerLinkId": link["providerLinkId"], "voidedAt": {"$type": "date"}},
            {"_id": 1}, session=session)
        if refunded:
            link = {**link, "state": "voided"}
    return invoice, paid, link


def checkout_key(row):
    return f"venue-deposit:{row['_id']}"


def settling(row, link, now):
    if link and link["state"] in ("creating", "unknown", "created", "paid"):
        return True
    started = row.get("checkoutStartedAt")
    return bool(started and utc(started) + CHECKOUT_GRACE > now)


def effective_state(row, paid, link, now):
    if row["status"] != "held" or utc(row["holdUntil"]) > now:
        return row["status"]
    return "awaiting_review" if paid > 0 or settling(row, link, now) else "expired"


async def ensure_slot(database, scope, hall_id, start, end, now, session, exclude=None):
    query = {**scope, "hallId": hall_id, "status": {"$in": ["held", "confirmed"]},
             "startAt": {"$lt": end}, "endAt": {"$gt": start}}
    if exclude:
        query["_id"] = {"$ne": exclude}
    async for row in database.venue_bookings.find(query, session=session):
        if row["status"] == "confirmed" or utc(row["holdUntil"]) > now:
            raise error(409, "SLOT_UNAVAILABLE", "That hall already has a booking or hold during this time.")
        _, paid, link = await deposit(database, row, session)
        if effective_state(row, paid, link, now) != "expired":
            raise error(409, "SLOT_UNAVAILABLE", "A deposit for that slot still needs review.")


async def create_hold(auth, *, hall_id, conversation_id, start, end, hours, request_id):
    database = db.get_database()
    scope = {"organizationId": auth.organization_id}
    if end <= start or end - start > timedelta(days=7):
        raise error(400, "INVALID_EVENT_TIME", "Choose an end after the start and a duration of at most seven days.")
    row = {**scope, "hallId": hall_id, "conversationId": conversation_id, "startAt": start, "endAt": end}

    async def save(session):
        hall = await lock_hall(database, scope, hall_id, session)
        now = db.utc_now()
        existing = await database.venue_bookings.find_one({**scope, "requestId": request_id}, session=session)
        if existing:
            if any(existing[key] != value for key, value in row.items()
                   if key not in ("startAt", "endAt")) or any(
                       utc(existing[key]) != row[key] for key in ("startAt", "endAt")
                   ) or existing["holdHours"] != hours:
                raise error(409, "HOLD_REQUEST_CONFLICT", "This request already created a different hold.")
            return existing
        if start <= now:
            raise error(400, "INVALID_EVENT_TIME", "Choose a start in the future.")
        lead = await database.conversations.find_one(
            {**scope, "_id": conversation_id, "kind": {"$ne": "owner_assistant"}, "deletedAt": None},
            {"contactId": 1, "displayName": 1}, session=session)
        if not lead or not lead.get("contactId"):
            raise error(404, "LEAD_NOT_FOUND", "Lead not found.")
        await ensure_slot(database, scope, hall_id, start, end, now, session)
        booking = {**row, "_id": ObjectId(), "requestId": request_id, "contactId": lead["contactId"],
                   "hallName": hall["name"], "leadName": lead.get("displayName"), "status": "held",
                   "holdHours": hours, "holdUntil": min(start, now + timedelta(hours=hours)),
                   "createdAt": now, "createdBy": auth.user_id}
        await database.venue_bookings.insert_one(booking, session=session)
        return booking

    try:
        return await atomic(save)
    except DuplicateKeyError:
        # Different halls can see the same new request in parallel. Reload instead of double booking.
        return await atomic(save)


async def lock_booking(database, scope, booking_id, session) -> dict:
    row = await database.venue_bookings.find_one({**scope, "_id": booking_id}, session=session)
    if not row:
        raise error(404, "BOOKING_NOT_FOUND", "Booking not found.")
    await lock_hall(database, scope, row["hallId"], session)
    return row


def open_hold(row, now):
    return row["status"] == "held" and utc(row["holdUntil"]) > now


async def issue_quote(auth, booking_id, *, invoice_id, title, details, terms, total):
    database = db.get_database()
    scope = {"organizationId": auth.organization_id}
    token = secrets.token_urlsafe(32)

    async def save(session):
        row = await lock_booking(database, scope, booking_id, session)
        now = db.utc_now()
        if not open_hold(row, now):
            raise error(409, "HOLD_NOT_OPEN", "Create an active hold before publishing a quote.")
        existing = row.get("quote")
        values = {"invoiceId": invoice_id, "title": title, "details": details, "terms": terms, "totalPaise": total}
        if existing:
            if all(existing[key] == value for key, value in values.items()):
                return row
            raise error(409, "QUOTE_ALREADY_PUBLISHED", "This hold already has a customer quote.")
        invoice = await database.invoices.find_one(
            {**scope, "_id": invoice_id, "conversationId": row["conversationId"],
             "contactId": row["contactId"], "deletedAt": None, "status": {"$in": list(ISSUED)},
             "recurringTemplateId": None},
            session=session)
        if not invoice:
            raise error(400, "INVALID_DEPOSIT_INVOICE", "Choose an issued deposit invoice for this lead.")
        deposit_due = invoice["totalPaise"]
        if not 0 < deposit_due <= total:
            raise error(400, "INVALID_DEPOSIT_AMOUNT", "The deposit must be positive and no more than the quote total.")
        quote = {**values, "tokenHash": digest(token), "encryptedToken": encrypt_string(token, QUOTE_TOKEN),
                 "depositPaise": deposit_due, "acceptedAt": None, "createdAt": now, "createdBy": auth.user_id}
        if not quote["encryptedToken"]:
            raise error(503, "QUOTE_UNAVAILABLE", "Quote links are temporarily unavailable.")
        await database.venue_bookings.update_one({**scope, "_id": booking_id}, {"$set": {"quote": quote}}, session=session)
        return {**row, "quote": quote}

    try:
        return await atomic(save)
    except DuplicateKeyError:
        raise error(409, "DEPOSIT_ALREADY_LINKED", "This deposit invoice belongs to another quote.") from None


def invoice_matches(row, invoice):
    return bool(invoice and invoice.get("status") in ISSUED
                and invoice.get("totalPaise") == row["quote"]["depositPaise"]
                and invoice.get("conversationId") == row["conversationId"]
                and invoice.get("contactId") == row["contactId"])


async def change_booking(auth, booking_id, action):
    database = db.get_database()
    scope = {"organizationId": auth.organization_id}

    async def save(session):
        row = await lock_booking(database, scope, booking_id, session)
        now = db.utc_now()
        resulting = "confirmed" if action == "confirm" else "released"
        if row["status"] == resulting:
            return row
        if row["status"] != "held":
            raise error(409, "BOOKING_CHANGED", "This booking is no longer a hold.")
        if row.get("quote"):
            # Re-read the invoice and ledger within the same transaction as staff approval.
            await database.invoices.update_one(
                {**scope, "_id": row["quote"]["invoiceId"]},
                {"$inc": {"venueApprovalRevision": 1}}, session=session)
        invoice, paid, link = await deposit(database, row, session)
        if action == "confirm":
            quote = row.get("quote")
            if not quote or not quote.get("acceptedAt"):
                raise error(409, "QUOTE_NOT_ACCEPTED", "The customer must accept the quote first.")
            if not invoice_matches(row, invoice) or paid < quote["depositPaise"]:
                raise error(409, "DEPOSIT_UNPAID", "Record the full deposit on the linked invoice first.")
            if link and link["state"] in ("creating", "unknown", "created"):
                raise error(409, "DEPOSIT_LINK_OPEN", "Reconcile or cancel the open payment link in Billing before confirming.")
            if utc(row["endAt"]) <= now:
                raise error(409, "EVENT_FINISHED", "The event window has ended.")
            await ensure_slot(database, scope, row["hallId"], utc(row["startAt"]), utc(row["endAt"]),
                              now, session, exclude=booking_id)
        elif paid > 0 or settling(row, link, now):
            raise error(409, "DEPOSIT_NEEDS_REVIEW", "Settle or cancel the payment link and resolve any deposit in Billing before releasing the hold.")
        changes = {"status": resulting, f"{resulting}At": now, f"{resulting}By": auth.user_id}
        await database.venue_bookings.update_one({**scope, "_id": booking_id}, {"$set": changes}, session=session)
        return {**row, **changes}

    return await atomic(save)


async def public_lookup(database, token, session=None):
    row = await database.venue_bookings.find_one({"quote.tokenHash": digest(token)}, session=session)
    if row:
        org = await database.organizations.find_one(
            {"_id": row["organizationId"], "status": "active"}, {"name": 1, "businessProfile": 1}, session=session)
        # A workspace whose Quotes feature is locked stops serving its quote pages. A deposit
        # link the customer already opened stays payable at Razorpay, and its webhook and the
        # reconciliation sweep still record the money - neither goes through this lookup.
        if org and await workspace_feature_enabled(row["organizationId"], "quotes", database=database):
            return row, org
    raise error(404, "QUOTE_NOT_FOUND", "This quote is unavailable.")


async def customer_action(token, action):
    database = db.get_database()

    async def change(session):
        row, org = await public_lookup(database, token, session)
        now = db.utc_now()
        if action == "view" or (action == "accept" and row["quote"].get("acceptedAt")):
            return row, org, False
        await lock_hall(database, {"organizationId": row["organizationId"]}, row["hallId"], session)
        if not open_hold(row, now):
            raise error(409, "HOLD_NOT_OPEN", "The hold has ended. Contact the venue for updated availability.")
        if action == "accept":
            await database.venue_bookings.update_one(
                {"_id": row["_id"]}, {"$set": {"quote.acceptedAt": now}}, session=session)
            row["quote"]["acceptedAt"] = now
            return row, org, False
        if not row["quote"].get("acceptedAt"):
            raise error(409, "QUOTE_NOT_ACCEPTED", "Accept the quote before paying the deposit.")
        invoice, paid, link = await deposit(database, row, session)
        if not invoice_matches(row, invoice):
            raise error(409, "DEPOSIT_UNAVAILABLE", "Ask the venue to check the deposit invoice.")
        if paid >= row["quote"]["depositPaise"]:
            return row, org, False
        if link:
            if link.get("idempotencyKey") == checkout_key(row) and link["state"] in ("created", "paid"):
                return row, org, False
            raise error(409, "DEPOSIT_NEEDS_REVIEW", "The venue needs to check the payment link. Try again later.")
        if utc(row["holdUntil"]) - now < timedelta(minutes=20):
            raise error(409, "CHECKOUT_WINDOW_CLOSING", "There is too little time left on the hold to start an online payment. Contact the venue.")
        await database.venue_bookings.update_one(
            {"_id": row["_id"]}, {"$set": {"checkoutStartedAt": now}}, session=session)
        return row, org, True

    if action == "view":
        row, org = await public_lookup(database, token)
        return await booking_data(row, org=org)

    row, org, create_checkout = await atomic(change)
    if create_checkout:
        try:
            await razorpay_service.create_link(
                organization_id=row["organizationId"], invoice_id=row["quote"]["invoiceId"],
                actor_id=row["createdBy"], idempotency_key=checkout_key(row), expire_by=utc(row["holdUntil"]),
                require_live=True)
        except (razorpay_service.api.RazorpayError, HTTPException) as exc:
            if isinstance(exc, HTTPException) and exc.status_code == 409:
                raise error(409, "DEPOSIT_NEEDS_REVIEW", "The venue needs to check the payment link. Try again later.") from None
            raise error(503, "DEPOSIT_UNAVAILABLE", "Online payment is temporarily unavailable. Contact the venue.") from None
    return await booking_data(row, org=org)


async def booking_data(row, *, org=None):
    """Project public fields explicitly. Only authenticated staff receive IDs or the share token."""
    now = db.utc_now()
    invoice, paid, link = await deposit(db.get_database(), row)
    quote = row.get("quote")
    state = effective_state(row, paid, link, now)
    data = {"hallName": row["hallName"], "startAt": serialize_date(row["startAt"]),
            "endAt": serialize_date(row["endAt"]), "holdUntil": serialize_date(row["holdUntil"]),
            "status": state, "quote": None}
    if quote:
        data["quote"] = {key: quote[key] for key in ("title", "details", "terms", "totalPaise", "depositPaise")}
        valid = invoice_matches(row, invoice)
        data["quote"].update({"acceptedAt": serialize_date(quote.get("acceptedAt")),
                              "depositPaidPaise": min(paid, quote["depositPaise"]) if valid else 0})
        if org is None:
            data["quote"].update({"shareToken": decrypt_string(quote["encryptedToken"], QUOTE_TOKEN),
                                  "invoiceNumber": invoice.get("invoiceNumber") if invoice else None,
                                  "linkState": link.get("state") if link else None})
        elif (open_hold(row, now) and quote.get("acceptedAt") and valid and link
              and link.get("idempotencyKey") == checkout_key(row) and link["state"] == "created" and link.get("isLive")
              and isinstance(link.get("expiresAt"), datetime) and utc(link["expiresAt"]) <= utc(row["holdUntil"])
              and paid + link["amountPaise"] == quote["depositPaise"]):
            data["quote"]["paymentUrl"] = link.get("url")
        data["quote"]["paymentPending"] = bool(link and link["state"] == "paid" and paid < quote["depositPaise"])
    if org is not None:
        return {**data, "businessName": org["name"], "timeZone": str(zone_for(org))}
    return {**data, "id": str(row["_id"]), "hallId": str(row["hallId"]),
            "leadName": row.get("leadName"), "conversationId": str(row["conversationId"]),
            "contactId": str(row["contactId"])}
