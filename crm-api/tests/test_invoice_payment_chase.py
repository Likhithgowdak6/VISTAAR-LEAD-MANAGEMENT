import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from bson import ObjectId
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import db
from app.invoice_payment_chase import InvoicePaymentChase, delivery_reason, ensure_payment_chase_indexes
from app.payment_followup import PaymentFollowUpService
from app.payments_repository import ensure_payment_indexes
from app.main import app
from app.config import settings
from app import payment_recovery_calls
from app.routers import payment_recovery_calls as payment_media
from app.voicelink_client import VoiceLinkClient, VoiceLinkError

@pytest_asyncio.fixture
async def ctx(monkeypatch):
    database = AsyncMongoMockClient()["payment_chase_tests"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    await ensure_payment_indexes(database)
    await ensure_payment_chase_indexes(database)
    await database.messages.create_index([("organizationId",1),("idempotencyKey",1)], unique=True)
    org, cid, contact, account, invoice = [ObjectId() for _ in range(5)]
    now = [datetime(2026,11,20,12,tzinfo=timezone.utc)]
    conv = {"_id":cid, "organizationId":org, "contactId":contact, "whatsappAccountId":account,
        "stage":"won", "eventDate":now[0]-timedelta(days=2), "displayName":"Riya",
        "aiAutomationEnabled":True, "paymentPromptSentAt":now[0]-timedelta(hours=1),
        "paymentPromptCode":"B4"}
    await database.organizations.insert_one({"_id":org, "status":"active"})
    await database.conversations.insert_one(conv)
    await database.invoices.insert_one({"_id":invoice, "organizationId":org, "conversationId":cid,
        "contactId":contact, "status":"issued", "totalPaise":10000, "amountPaidPaise":0,
        "invoiceNumber":"VIS-2026-001", "deletedAt":None, "remindersSentCount":0})
    await database.payment_links.insert_one({"organizationId":org, "invoiceId":invoice,
        "state":"created", "amountPaise":10000, "providerLinkId":"plink_current", "url":"https://rzp.io/i/synthetic"})
    notify, handoff = AsyncMock(), AsyncMock()
    async def enqueue(**kw):
        old = await database.messages.find_one({"organizationId":org,"idempotencyKey":kw["idempotency_key"]})
        if old:
            return old
        doc = {"organizationId":org, "conversationId":cid, "contactId":contact,
            "whatsappAccountId":account, "authoredBy":"ai", "status":"queued", "body":kw["body"],
            "createdAt":now[0], "sentAt":now[0], "idempotencyKey":kw["idempotency_key"],
            "paymentContext":kw["payment_context"]}
        doc["_id"] = (await database.messages.insert_one(doc)).inserted_id
        return doc
    service = InvoicePaymentChase(database=database, now=lambda:now[0],
        notify=notify, enqueue=enqueue, handoff=handoff)
    return database, org, cid, invoice, conv, now, service, notify, handoff

async def pending(ctx):
    invoice = await ctx[0].invoices.find_one({"_id":ctx[3]})
    return await ctx[0].messages.find_one({"idempotencyKey":invoice["paymentChase"].get("pendingKey")})

async def approve(ctx):
    conv = await ctx[0].conversations.find_one({"_id":ctx[2]})
    return await ctx[6].approve(conv, "B4")

async def mark_sent(ctx):
    msg = await pending(ctx)
    await ctx[0].messages.update_one({"_id":msg["_id"]},{"$set":{"status":"sent","sentAt":ctx[5][0]}})
    await ctx[6].process(ctx[3],ctx[1])


@pytest_asyncio.fixture
async def voice(ctx, monkeypatch):
    database, org, _, invoice, conversation, now, *_ = ctx
    await approve(ctx)
    await database.invoices.update_one({"_id": invoice}, {"$set": {"dueDate": now[0] - timedelta(days=6)}})
    await database.contacts.insert_one({"_id": conversation["contactId"], "organizationId": org})
    monkeypatch.setattr(payment_recovery_calls.encryption, "decrypt_string", lambda *_: "+91 91234-56789")
    client = SimpleNamespace(place_call=AsyncMock(return_value="123"))

    async def sweep():
        return await payment_recovery_calls.sweep_payment_recovery_calls(
            client=client, workspace_id=org, database=database, clock=lambda: now[0],
        )

    return client, sweep


@pytest.mark.asyncio
async def test_recovery_calls_begin_at_six_days_and_repeat_every_two_hours(ctx, voice):
    client, sweep = voice
    now = ctx[5]
    now[0] -= timedelta(seconds=1)
    assert (await sweep())["requested"] == 0
    now[0] += timedelta(seconds=1)
    assert sum(result["requested"] for result in await asyncio.gather(sweep(), sweep())) == 1
    assert client.place_call.call_args.kwargs["to_number"] == "+919123456789"
    assert client.place_call.call_args.kwargs["media_ticket"].startswith(f"{ctx[3]}.")
    for _ in range(2):
        now[0] += timedelta(hours=2, seconds=-1)
        assert (await sweep())["requested"] == 0
        now[0] += timedelta(seconds=1)
        assert (await sweep())["requested"] == 1
    assert client.place_call.await_count == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("stop", ["paid", "opted_out", "billing_locked", "revoked", "promise", "paused", "handed_off"])
async def test_recovery_calls_stop_before_the_next_attempt(ctx, voice, stop):
    database, org, cid, invoice, _, now, *_ = ctx
    client, sweep = voice
    assert (await sweep())["requested"] == 1
    now[0] += timedelta(hours=2)
    if stop == "paid":
        await database.payments.insert_one({"organizationId": org, "invoiceId": invoice, "amountPaise": 10000})
    elif stop == "billing_locked":
        await database.organizations.update_one({"_id": org}, {"$set": {"featureOverrides.billing": "lock"}})
    elif stop == "paused":
        await database.invoices.update_one({"_id": invoice}, {"$set": {"remindersPausedUntil": now[0] + timedelta(days=1)}})
    elif stop == "handed_off":
        await database.invoices.update_one({"_id": invoice}, {"$set": {"paymentChase.state": "handed_off"}})
    else:
        changes = {
            "opted_out": {"optedOutAt": now[0]},
            "revoked": {"paymentInvoiceApproval": None},
            "promise": {"lastLeadCommitment": {"direction": "await_lead", "key": "test-promise",
                       "quote": "I will pay tomorrow", "dueAt": now[0] + timedelta(days=1)}},
        }
        await database.conversations.update_one({"_id": cid}, {"$set": changes[stop]})
    assert (await sweep())["requested"] == 0
    client.place_call.assert_awaited_once()


@pytest.mark.asyncio
async def test_unconfirmed_recovery_call_cannot_be_replayed_before_two_hours(ctx, voice):
    client, sweep = voice
    client.place_call.side_effect = TimeoutError
    assert (await sweep())["unconfirmed"] == 1
    assert (await sweep())["unconfirmed"] == 0
    client.place_call.assert_awaited_once()
    ctx[5][0] += timedelta(hours=2)
    assert (await sweep())["unconfirmed"] == 1


@pytest.mark.asyncio
async def test_recovery_call_requires_active_approval(ctx, voice):
    client, sweep = voice
    await ctx[0].invoices.update_one({"_id": ctx[3]}, {"$unset": {"paymentChase": ""}})
    assert (await sweep())["requested"] == 0
    client.place_call.assert_not_awaited()


def test_recovery_runner_requires_enablement_and_workspace(monkeypatch):
    config = SimpleNamespace(payment_recovery_calls_enabled=False, voicelink_api_token="test",
                             anthropic_api_key="",
                             voicelink_payment_did="number", payment_recovery_workspace_id="",
                             voicelink_payment_media_url="wss://test.example/api/v1/payment-recovery-calls/media")
    monkeypatch.setattr(payment_recovery_calls, "settings", config)
    assert payment_recovery_calls.create_payment_recovery_calls_runner() is None
    config.payment_recovery_calls_enabled = True
    assert payment_recovery_calls.create_payment_recovery_calls_runner() is None
    config.payment_recovery_workspace_id = str(ObjectId())
    assert payment_recovery_calls.create_payment_recovery_calls_runner() is None
    config.anthropic_api_key = "test"
    assert payment_recovery_calls.create_payment_recovery_calls_runner().name == "payment_recovery_calls"


@pytest.mark.asyncio
async def test_recovery_call_dials_voicelink_directly():
    def respond(request):
        assert request.method == "POST"
        assert str(request.url) == "https://app.voicelink.co.in/api/v1/add_lead"
        assert request.headers["Authorization"] == "Bearer test"
        data = json.loads(request.content)
        assert data == {"did_number": "voice-link-number", "customer_number": "9123456789",
                        "country_code": "91", "websocket_url": "wss://test.example/media",
                        "custom_parameters": json.dumps({"vistaar_ticket": "synthetic"})}
        return httpx.Response(201, json={"status": True, "data": {"outbound_queue_id": 321}})

    client = VoiceLinkClient(token="test", did="voice-link-number", media_url="wss://test.example/media",
                             transport=httpx.MockTransport(respond))
    assert await client.place_call(to_number="+919123456789", media_ticket="synthetic") == "321"
    with pytest.raises(VoiceLinkError):
        await client.place_call(to_number="+12025550101", media_ticket="synthetic")


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["none", "paid", "changed_number"])
async def test_voicelink_callbacks_only_use_current_eligible_attempt(ctx, voice, monkeypatch, change):
    database, org, _, invoice, _, now, *_ = ctx
    client, sweep = voice
    assert (await sweep())["requested"] == 1
    ticket = client.place_call.call_args.kwargs["media_ticket"]
    monkeypatch.setattr(payment_media.settings, "payment_recovery_calls_enabled", True)
    monkeypatch.setattr(payment_media, "voice_ready", lambda: True)
    monkeypatch.setattr(payment_media.settings, "payment_recovery_workspace_id", str(org))
    monkeypatch.setattr(db, "utc_now", lambda: now[0])
    if change == "paid":
        await database.payments.insert_one({"organizationId": org, "invoiceId": invoice, "amountPaise": 10000})
    elif change == "changed_number":
        monkeypatch.setattr(payment_recovery_calls.encryption, "decrypt_string", lambda *_: "+919123456780")

    async def bridge(*args, opt_out, **kwargs):
        assert await opt_out()

    mock_bridge = AsyncMock(side_effect=bridge)
    monkeypatch.setattr(payment_media, "run_call", mock_bridge)
    phone = AsyncMock()
    start = {"event": "start", "start": {
        "stream_sid": "stream", "custom_parameters": {"vistaar_ticket": ticket},
        "media_format": {"encoding": "audio/alaw", "sample_rate": "8000"},
    }}
    phone.receive_json.side_effect = [{"event": "connected"}, start, start]
    await payment_media.payment_recovery_media(phone)
    if change == "none":
        mock_bridge.assert_awaited_once()
        now[0] += timedelta(hours=2)
        assert (await sweep())["requested"] == 0
    else:
        mock_bridge.assert_not_awaited()
        phone.close.assert_awaited_with(code=1008)
    await payment_media.payment_recovery_media(phone)
    phone.close.assert_awaited_with(code=1008)
    assert mock_bridge.await_count == int(change == "none")


@pytest.mark.asyncio
@pytest.mark.parametrize("utterance,use_claude", [("please stop calling me", False), ("take me off your list", True)])
async def test_voice_opt_out_remains_operative(utterance, use_claude, monkeypatch):
    from app import payment_call_voice

    monkeypatch.setattr(payment_call_voice, "speech_model", lambda: None)
    play = AsyncMock(return_value=True)
    claude = AsyncMock(return_value="stop")
    monkeypatch.setattr(payment_call_voice, "play", play)
    monkeypatch.setattr(payment_call_voice, "listen", AsyncMock(return_value=utterance))
    monkeypatch.setattr(payment_call_voice, "claude_reply", claude)
    opt_out = AsyncMock(return_value=True)
    await payment_call_voice.run_call(AsyncMock(), stream_id="stream", audio_format="audio/pcma",
                                      business="Demo", opt_out=opt_out)
    opt_out.assert_awaited_once()
    assert claude.await_count == int(use_claude)
    assert "recorded your request" in play.await_args.kwargs["text"]


@pytest.mark.asyncio
async def test_voice_test_can_use_a_single_ticket_with_automatic_calls_disabled(monkeypatch):
    monkeypatch.setattr(payment_media.settings, "payment_recovery_calls_enabled", False)
    monkeypatch.setattr(payment_media.settings, "payment_recovery_test_calls_enabled", True)
    monkeypatch.setattr(payment_media, "voice_ready", lambda: True)
    monkeypatch.setattr(payment_media, "run_call", AsyncMock())
    redis = AsyncMock()
    redis.getdel.side_effect = [b"authorized", None]
    monkeypatch.setattr(payment_media.cache, "get_client", lambda: redis)
    phone = AsyncMock()
    phone.receive_json.return_value = {"event": "start", "start": {
        "stream_sid": "stream", "custom_parameters": {"vistaar_ticket": "test." + "a" * 43},
        "media_format": {"encoding": "audio/alaw", "sample_rate": "8000"},
    }}
    await payment_media.payment_recovery_media(phone)
    await payment_media.payment_recovery_media(phone)
    payment_media.run_call.assert_awaited_once()
    assert payment_media.run_call.await_args.kwargs["test"] is True
    phone.close.assert_awaited_with(code=1008)


@pytest.mark.asyncio
async def test_voice_ticket_rejects_wrong_workspace_and_expires(ctx, voice):
    database, org, _, _, _, now, *_ = ctx
    client, sweep = voice
    await sweep()
    ticket = client.place_call.call_args.kwargs["media_ticket"]
    assert await payment_media._consume_ticket(ticket, database=database, workspace_id=ObjectId(), now=now[0]) is None
    assert await payment_media._consume_ticket(ticket, database=database, workspace_id=org,
                                               now=now[0] + timedelta(minutes=5)) is None

@pytest.mark.asyncio
async def test_no_approval_means_no_reminders_even_when_invoice_is_overdue(ctx):
    await ctx[0].invoices.update_one({"_id":ctx[3]}, {"$set":{"dueDate":ctx[5][0]-timedelta(days=100)}})
    await ctx[6].run_for_organization(ctx[1])
    assert await ctx[0].messages.count_documents({}) == 0

@pytest.mark.asyncio
async def test_owner_pending_queues_invoice_amount_and_exact_balance_link(ctx):
    assert await approve(ctx)
    msg = await pending(ctx)
    assert "₹100.00" in msg["body"] and "VIS-2026-001" in msg["body"]
    assert "https://rzp.io/i/synthetic" in msg["body"]
    assert msg["authoredBy"] == "ai"
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["remindersSentCount"] == 0
    conv = await ctx[0].conversations.find_one({"_id":ctx[2]})
    assert await delivery_reason(msg, conv, ctx[5][0], database=ctx[0]) is None

@pytest.mark.asyncio
async def test_parallel_owner_answers_do_not_queue_twice(ctx):
    await asyncio.gather(approve(ctx),approve(ctx))
    assert await ctx[0].messages.count_documents({}) == 1

@pytest.mark.asyncio
@pytest.mark.parametrize("changes",[
    {"stage":"contacted"}, {"eventDate":datetime(2027,1,1,tzinfo=timezone.utc)},
    {"optedOutAt":datetime(2026,11,20,tzinfo=timezone.utc)},
    {"aiAutomationEnabled":False}, {"paymentSettledAt":datetime(2026,11,20,tzinfo=timezone.utc)},
])
async def test_gates_block_owner_approval(ctx, changes):
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":changes})
    await approve(ctx)
    assert await ctx[0].messages.count_documents({}) == 0

@pytest.mark.asyncio
async def test_missing_or_ambiguous_invoice_never_guesses_a_debt(ctx):
    await ctx[0].invoices.insert_one({"organizationId":ctx[1],"conversationId":ctx[2],
        "contactId":ctx[4]["contactId"],"status":"issued","deletedAt":None,"totalPaise":5000})
    assert await approve(ctx)
    assert await ctx[0].messages.count_documents({}) == 0
    assert "multiple unpaid" in ctx[7].call_args.kwargs["text"]
    # The owner hears it from the booking's own number (notify_owner needs an account id).
    assert ctx[7].call_args.kwargs["account_id"] == ctx[4]["whatsappAccountId"]

@pytest.mark.asyncio
async def test_invoice_is_not_matched_by_contact_alone_or_other_tenant(ctx):
    await ctx[0].invoices.update_one({"_id":ctx[3]},{"$set":{"conversationId":ObjectId()}})
    assert await approve(ctx) is False
    assert await ctx[0].messages.count_documents({}) == 0

@pytest.mark.asyncio
async def test_only_successful_delivery_advances_the_three_step_ladder(ctx):
    await approve(ctx)
    for step,gap in [(1,3),(2,4),(3,0)]:
        await ctx[6].process(ctx[3],ctx[1])
        assert await ctx[0].messages.count_documents({}) == step
        await mark_sent(ctx)
        invoice = await ctx[0].invoices.find_one({"_id":ctx[3]})
        assert invoice["remindersSentCount"] == step
        if gap:
            ctx[5][0] += timedelta(days=gap)-timedelta(seconds=1)
            await ctx[6].process(ctx[3],ctx[1])
            assert await ctx[0].messages.count_documents({}) == step
            ctx[5][0] += timedelta(seconds=1)
            await ctx[6].process(ctx[3],ctx[1])
    assert invoice["paymentChase"]["state"] == "handed_off"
    ctx[8].assert_awaited_once()
    ctx[5][0] += timedelta(days=30)
    await ctx[6].run_for_organization(ctx[1])
    assert await ctx[0].messages.count_documents({}) == 3

@pytest.mark.asyncio
async def test_partial_payment_cancels_stale_amount_and_omits_old_larger_link(ctx):
    await approve(ctx)
    msg = await pending(ctx)
    await ctx[0].payments.insert_one({"organizationId":ctx[1],"invoiceId":ctx[3],
        "amountPaise":4000,"voidedAt":None})
    conv = await ctx[0].conversations.find_one({"_id":ctx[2]})
    assert await delivery_reason(msg,conv,ctx[5][0],database=ctx[0]) == "payment_balance_changed"
    await ctx[0].messages.update_one({"_id":msg["_id"]},{"$set":{
        "status":"failed_permanent","lastDeliveryError":"payment_balance_changed"}})
    await ctx[6].process(ctx[3],ctx[1])
    revised = await pending(ctx)
    assert revised["_id"] != msg["_id"]
    assert "₹60.00" in revised["body"] and "https://rzp.io" not in revised["body"]
    assert revised["paymentContext"]["amountDuePaise"] == 6000

@pytest.mark.asyncio
async def test_ledger_payment_stops_a_queued_message_before_invoice_cache_updates(ctx):
    await approve(ctx); msg = await pending(ctx)
    await ctx[0].payments.insert_one({"organizationId":ctx[1],"invoiceId":ctx[3],
        "amountPaise":10000,"voidedAt":None})
    conv = await ctx[0].conversations.find_one({"_id":ctx[2]})
    assert await delivery_reason(msg,conv,ctx[5][0],database=ctx[0]) == "payment_balance_changed"
    await ctx[6].process(ctx[3],ctx[1])
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["paymentChase"]["state"] == "stopped"

@pytest.mark.asyncio
@pytest.mark.parametrize("changes", [
    {"paymentSettledAt":datetime(2026,11,21,tzinfo=timezone.utc)},
    {"optedOutAt":datetime(2026,11,21,tzinfo=timezone.utc)},
    {"aiAutomationEnabled":False},
    {"ownerLastTypedAt":datetime(2026,11,21,tzinfo=timezone.utc)},
])
async def test_revocation_after_queue_blocks_delivery(ctx,changes):
    await approve(ctx); msg=await pending(ctx)
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":changes})
    conv=await ctx[0].conversations.find_one({"_id":ctx[2]})
    assert await delivery_reason(msg,conv,ctx[5][0],database=ctx[0])
    await ctx[6].process(ctx[3],ctx[1])
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["paymentChase"]["state"] == "stopped"

@pytest.mark.asyncio
async def test_human_reply_after_approval_stops_the_sequence(ctx):
    await approve(ctx); msg=await pending(ctx)
    await ctx[0].messages.insert_one({"organizationId":ctx[1],"conversationId":ctx[2],
        "authoredBy":"human","createdAt":ctx[5][0]+timedelta(minutes=1)})
    conv=await ctx[0].conversations.find_one({"_id":ctx[2]})
    assert await delivery_reason(msg,conv,ctx[5][0],database=ctx[0]) == "payment_owner_takeover"

@pytest.mark.asyncio
async def test_confirmed_payment_promise_postpones_then_follows_up_when_missed(ctx):
    await approve(ctx); msg=await pending(ctx)
    due=ctx[5][0]+timedelta(days=2)
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":{"lastLeadCommitment":{
        "direction":"await_lead","quote":"I will pay on Sunday","dueAt":due,"key":"lead-commit:new"}}})
    conv=await ctx[0].conversations.find_one({"_id":ctx[2]})
    assert await delivery_reason(msg,conv,ctx[5][0],database=ctx[0]) == "payment_promise_changed"
    await ctx[0].messages.update_one({"_id":msg["_id"]},{"$set":{
        "status":"failed_permanent","lastDeliveryError":"payment_promise_changed"}})
    await ctx[6].process(ctx[3],ctx[1])
    invoice=await ctx[0].invoices.find_one({"_id":ctx[3]})
    assert invoice["promiseDate"].replace(tzinfo=timezone.utc) == due
    assert await ctx[0].messages.count_documents({}) == 1
    ctx[5][0]=due+timedelta(hours=23)
    await ctx[6].process(ctx[3],ctx[1])
    assert await ctx[0].messages.count_documents({}) == 1
    ctx[5][0]=due+timedelta(days=1)
    await ctx[6].process(ctx[3],ctx[1])
    assert await ctx[0].messages.count_documents({}) == 2

@pytest.mark.asyncio
async def test_non_payment_commitment_does_not_postpone_collections(ctx):
    await approve(ctx)
    due=ctx[5][0]+timedelta(days=10)
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":{"lastLeadCommitment":{
        "direction":"await_lead","quote":"I will send the photo album","dueAt":due,"key":"unrelated"}}})
    await ctx[6].process(ctx[3],ctx[1])
    assert "promiseDate" not in (await ctx[0].invoices.find_one({"_id":ctx[3]}))

@pytest.mark.asyncio
async def test_failed_cloud_window_hands_off_instead_of_retrying_or_substituting_template(ctx):
    await approve(ctx); msg=await pending(ctx)
    await ctx[0].messages.update_one({"_id":msg["_id"]},{"$set":{
        "status":"failed_permanent","lastDeliveryError":"window_closed"}})
    await ctx[6].process(ctx[3],ctx[1])
    assert await ctx[0].messages.count_documents({}) == 1
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["paymentChase"]["state"] == "handed_off"

@pytest.mark.asyncio
async def test_restarts_recover_approval_and_queue_insert_gaps(ctx):
    await approve(ctx)
    invoice=await ctx[0].invoices.find_one({"_id":ctx[3]})
    await ctx[0].invoices.update_one({"_id":ctx[3]},{"$unset":{"paymentChase":""}})
    await ctx[6].run_for_organization(ctx[1])
    assert await ctx[0].messages.count_documents({}) == 1
    invoice=await ctx[0].invoices.find_one({"_id":ctx[3]})
    assert invoice["paymentChase"]["generation"]
    await ctx[6].process(ctx[3],ctx[1])
    assert await ctx[0].messages.count_documents({}) == 1

@pytest.mark.asyncio
async def test_owner_collected_stops_chase_without_inventing_ledger_money(ctx):
    await approve(ctx)
    service=PaymentFollowUpService(notify_fn=ctx[7],create_activity_fn=AsyncMock())
    assert await service.handle_owner_reply(ctx[1],"B4 collected")
    await ctx[6].process(ctx[3],ctx[1])
    assert await ctx[0].payments.count_documents({}) == 0
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["paymentChase"]["state"] == "stopped"

async def settled(ctx, text, quoted=None, **extra):
    """(whether it was taken as a payment answer, whether the booking is settled, what the owner was told)."""
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":{"paymentPromptMessageId":"PAY-1",**extra}})
    service=PaymentFollowUpService(notify_fn=ctx[7],send_to_client_fn=AsyncMock(),create_activity_fn=AsyncMock(),
        now_fn=lambda:ctx[5][0])
    handled=await service.handle_owner_reply(ctx[1],text,quoted_message_id=quoted)
    conv=await ctx[0].conversations.find_one({"_id":ctx[2]})
    said=ctx[7].call_args.kwargs["text"] if ctx[7].call_args else ""
    return handled, bool(conv.get("paymentSettledAt")), said

@pytest.mark.asyncio
@pytest.mark.parametrize("text,quoted",[
    ("received","PAY-1"),("Yes","PAY-1"),("Payment received!","PAY-1"),("Riya received",None),("riya paid",None),
])
async def test_owner_answers_received_without_a_code(ctx,text,quoted):
    assert (await settled(ctx,text,quoted))[:2] == (True,True)

@pytest.mark.asyncio
@pytest.mark.parametrize("text,quoted",[
    ("pending","PAY-1"),("no","PAY-1"),("not received","PAY-1"),("not yet received","PAY-1"),
    ("hasn't paid","PAY-1"),("hasnt paid","PAY-1"),("Riya not received",None),("Riya pending",None),
])
async def test_owner_answers_not_received_without_a_code(ctx,text,quoted):
    assert (await settled(ctx,text,quoted))[:2] == (True,False)
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]})).get("paymentChase")

@pytest.mark.asyncio
@pytest.mark.parametrize("text",["half received","will be paid","ok thanks"])
async def test_an_unclear_answer_about_money_is_asked_again(ctx,text):
    handled,done,said=await settled(ctx,text,"PAY-1")
    assert (handled,done) == (True,False)
    assert said == "Riya: please reply with just *received* or *pending*."

def test_a_name_ending_in_nt_is_not_read_as_not():
    from app.payment_followup import parse_payment_answer
    assert parse_payment_answer("Vincent received") == {"name":"Vincent","collected":True}

@pytest.mark.asyncio
async def test_a_bare_word_never_settles_a_booking(ctx):
    handled,done,said=await settled(ctx,"received")
    assert (handled,done) == (True,False)
    assert "Which booking is this for?\n• Riya" in said

@pytest.mark.asyncio
@pytest.mark.parametrize("text,quoted",[
    ("received","ANOTHER"),("Asha paid",None),("I have paid",None),("parcel received",None),("yes",None),
])
async def test_ordinary_talk_is_not_a_payment_answer(ctx,text,quoted):
    assert await settled(ctx,text,quoted) == (False,False,"")

@pytest.mark.asyncio
async def test_two_bookings_with_one_name_are_never_guessed_between(ctx):
    await ctx[0].conversations.insert_one({**ctx[4],"_id":ObjectId(),"paymentPromptCode":"C5"})
    handled,done,said=await settled(ctx,"Riya received")
    assert (handled,done) == (True,False) and "Which booking" in said

@pytest.mark.asyncio
async def test_legacy_booking_without_invoice_keeps_one_reminder(ctx):
    await ctx[0].invoices.delete_one({"_id":ctx[3]})
    send=AsyncMock()
    service=PaymentFollowUpService(notify_fn=ctx[7],send_to_client_fn=send,create_activity_fn=AsyncMock())
    assert await service.handle_owner_reply(ctx[1],"B4 pending")
    assert await service.handle_owner_reply(ctx[1],"B4 pending")
    send.assert_awaited_once()

@pytest.mark.asyncio
async def test_internal_gateway_requires_service_key_before_tenant_access(ctx,monkeypatch):
    from app.routers import payment_gateway
    monkeypatch.setattr(settings,"whatsapp_gateway_service_key","synthetic-service-key")
    fake=AsyncMock()
    fake.handle_owner_reply.return_value=True
    monkeypatch.setattr(payment_gateway,"get_payment_follow_up_service",lambda:fake)
    payload={"organizationId":str(ctx[1]),"text":"B4 pending"}
    with TestClient(app) as client:
        assert client.post("/internal/v1/payments/owner-reply",json=payload).status_code == 401
        response=client.post("/internal/v1/payments/owner-reply",json=payload,
            headers={"X-Service-Key":"synthetic-service-key"})
        assert response.status_code == 200, response.text
    fake.handle_owner_reply.assert_awaited_once()

@pytest.mark.asyncio
async def test_ambiguous_owner_code_does_not_choose_arbitrary_booking(ctx):
    await ctx[0].conversations.insert_one({**ctx[4], "_id":ObjectId()})
    send=AsyncMock()
    service=PaymentFollowUpService(notify_fn=ctx[7],send_to_client_fn=send)
    assert await service.handle_owner_reply(ctx[1],"B4 pending")
    send.assert_not_awaited()
    assert await ctx[0].messages.count_documents({}) == 0
    assert "more than one booking" in ctx[7].call_args.kwargs["text"]

@pytest.mark.asyncio
async def test_non_payment_transfer_promise_does_not_postpone_collection(ctx):
    await approve(ctx)
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":{"lastLeadCommitment":{
        "direction":"await_lead","quote":"I will transfer the photos tomorrow",
        "dueAt":ctx[5][0]+timedelta(days=5),"key":"photo-transfer"}}})
    await ctx[6].process(ctx[3],ctx[1])
    assert "promiseDate" not in (await ctx[0].invoices.find_one({"_id":ctx[3]}))

@pytest.mark.asyncio
async def test_late_commitment_extraction_recovers_a_superseded_message(ctx):
    await approve(ctx); msg=await pending(ctx)
    await ctx[0].messages.update_one({"_id":msg["_id"]},{"$set":{
        "status":"failed_permanent","lastDeliveryError":"superseded_by_inbound"}})
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":{"lastInboundAt":ctx[5][0]}})
    await ctx[6].process(ctx[3],ctx[1])
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["paymentChase"]["state"] == "active"
    await ctx[0].conversations.update_one({"_id":ctx[2]},{"$set":{"lastLeadCommitment":{
        "direction":"await_lead","quote":"I will pay next week","key":"extracted-after-delivery",
        "dueAt":ctx[5][0]+timedelta(days=7)}}})
    await ctx[6].process(ctx[3],ctx[1])
    assert await ctx[0].messages.count_documents({}) == 1
    assert (await ctx[0].invoices.find_one({"_id":ctx[3]}))["promiseDate"]

@pytest.mark.asyncio
async def test_invoice_api_exposes_promise_and_sequence_status_without_leases(ctx):
    from app.invoice_serializer import serialize_invoice
    await approve(ctx)
    invoice=await ctx[0].invoices.find_one({"_id":ctx[3]})
    data=serialize_invoice(invoice)
    assert data["paymentFollowUp"]["state"] == "active"
    assert data["paymentFollowUp"]["remindersSent"] == 0
    assert "leaseToken" not in str(data) and "generation" not in str(data)

@pytest.mark.asyncio
async def test_cli_submits_only_one_test_call(monkeypatch):
    from app import payment_call_test

    config = SimpleNamespace(
        payment_recovery_test_calls_enabled=True,
        payment_recovery_calls_enabled=False,
        voicelink_api_token="test",
        voicelink_payment_did="919123456789",
        voicelink_payment_media_url="wss://test.example/api/v1/payment-recovery-calls/media",
    )
    monkeypatch.setattr(payment_call_test, "settings", config)
    monkeypatch.setattr(payment_call_test, "voice_ready", lambda: True)
    redis = AsyncMock()
    redis.get.return_value = b"media_connected"
    monkeypatch.setattr(payment_call_test.cache, "get_client", lambda: redis)
    client = SimpleNamespace(place_call=AsyncMock(return_value="321"))
    monkeypatch.setattr(payment_call_test, "VoiceLinkClient", lambda **_: client)

    await payment_call_test.run_test("+919123456789")
    client.place_call.assert_awaited_once()
    sent = client.place_call.await_args.kwargs
    assert sent["to_number"] == "+919123456789"
    claim, status = payment_call_test.test_ticket_keys(sent["media_ticket"])
    redis.set.assert_awaited_once_with(claim, "authorized", ex=180, nx=True)
    redis.get.assert_awaited_once_with(status)


@pytest.mark.asyncio
async def test_voicelink_refusal_includes_the_providers_reason():
    import httpx
    from app.voicelink_client import VoiceLinkClient, VoiceLinkError

    transport = httpx.MockTransport(lambda request: httpx.Response(
        402, json={"status": False, "message": "Insufficient wallet balance <b>"}))
    client = VoiceLinkClient(token="test", did="919000000000", media_url="wss://test.example/media",
                             transport=transport)
    with pytest.raises(VoiceLinkError) as caught:
        await client.place_call(to_number="+919123456789", media_ticket="ticket")
    assert str(caught.value) == "VoiceLink returned HTTP 402. VoiceLink says: Insufficient wallet balance b"
