"""Owner notifications always go out on a named WhatsApp account.

`OwnerNotifyService.notify_owner` needs the account id: it selects the number the message is sent
from. Several daily jobs (payment prompts, the invoice payment chase, the booking countdown) called
it without one and raised a TypeError on every run. Their tests passed because an AsyncMock accepts
any arguments, so the fakes here use the real keyword-only signature instead.
"""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import db
from app.booking_countdown import BookingCountdownService
from app.config import settings
from app.owner_approval_card import handle_owner_approval_reply
from app.owner_notify import OwnerNotifyService, resolve_owner_account_id
from app.payment_followup import (
    PaymentFollowUpService,
    build_payment_chase_message,
    build_payment_prompt,
    build_payment_prompt_buttons,
)

NOW = datetime(2026, 3, 17, 9, tzinfo=timezone.utc)


class StrictNotify:
    """Same signature as OwnerNotifyService.notify_owner before the fallback: account_id required."""

    def __init__(self, result=None):
        self.calls = []
        self.result = result if result is not None else {"providerMessageId": "wamid.synthetic"}

    async def __call__(self, *, account_id, organization_id=None, text="", buttons=None):
        self.calls.append({"account_id": account_id, "organization_id": organization_id, "text": text})
        return self.result


@pytest.fixture
def database(monkeypatch):
    database = AsyncMongoMockClient()["owner_notify_account_tests"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(settings, "whatsapp_test_allowed_numbers", "")
    return database


async def allow(*_args, **_kwargs):
    """Billing and WhatsApp entitlement, always on for these tests."""
    return True


# --- OwnerNotifyService --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resolves_the_organizations_active_account_when_none_is_named(database):
    org, other_org = ObjectId(), ObjectId()
    inactive, active, foreign = ObjectId(), ObjectId(), ObjectId()
    await database.whatsappaccounts.insert_many([
        {"_id": inactive, "organizationId": org, "status": "disconnected", "createdAt": NOW},
        {"_id": active, "organizationId": org, "status": "active", "createdAt": NOW - timedelta(days=1)},
        {"_id": foreign, "organizationId": other_org, "status": "active", "createdAt": NOW},
    ])
    send = AsyncMock(return_value={"providerMessageId": "wamid.synthetic"})
    svc = OwnerNotifyService(send_fn=send, get_owner_number_fn=AsyncMock(return_value="+91 98000 00010"))

    result = await svc.notify_owner(organization_id=org, text="Daily summary")

    assert result == {"providerMessageId": "wamid.synthetic"}
    assert send.await_args.kwargs["account_id"] == active
    assert await resolve_owner_account_id(str(org)) == active


@pytest.mark.asyncio
async def test_skips_instead_of_raising_when_the_organization_has_no_active_number(database):
    send = AsyncMock()
    svc = OwnerNotifyService(send_fn=send, get_owner_number_fn=AsyncMock(return_value="919800000010"))

    result = await svc.notify_owner(organization_id=ObjectId(), text="Daily summary")

    assert result == {"providerMessageId": None, "skipped": "no_active_whatsapp_account"}
    send.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_named_account_is_used_as_is(database):
    named = ObjectId()
    send = AsyncMock(return_value={"providerMessageId": "wamid.synthetic"})
    resolve = AsyncMock()
    svc = OwnerNotifyService(send_fn=send, get_owner_number_fn=AsyncMock(return_value="919800000010"),
                             resolve_account_fn=resolve)

    await svc.notify_owner(account_id=named, organization_id=ObjectId(), text="About one booking")

    assert send.await_args.kwargs["account_id"] == named
    resolve.assert_not_awaited()


# --- Payment follow-up ---------------------------------------------------------------------------


def prompt_service(notify, release):
    booking = {"_id": ObjectId(), "whatsappAccountId": ObjectId(), "displayName": "Priya Nair",
               "eventDate": NOW - timedelta(days=2)}
    service = PaymentFollowUpService(
        find_awaiting_fn=AsyncMock(return_value=[booking]),
        claim_prompt_fn=AsyncMock(return_value=True),
        release_prompt_fn=release,
        notify_fn=notify,
        now_fn=lambda: NOW,
        feature_enabled_fn=allow,
    )
    return service, booking


@pytest.mark.asyncio
async def test_payment_prompt_goes_out_on_the_bookings_account(database):
    notify, release = StrictNotify(), AsyncMock()
    service, booking = prompt_service(notify, release)

    await service.run_for_organization(ObjectId())

    assert len(notify.calls) == 1
    assert notify.calls[0]["account_id"] == booking["whatsappAccountId"]
    assert "has finished. Has the payment come in?" in notify.calls[0]["text"]
    release.assert_not_awaited()


@pytest.mark.asyncio
async def test_undelivered_payment_prompt_releases_its_claim(database):
    notify = StrictNotify(result={"providerMessageId": None, "skipped": "no_active_whatsapp_account"})
    release = AsyncMock()
    service, booking = prompt_service(notify, release)

    await service.run_for_organization(ObjectId())

    release.assert_awaited_once()
    assert release.await_args.kwargs["conversation_id"] == booking["_id"]


@pytest.mark.asyncio
async def test_owner_reply_is_answered_on_the_account_the_owner_wrote_from(database):
    notify, owner_account = StrictNotify(), ObjectId()
    service = PaymentFollowUpService(notify_fn=notify, feature_enabled_fn=allow)

    assert await service.handle_owner_reply(ObjectId(), "Z9 pending", account_id=owner_account)

    assert notify.calls[0]["account_id"] == owner_account
    assert "already closed" in notify.calls[0]["text"]


@pytest.mark.asyncio
async def test_legacy_reminder_confirmation_uses_the_bookings_account(database):
    org, account = ObjectId(), ObjectId()
    conv = {"_id": ObjectId(), "organizationId": org, "whatsappAccountId": account, "displayName": "Priya Nair",
            "stage": "won", "paymentPromptCode": "B4", "paymentSettledAt": None}
    await database.conversations.insert_one(conv)
    notify, send = StrictNotify(), AsyncMock()
    service = PaymentFollowUpService(notify_fn=notify, send_to_client_fn=send,
                                     claim_chase_fn=AsyncMock(return_value=True),
                                     create_activity_fn=AsyncMock(),
                                     feature_enabled_fn=allow)

    assert await service.handle_owner_reply(org, "B4 pending")

    send.assert_awaited_once()
    assert [c["account_id"] for c in notify.calls] == [account]


def test_payment_messages_are_not_written_for_photographers():
    chase = build_payment_chase_message("Priya")
    prompt = build_payment_prompt("Priya Nair", NOW)
    for text in (chase, prompt):
        assert "photo" not in text.lower() and "shoot" not in text.lower()
    assert chase.startswith("Hi Priya,") and "payment for your booking is still pending" in chase
    assert "with *received* or *pending*" in prompt
    buttons = build_payment_prompt_buttons("Priya Nair", NOW)
    assert buttons["text"].endswith("Has the payment come in?") and "wipe" not in buttons["text"]
    assert buttons["buttons"] == [{"id": "received", "text": "Received"}, {"id": "pending", "text": "Not yet"}]


# --- Booking countdown and the owner approval card -----------------------------------------------


@pytest.mark.asyncio
async def test_booking_countdown_names_an_account(database):
    account = ObjectId()
    won = [{"_id": ObjectId(), "whatsappAccountId": account, "displayName": "Priya Nair",
            "eventDate": NOW + timedelta(days=3)}]
    notify = StrictNotify()
    service = BookingCountdownService(find_won_bookings_between_fn=AsyncMock(return_value=won),
                                      notify_fn=notify, now_fn=lambda: NOW)

    await service.run_for_organization(ObjectId())

    assert [c["account_id"] for c in notify.calls] == [account]


@pytest.mark.asyncio
async def test_payment_reply_failure_notice_uses_the_owners_account(database):
    owner_account = ObjectId()

    class Svc:
        def __init__(self):
            self.notify_owner = StrictNotify()

    svc = Svc()
    failing = AsyncMock(side_effect=RuntimeError("synthetic failure"))

    await handle_owner_approval_reply(organization_id=ObjectId(), whatsapp_account_id=owner_account,
                                      text="B4 pending", notify_service=svc, handle_payment_reply=failing)

    assert failing.await_args.kwargs["account_id"] == owner_account
    assert svc.notify_owner.calls[0]["account_id"] == owner_account
    assert "could not process" in svc.notify_owner.calls[0]["text"]
