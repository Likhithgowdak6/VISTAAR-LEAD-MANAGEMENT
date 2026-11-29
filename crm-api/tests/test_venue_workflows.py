from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bson import ObjectId
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import db, venue_bookings as venue
from app.config import settings
from app.deps import AuthContext, authenticate
from app.routers import platform_operations, website_enquiries

NOW = datetime(2026, 11, 28, 10, tzinfo=timezone.utc)


@pytest.fixture
def database(monkeypatch):
    database = AsyncMongoMockClient().venue_test
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(db, "utc_now", lambda: NOW)
    return database


@pytest.mark.asyncio
async def test_hold_replays_and_conflicts_are_scoped_to_a_hall(database):
    await venue.ensure_indexes()
    org, another_org, user, lead, contact = [ObjectId() for _ in range(5)]
    auth = SimpleNamespace(organization_id=org, user_id=user)
    await database.conversations.insert_one({"_id": lead, "organizationId": org, "contactId": contact})
    hall = ObjectId((await venue.create_hall(org, "Grand Hall"))["id"])
    second_hall = ObjectId((await venue.create_hall(org, "Garden Hall"))["id"])
    start = NOW + timedelta(days=10)
    options = {"hall_id": hall, "conversation_id": lead, "start": start, "end": start + timedelta(hours=2),
               "hours": 24, "request_id": str(uuid4())}
    first = await venue.create_hold(auth, **options)
    again = await venue.create_hold(auth, **options)
    assert first["_id"] == again["_id"]
    with pytest.raises(HTTPException) as conflict:
        await venue.create_hold(auth, **{**options, "request_id": str(uuid4())})
    assert conflict.value.detail["error"]["code"] == "SLOT_UNAVAILABLE"
    with pytest.raises(HTTPException) as forbidden:
        await venue.create_hold(SimpleNamespace(organization_id=another_org, user_id=user), **options)
    assert forbidden.value.status_code == 404
    await venue.create_hold(auth, **{**options, "hall_id": second_hall, "request_id": str(uuid4())})
    await venue.create_hold(auth, **{**options, "start": options["end"], "end": start + timedelta(hours=4),
                                     "request_id": str(uuid4())})


@pytest.mark.asyncio
async def test_quote_and_confirm_need_same_lead_actual_deposit_and_closed_checkout(database):
    org, user, lead, contact, hall, booking, invoice = [ObjectId() for _ in range(7)]
    auth = SimpleNamespace(organization_id=org, user_id=user)
    await database.organizations.insert_one({"_id": org, "name": "Venue", "status": "active"})
    await database.venue_halls.insert_one({"_id": hall, "organizationId": org, "name": "Hall"})
    await database.venue_bookings.insert_one({
        "_id": booking, "organizationId": org, "contactId": contact, "conversationId": lead,
        "hallId": hall, "hallName": "Hall", "holdUntil": NOW + timedelta(hours=24),
        "status": "held", "startAt": NOW + timedelta(days=3), "endAt": NOW + timedelta(days=3, hours=3),
    })
    await database.invoices.insert_one({
        "_id": invoice, "organizationId": org, "contactId": contact, "conversationId": ObjectId(),
        "totalPaise": 250000, "status": "issued", "amountPaidPaise": 250000,
    })
    arguments = {"invoice_id": invoice, "title": "Reception", "details": "Hall hire", "terms": "", "total": 500000}
    with pytest.raises(HTTPException) as unrelated:
        await venue.issue_quote(auth, booking, **arguments)
    assert unrelated.value.detail["error"]["code"] == "INVALID_DEPOSIT_INVOICE"
    await database.invoices.update_one({"_id": invoice}, {"$set": {"conversationId": lead}})
    staff_quote = await venue.booking_data(await venue.issue_quote(auth, booking, **arguments))
    token = staff_quote["quote"]["shareToken"]
    with pytest.raises(HTTPException) as unaccepted:
        await venue.change_booking(auth, booking, "confirm")
    assert unaccepted.value.detail["error"]["code"] == "QUOTE_NOT_ACCEPTED"
    customer_quote = await venue.customer_action(token, "accept")
    assert "shareToken" not in customer_quote["quote"] and "contactId" not in customer_quote
    assert customer_quote["quote"]["acceptedAt"] == (await venue.customer_action(token, "accept"))["quote"]["acceptedAt"]
    with pytest.raises(HTTPException) as unpaid:
        await venue.change_booking(auth, booking, "confirm")
    assert unpaid.value.detail["error"]["code"] == "DEPOSIT_UNPAID"

    link_id = ObjectId()
    await database.payment_links.insert_one({
        "_id": link_id, "organizationId": org, "invoiceId": invoice, "state": "paid",
        "providerLinkId": "plink_test", "isLive": False,
    })
    await database.payments.insert_one({
        "organizationId": org, "invoiceId": invoice, "amountPaise": 250000, "providerLinkId": "plink_test",
        "paidAt": NOW, "voidedAt": None,
    })
    with pytest.raises(HTTPException) as sandbox:
        await venue.change_booking(auth, booking, "confirm")
    assert sandbox.value.detail["error"]["code"] == "DEPOSIT_UNPAID"

    await database.payments.insert_one({
        "organizationId": org, "invoiceId": invoice, "amountPaise": 250000, "paidAt": NOW, "voidedAt": None,
    })
    await database.payment_links.update_one(
        {"_id": link_id}, {"$set": {"state": "created", "activeInvoiceId": invoice}})
    with pytest.raises(HTTPException) as open_payment:
        await venue.change_booking(auth, booking, "confirm")
    assert open_payment.value.detail["error"]["code"] == "DEPOSIT_LINK_OPEN"
    await database.payment_links.update_one(
        {"_id": link_id}, {"$set": {"state": "cancelled"}, "$unset": {"activeInvoiceId": ""}})
    assert (await venue.change_booking(auth, booking, "confirm"))["status"] == "confirmed"


def test_due_hold_distinguishes_unpaid_from_unsettled_checkout():
    hold = {"status": "held", "holdUntil": NOW - timedelta(minutes=10)}
    assert venue.effective_state(hold, 0, None, NOW) == "expired"
    assert venue.effective_state(hold, 0, {"state": "unknown"}, NOW) == "awaiting_review"
    assert venue.effective_state(hold, 500, {"state": "expired"}, NOW) == "awaiting_review"
    assert venue.effective_state(hold, 0, {"state": "expired"}, NOW) == "expired"


@pytest.mark.asyncio
async def test_website_form_replay_preserves_existing_lead_and_adds_enquiry(database, monkeypatch):
    org, account = ObjectId(), ObjectId()
    token = "A" * 32
    await website_enquiries.ensure_indexes()
    await database.organizations.insert_one(
        {"_id": org, "status": "active", "websiteForm": {"publicId": token, "enabled": True, "accountId": account}})
    await database.whatsappaccounts.insert_one({"_id": account, "organizationId": org, "status": "active"})
    monkeypatch.setattr(website_enquiries, "enqueue_conversation_changed", AsyncMock())
    body = website_enquiries.Enquiry(
        requestId=uuid4(), name="Sample Lead", phone="+919812345678", eventDate="2026-12-05",
        guestCount=150, budget="90000", consent=True, source="Event landing page")
    await website_enquiries.save_enquiry(token, body)
    await website_enquiries.save_enquiry(token, body)
    lead = await database.conversations.find_one()
    assert lead["leadOrigin"] == "website" and lead["aiAutomationEnabled"] is False
    await database.conversations.update_one({"_id": lead["_id"]}, {"$set": {"stage": "won"}})
    await website_enquiries.save_enquiry(token, body.model_copy(update={"requestId": uuid4()}))
    assert await database.contacts.count_documents({}) == await database.conversations.count_documents({}) == 1
    assert await database.leadsubmissions.count_documents({"campaignName": "Event landing page"}) == 2
    assert (await database.conversations.find_one())["stage"] == "won"


def test_workspace_owner_role_alone_cannot_list_or_modify_other_workspaces(monkeypatch):
    app = FastAPI()
    app.include_router(platform_operations.router)
    user = {"_id": ObjectId(), "role": "super_admin"}
    monkeypatch.setattr(settings, "saas_operator_user_ids", str(ObjectId()))
    app.dependency_overrides[authenticate] = lambda: AuthContext(user, {"_id": ObjectId()}, {}, [])
    client = TestClient(app)
    assert client.get("/access").json()["data"] == {"allowed": False}
    assert client.get("/workspaces").status_code == 403
    response = client.post(f"/workspaces/{ObjectId()}/payments", json={
        "idempotencyKey": "k" * 20, "plan": "basic", "interval": "monthly", "paidThrough": "2027-01-01",
        "amount": "999", "mode": "upi",
    })
    assert response.status_code == 403
