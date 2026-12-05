"""
A Billing (or WhatsApp) lock pauses payment chasing; it never blocks recording money.

  - The daily run neither chases invoices nor prompts the owner while locked.
  - An approved invoice chase checks under its lease and returns with its state untouched, so it
    resumes on its own schedule after unlock.
  - A reminder refused at send time with `feature_locked:*` is a pause, not a delivery failure:
    the chase is not handed to the owner, and is retried under a fresh key on unlock.
  - The owner's "collected" is still recorded; "pending" sends and claims nothing while locked.

Synthetic workspace on mongomock (the invoice-chase fixture); the real entitlement resolver reads
the workspace's `featureOverrides`.
"""
from __future__ import annotations

from datetime import timedelta
from unittest.mock import AsyncMock

import pytest
from bson import ObjectId

from app.invoice_payment_chase import delivery_reason
from app.payment_followup import PaymentFollowUpService
from tests.test_invoice_payment_chase import approve, ctx, mark_sent, pending  # noqa: F401 - shared fixture


async def _lock(ctx, *keys):
    await ctx[0].organizations.update_one({"_id": ctx[1]}, {"$set": {"featureOverrides": {k: "lock" for k in keys}}})


async def _unlock(ctx):
    await ctx[0].organizations.update_one({"_id": ctx[1]}, {"$unset": {"featureOverrides": ""}})


async def _chase(ctx):
    return (await ctx[0].invoices.find_one({"_id": ctx[3]}))["paymentChase"]


async def _messages(ctx):
    return await ctx[0].messages.count_documents({})


def _strip_lease(chase):
    return {k: v for k, v in chase.items() if k not in ("leaseUntil", "leaseToken")}


# ---------------------------------------------------------------------------------------------
# The chase under its lease
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("feature", ["billing", "whatsapp"])
async def test_a_due_reminder_waits_under_a_lock_and_resumes_on_schedule_after(ctx, feature):
    await approve(ctx)
    await mark_sent(ctx)  # reminder 1 delivered, reminder 2 due three days later
    ctx[5][0] += timedelta(days=3)
    before = _strip_lease(await _chase(ctx))
    await _lock(ctx, feature)

    await ctx[6].process(ctx[3], ctx[1])
    await ctx[6].run_for_organization(ctx[1])

    assert await _messages(ctx) == 1
    after = await _chase(ctx)
    assert _strip_lease(after) == before  # same state, step and schedule
    assert "leaseToken" not in after      # lease released, nothing left claimed
    ctx[8].assert_not_awaited()

    await _unlock(ctx)
    await ctx[6].process(ctx[3], ctx[1])

    assert await _messages(ctx) == 2
    assert (await _chase(ctx))["state"] == "active"


@pytest.mark.asyncio
async def test_a_queued_reminder_is_refused_at_send_time_while_billing_is_locked(ctx):
    await approve(ctx)
    message = await pending(ctx)
    conversation = await ctx[0].conversations.find_one({"_id": ctx[2]})
    await _lock(ctx, "billing")

    assert await delivery_reason(message, conversation, ctx[5][0], database=ctx[0]) == "feature_locked:billing"

    await _unlock(ctx)
    assert await delivery_reason(message, conversation, ctx[5][0], database=ctx[0]) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("feature", ["billing", "whatsapp"])
async def test_a_reminder_failed_by_a_lock_pauses_the_chase_instead_of_handing_it_off(ctx, feature):
    await approve(ctx)
    failed = await pending(ctx)
    await ctx[0].messages.update_one({"_id": failed["_id"]}, {"$set": {
        "status": "failed_permanent", "lastDeliveryError": f"feature_locked:{feature}"}})
    await _lock(ctx, feature)
    before = _strip_lease(await _chase(ctx))

    await ctx[6].process(ctx[3], ctx[1])

    assert _strip_lease(await _chase(ctx)) == before
    ctx[8].assert_not_awaited()

    await _unlock(ctx)
    await ctx[6].process(ctx[3], ctx[1])

    chase = await _chase(ctx)
    assert chase["state"] == "active" and chase["step"] == 0
    retried = await pending(ctx)
    assert retried["_id"] != failed["_id"] and retried["status"] == "queued"
    assert retried["idempotencyKey"] != failed["idempotencyKey"]
    ctx[8].assert_not_awaited()
    assert "needs your attention" not in str(ctx[7].call_args_list)


@pytest.mark.asyncio
async def test_a_lock_on_an_unrelated_feature_failure_still_waits_for_that_feature(ctx):
    """A `feature_locked:` failure is retried only once THAT feature is back."""
    await approve(ctx)
    failed = await pending(ctx)
    await ctx[0].messages.update_one({"_id": failed["_id"]}, {"$set": {
        "status": "failed_permanent", "lastDeliveryError": "feature_locked:ai_followups"}})
    await _lock(ctx, "ai_followups")

    await ctx[6].process(ctx[3], ctx[1])

    assert await _messages(ctx) == 1
    assert (await _chase(ctx))["pendingKey"] == failed["idempotencyKey"]
    ctx[8].assert_not_awaited()


@pytest.mark.asyncio
async def test_other_delivery_failures_are_still_handed_to_the_owner(ctx):
    await approve(ctx)
    message = await pending(ctx)
    await ctx[0].messages.update_one({"_id": message["_id"]}, {"$set": {
        "status": "failed_permanent", "lastDeliveryError": "window_closed"}})

    await ctx[6].process(ctx[3], ctx[1])

    assert (await _chase(ctx))["state"] == "handed_off"


# ---------------------------------------------------------------------------------------------
# The daily run and the owner's answers
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("feature", ["billing", "whatsapp"])
async def test_the_daily_run_neither_chases_nor_prompts_the_owner_while_locked(ctx, feature):
    await approve(ctx)
    await mark_sent(ctx)
    ctx[5][0] += timedelta(days=3)
    await _lock(ctx, feature)
    awaiting = AsyncMock(return_value=[{"_id": ctx[2], "displayName": "Riya"}])
    claim = AsyncMock(return_value=True)
    notify = AsyncMock()
    service = PaymentFollowUpService(find_awaiting_fn=awaiting, claim_prompt_fn=claim, notify_fn=notify,
                                     now_fn=lambda: ctx[5][0])

    await service.run_for_organization(ctx[1])

    assert await _messages(ctx) == 1
    awaiting.assert_not_awaited()
    claim.assert_not_awaited()
    notify.assert_not_awaited()

    await _unlock(ctx)
    await service.run_for_organization(ctx[1])

    assert await _messages(ctx) == 2
    claim.assert_awaited()
    notify.assert_awaited()


@pytest.mark.asyncio
async def test_owner_collected_is_recorded_while_billing_is_locked(ctx):
    await _lock(ctx, "billing", "whatsapp")
    service = PaymentFollowUpService(notify_fn=ctx[7], create_activity_fn=AsyncMock())

    assert await service.handle_owner_reply(ctx[1], "B4 collected") is True

    conversation = await ctx[0].conversations.find_one({"_id": ctx[2]})
    assert conversation.get("paymentSettledAt") is not None


@pytest.mark.asyncio
async def test_owner_pending_sends_and_claims_nothing_while_billing_is_locked(ctx):
    await _lock(ctx, "billing")
    service = PaymentFollowUpService(notify_fn=ctx[7], create_activity_fn=AsyncMock())

    assert await service.handle_owner_reply(ctx[1], "B4 pending") is True  # consumed, not an AI instruction

    assert await _messages(ctx) == 0
    ctx[7].assert_not_awaited()
    conversation = await ctx[0].conversations.find_one({"_id": ctx[2]})
    assert not conversation.get("paymentChaseSentAt") and not conversation.get("paymentInvoiceApproval")
    assert "paymentChase" not in await ctx[0].invoices.find_one({"_id": ctx[3]})

    # The same answer after unlock starts the chase as before.
    await _unlock(ctx)
    assert await service.handle_owner_reply(ctx[1], "B4 pending") is True
    assert await _messages(ctx) == 1


@pytest.mark.asyncio
async def test_legacy_booking_pending_sends_no_reminder_while_billing_is_locked(ctx):
    await ctx[0].invoices.delete_one({"_id": ctx[3]})
    await _lock(ctx, "billing")
    send = AsyncMock()
    claim = AsyncMock(return_value=True)
    service = PaymentFollowUpService(notify_fn=ctx[7], send_to_client_fn=send, claim_chase_fn=claim,
                                     create_activity_fn=AsyncMock())

    assert await service.handle_owner_reply(ctx[1], "B4 pending") is True

    send.assert_not_awaited()
    claim.assert_not_awaited()
    ctx[7].assert_not_awaited()


@pytest.mark.asyncio
async def test_a_failing_entitlement_check_pauses_rather_than_sends(ctx):
    async def broken(*_args, **_kwargs):
        raise RuntimeError("synthetic outage")

    send = AsyncMock()
    service = PaymentFollowUpService(notify_fn=ctx[7], send_to_client_fn=send, feature_enabled_fn=broken)

    assert await service.handle_owner_reply(ctx[1], "B4 pending") is True
    await service.run_for_organization(ObjectId())

    send.assert_not_awaited()
    assert await _messages(ctx) == 0
