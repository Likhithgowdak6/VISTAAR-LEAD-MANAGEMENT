"""
Money already in flight is recorded under a Billing lock.

A link created before the lock can still be paid; the webhook and the polling reconciliation must
record that payment, or the ledger would disagree with the customer's bank. Mock transport and
mongomock (the Razorpay fixture); no real provider, no real money.
"""
from __future__ import annotations

from datetime import timedelta

import pytest

from app import db, features
from app.payment_links_repository import LINKS
from app.razorpay_reconciliation import reconcile_links
from tests.test_razorpay import ctx, deliver, event, new_link  # noqa: F401 - shared fixture


async def _lock_billing(ctx):
    await ctx[0].organizations.update_one({"_id": ctx[1]}, {"$set": {"featureOverrides": {"billing": "lock"}}})
    assert not await features.workspace_feature_enabled(ctx[1], "billing", database=ctx[0])


@pytest.mark.asyncio
async def test_a_webhook_records_a_payment_for_a_billing_locked_workspace(ctx):
    row = await new_link(ctx)
    ctx[6].capture(row["providerLinkId"])
    await _lock_billing(ctx)

    assert (await deliver(ctx, event(row)))["recorded"] == 1

    assert await ctx[0].payments.count_documents({}) == 1
    invoice = await ctx[0].invoices.find_one({"_id": ctx[3]})
    assert invoice["amountPaidPaise"] == 10000 and invoice["status"] == "paid"


@pytest.mark.asyncio
async def test_polling_reconciliation_records_a_payment_for_a_billing_locked_workspace(ctx):
    row = await new_link(ctx)
    ctx[6].capture(row["providerLinkId"])
    await ctx[0][LINKS].update_one({"_id": row["_id"]}, {"$set": {"nextCheckAt": db.utc_now() - timedelta(seconds=1)}})
    await _lock_billing(ctx)

    outcome = await reconcile_links(db_override=ctx[0], client=ctx[7])

    assert outcome == {"checked": 1, "recorded": 1, "errors": 0}
    assert (await ctx[0].invoices.find_one({"_id": ctx[3]}))["status"] == "paid"
