"""
A payment reminder queued before a Billing lock is not sent after it.

The invoice chase already stops its own messages in `delivery_reason` (they carry a
paymentContext); the one-shot booking chase ('payment-chase:<conversation>') does not, so the
final-send gate checks Billing for both reminder keys. A Billing lock never touches anything else:
owner-approved and follow-up sends are decided by their own features.

Synthetic ids only; the session and the store are in-memory fakes.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from unittest.mock import AsyncMock

import pytest
from bson import ObjectId

from app import features
from app.outbound_delivery import PAYMENT_REMINDER_KEY_PREFIXES, OutboundDeliveryService, default_feature_gate

PAYMENT_KEYS = [
    "payment-chase:64b000000000000000000010",
    "invoice-payment:64b000000000000000000011:1:0:abc123",
]


def _entitlement(locked: set[str]):
    async def enabled(_org, key, **_kwargs):
        return key not in locked
    return enabled


def test_the_prefixes_match_the_keys_the_chases_mint():
    # payment_followup mints f"payment-chase:{conv}"; invoice_payment_chase mints
    # f"invoice-payment:{invoice}:{generation}:{step}:{revision}".
    assert PAYMENT_REMINDER_KEY_PREFIXES == ("payment-chase:", "invoice-payment:")
    assert all(key.startswith(PAYMENT_REMINDER_KEY_PREFIXES) for key in PAYMENT_KEYS)


@pytest.mark.asyncio
@pytest.mark.parametrize("key", PAYMENT_KEYS)
async def test_a_payment_reminder_is_blocked_while_billing_is_locked(monkeypatch, key):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"billing"}))
    assert await default_feature_gate({"idempotencyKey": key, "authoredBy": "ai"}, ObjectId()) == "billing"


@pytest.mark.asyncio
@pytest.mark.parametrize("key", PAYMENT_KEYS)
async def test_a_payment_reminder_goes_out_when_billing_is_on(monkeypatch, key):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement(set()))
    assert await default_feature_gate({"idempotencyKey": key, "authoredBy": "ai"}, ObjectId()) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("key", PAYMENT_KEYS)
async def test_whatsapp_is_still_checked_first(monkeypatch, key):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"whatsapp", "billing"}))
    assert await default_feature_gate({"idempotencyKey": key, "authoredBy": "ai"}, ObjectId()) == "whatsapp"


@pytest.mark.asyncio
@pytest.mark.parametrize("key", [
    "ai-brain-approved:abc",
    "nurture:conv1:2",
    "call-scheduling:attempt-1:owner-reminder",
    "payment-chaser:not-a-reminder",
    None,
])
async def test_a_billing_lock_leaves_every_other_send_alone(monkeypatch, key):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"billing"}))
    assert await default_feature_gate({"idempotencyKey": key, "authoredBy": "ai"}, ObjectId()) is None


@pytest.mark.asyncio
async def test_a_queued_booking_chase_is_failed_permanently_not_sent_under_a_billing_lock(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"billing"}))
    message = {
        "_id": ObjectId(), "organizationId": ObjectId(), "whatsappAccountId": ObjectId(),
        "conversationId": ObjectId(), "contactId": ObjectId(), "body": "A gentle reminder about the balance.",
        "authoredBy": "ai", "idempotencyKey": "payment-chase:64b000000000000000000012",
        "deliveryAttempts": 1, "createdAt": datetime.now(timezone.utc) - timedelta(minutes=1),
    }
    sent: list[Any] = []
    failed: list[dict[str, Any]] = []

    class Session:
        async def send_text_message(self, to, text=None):
            sent.append(text)
            return {"providerMessageId": "never"}

        async def send_media_message(self, *args, **kwargs):
            sent.append(args)
            return {"providerMessageId": "never"}

    async def claim(**_kwargs):
        return message

    async def pii(**_kwargs):
        return {"phone": "919999999999"}

    async def mark_failed(**kwargs):
        failed.append(kwargs)

    async def nothing(**_kwargs):
        return None

    delivery = OutboundDeliveryService(
        session_service=Session(), send_enabled=True, allowed_numbers="", claim_next_fn=claim,
        find_contact_pii_fn=pii, mark_failed_fn=mark_failed, find_conversation_fn=nothing,
        publish_event_fn=nothing, echo_guard_service=AsyncMock(), media_storage=object(),
        feature_gate_fn=default_feature_gate,
    )
    result = await delivery.deliver_next()
    assert result["reason"] == "feature_locked:billing" and result["permanent"] is True
    assert failed[0]["error"] == "feature_locked:billing" and failed[0]["permanent"] is True
    assert sent == []
