"""
AI credits: the ledger, actions, workers and the workspace's own key.

Covers the spec's test list for the billing core: the one-time grant, concurrent spending,
retries and crashes without double charges, the automation limit, mode switches with queued
work, "never fall back from a customer key", key redaction and token normalization.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta

import httpx
import pytest
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient
from pymongo.errors import DuplicateKeyError

from app import ai_billing, ai_provider_keys, db
from app.ai_billing_config import save_config
from app.ai_usage import EVENTS, from_brain_report, normalize_usage
from app.config import settings


SECRET_KEY = "sk-test-SYNTHETIC-not-a-real-key-0001"


@pytest.fixture
def database(monkeypatch):
    database = AsyncMongoMockClient().ai_billing_test
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(settings, "ai_welcome_credits", 100)
    return database


async def _workspace(database, credits: int = 100) -> ObjectId:
    org = ObjectId()
    await database.organizations.insert_one({"_id": org, "name": "Synthetic Studio", "status": "active"})
    await ai_billing.ensure_indexes(database)
    await ai_billing.create_account_with_welcome_grant(org, database=database)
    if credits != 100:
        await database[ai_billing.ACCOUNTS].update_one({"_id": org}, {"$set": {"free": credits}})
    return org


def _ok(tokens_in=100, tokens_out=20, provider="managed", model="m"):
    usage = normalize_usage("openai", {"prompt_tokens": tokens_in, "completion_tokens": tokens_out})
    return {"status": "ok", "usage": usage, "provider": provider, "model": model, "attempt": 1, "errorCode": None}


def _error(code="PROVIDER_UNAVAILABLE"):
    from app.ai_usage import empty_usage

    return {"status": "error", "usage": empty_usage(), "provider": "managed", "model": "m", "attempt": 1,
            "errorCode": code}


async def _balance(database, org) -> int:
    return ai_billing.available(await ai_billing.get_account(org, database=database))


# ---------------------------------------------------------------------------------------------
# The welcome grant
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_welcome_grant_is_once_per_workspace(database):
    org = await _workspace(database)
    assert await _balance(database, org) == 100
    with pytest.raises(DuplicateKeyError):
        await ai_billing.create_account_with_welcome_grant(org, database=database)
    # Switching mode, setting a limit and an operator grant never add another welcome grant.
    await ai_billing.set_automation_limit(org, 50, database=database)
    await ai_billing.set_mode(org, ai_billing.MANAGED, database=database)
    grants = await database[ai_billing.LEDGER].count_documents({"organizationId": org, "type": "welcome_grant"})
    assert grants == 1
    assert await _balance(database, org) == 100


@pytest.mark.asyncio
async def test_existing_workspace_is_unmetered_until_an_operator_decides(database):
    legacy = ObjectId()
    account = await ai_billing.get_account(legacy, database=database)
    assert account["metering"] == ai_billing.LEGACY and not ai_billing.is_metered(account)
    async with ai_billing.ai_action(legacy, "reply_suggestion") as action:
        await action.before_call()
        await action.record([_ok()], source="test")
    assert await database[ai_billing.LEDGER].count_documents({"organizationId": legacy}) == 0
    # The usage is still recorded, so analytics are complete from the tracking start date.
    assert await database[EVENTS].count_documents({"organizationId": legacy}) == 1


@pytest.mark.asyncio
async def test_operator_grant_is_idempotent_per_key(database):
    org = await _workspace(database)
    actor = ObjectId()
    _, replayed = await ai_billing.operator_grant(org, credits=25, reason="Pilot", idempotency_key="grant-0001",
                                                  actor_id=actor, database=database)
    assert not replayed
    _, replayed = await ai_billing.operator_grant(org, credits=25, reason="Pilot", idempotency_key="grant-0001",
                                                  actor_id=actor, database=database)
    assert replayed
    assert await _balance(database, org) == 125


# ---------------------------------------------------------------------------------------------
# Reserve, settle, release
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_success_charges_once_and_failure_releases(database):
    org = await _workspace(database, credits=5)
    async with ai_billing.ai_action(org, "reply_suggestion") as action:
        await action.before_call()
        assert await _balance(database, org) == 4  # held
        await action.record([_ok()], source="test")
    assert await _balance(database, org) == 4

    with pytest.raises(RuntimeError):
        async with ai_billing.ai_action(org, "reply_suggestion") as action:
            await action.before_call()
            await action.record([_error()], source="test")
            raise RuntimeError("provider down")
    assert await _balance(database, org) == 4  # released, not charged
    statuses = sorted([row["status"] async for row in database[ai_billing.ACTIONS].find({"organizationId": org})])
    assert statuses == ["released", "settled"]


@pytest.mark.asyncio
async def test_retries_inside_one_action_are_one_charge_and_every_attempt_is_logged(database):
    org = await _workspace(database, credits=5)
    async with ai_billing.ai_action(org, "lead_reply") as action:
        await action.before_call()
        # The provider failed twice and then answered: three billed-by-provider requests, one action.
        await action.record([_error("PROVIDER_RATE_LIMITED"), _error(), _ok()], source="test")
    assert await _balance(database, org) == 4
    events = [row async for row in database[EVENTS].find({"organizationId": org})]
    assert [row["status"] for row in events] == ["error", "error", "ok"]
    assert len({row["actionId"] for row in events}) == 1


@pytest.mark.asyncio
async def test_duplicate_event_joins_the_settled_action_without_paying_again(database):
    org = await _workspace(database, credits=5)
    for _ in range(3):  # a redelivered webhook, a retried job
        async with ai_billing.ai_action(org, "follow_up", key="nurture:conv:1:1", trigger=ai_billing.AUTOMATION) as action:
            await action.before_call()
            await action.record([_ok()], source="test")
    assert await _balance(database, org) == 4
    assert await database[ai_billing.ACTIONS].count_documents({"organizationId": org}) == 1


@pytest.mark.asyncio
async def test_released_action_is_reopened_by_its_retry(database):
    org = await _workspace(database, credits=5)
    with pytest.raises(RuntimeError):
        async with ai_billing.ai_action(org, "follow_up", key="promise:p1") as action:
            await action.before_call()
            raise RuntimeError("crash before the provider answered")
    assert await _balance(database, org) == 5
    async with ai_billing.ai_action(org, "follow_up", key="promise:p1") as action:
        await action.before_call()
        await action.record([_ok()], source="test")
    assert await _balance(database, org) == 4
    row = await database[ai_billing.ACTIONS].find_one({"organizationId": org})
    assert row["status"] == "settled" and row["attempt"] == 1


@pytest.mark.asyncio
async def test_concurrent_spending_never_overdraws(database):
    org = await _workspace(database, credits=3)

    async def one():
        try:
            async with ai_billing.ai_action(org, "reply_suggestion") as action:
                await action.before_call()
                await asyncio.sleep(0)
                await action.record([_ok()], source="test")
            return "ok"
        except ai_billing.PausedError as paused:
            return paused.code

    results = await asyncio.gather(*(one() for _ in range(10)))
    assert results.count("ok") == 3
    assert results.count("AI_CREDITS_EXHAUSTED") == 7
    assert await _balance(database, org) == 0
    charged = await database[ai_billing.LEDGER].count_documents({"organizationId": org, "type": "charge"})
    assert charged == 3


@pytest.mark.asyncio
async def test_crashed_worker_hold_is_released_or_settled_by_the_sweeper(database):
    org = await _workspace(database, credits=5)
    stranded, _ = await ai_billing.begin_action(org, "summary", database=database)
    answered, _ = await ai_billing.begin_action(org, "summary", database=database)
    await ai_billing.note_calls(answered, calls=1, ok_calls=1, usage_missing=False, database=database)
    past = db.utc_now() - timedelta(seconds=1)
    await database[ai_billing.ACTIONS].update_many({"organizationId": org}, {"$set": {"expiresAt": past}})
    assert await _balance(database, org) == 3
    await ai_billing.sweep_expired(database=database)
    assert (await database[ai_billing.ACTIONS].find_one({"_id": stranded["_id"]}))["status"] == "released"
    assert (await database[ai_billing.ACTIONS].find_one({"_id": answered["_id"]}))["status"] == "settled"
    assert await _balance(database, org) == 4


@pytest.mark.asyncio
async def test_zero_priced_screening_still_needs_a_balance(database):
    org = await _workspace(database, credits=0)
    with pytest.raises(ai_billing.PausedError) as paused:
        async with ai_billing.ai_action(org, "lead_screening"):
            pass
    assert paused.value.code == "AI_CREDITS_EXHAUSTED"
    assert paused.value.status_code == 402


@pytest.mark.asyncio
async def test_configured_price_is_charged(database):
    org = await _workspace(database, credits=10)
    await save_config(rates={"proposal": 5}, packs=None, expected_revision=0, actor={"_id": ObjectId()},
                      database=database)
    async with ai_billing.ai_action(org, "proposal") as action:
        await action.before_call()
        await action.record([_ok()], source="test")
    assert await _balance(database, org) == 5


# ---------------------------------------------------------------------------------------------
# Automation limit
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_automation_limit_pauses_automations_but_not_people(database):
    org = await _workspace(database, credits=50)
    await ai_billing.set_automation_limit(org, 2, database=database)
    for index in range(2):
        async with ai_billing.ai_action(org, "follow_up", key=f"n{index}", trigger=ai_billing.AUTOMATION) as action:
            await action.before_call()
            await action.record([_ok()], source="test")
    with pytest.raises(ai_billing.PausedError) as paused:
        async with ai_billing.ai_action(org, "follow_up", key="n3", trigger=ai_billing.AUTOMATION):
            pass
    assert paused.value.code == "AI_AUTOMATION_LIMIT_REACHED"
    async with ai_billing.ai_action(org, "reply_suggestion", trigger=ai_billing.INTERACTIVE) as action:
        await action.before_call()
        await action.record([_ok()], source="test")
    account = await ai_billing.get_account(org, database=database)
    assert ai_billing.automation_used(account) == 2
    assert ai_billing.paused_reason(account, None) == "automation_limit"


@pytest.mark.asyncio
async def test_released_automation_gives_its_limit_back(database):
    org = await _workspace(database, credits=50)
    await ai_billing.set_automation_limit(org, 1, database=database)
    with pytest.raises(RuntimeError):
        async with ai_billing.ai_action(org, "follow_up", key="a", trigger=ai_billing.AUTOMATION) as action:
            await action.before_call()
            raise RuntimeError("no answer")
    async with ai_billing.ai_action(org, "follow_up", key="b", trigger=ai_billing.AUTOMATION) as action:
        await action.before_call()
        await action.record([_ok()], source="test")


# ---------------------------------------------------------------------------------------------
# The workspace's own key
# ---------------------------------------------------------------------------------------------

def _provider_transport(status: int = 200, seen: list | None = None):
    def respond(request):
        if seen is not None:
            seen.append(request)
        if request.url.path.endswith("/messages"):
            return httpx.Response(status, json={"content": [{"type": "text", "text": "connected"}],
                                                "stop_reason": "end_turn",
                                                "usage": {"input_tokens": 9, "output_tokens": 2}})
        return httpx.Response(status, json={"choices": [{"message": {"content": "connected"}, "finish_reason": "stop"}],
                                            "usage": {"prompt_tokens": 9, "completion_tokens": 2}})
    return httpx.MockTransport(respond)


@pytest.mark.asyncio
async def test_key_is_encrypted_and_never_returned(database):
    org = await _workspace(database)
    async with httpx.AsyncClient(transport=_provider_transport()) as client:
        record = await ai_provider_keys.save_key(org, provider="openai", api_key=SECRET_KEY, actor_id=ObjectId(),
                                                 client=client, database=database)
    stored = await database[ai_provider_keys.KEYS].find_one({"_id": org})
    assert SECRET_KEY not in repr(stored)
    public = ai_provider_keys.serialize_key(record)
    assert SECRET_KEY not in repr(public) and public["last4"] == SECRET_KEY[-4:]
    route = await ai_provider_keys.resolve_route(org, "reply_suggestion", database=database)
    assert route["apiKey"] == SECRET_KEY  # decrypted only for the request itself
    audit = [row async for row in database.auditlogs.find({"organizationId": org})]
    assert audit and SECRET_KEY not in repr(audit)
    events = [row async for row in database[EVENTS].find({"organizationId": org})]
    assert events and SECRET_KEY not in repr(events)


@pytest.mark.asyncio
async def test_failed_replacement_key_keeps_the_working_one(database):
    org = await _workspace(database)
    async with httpx.AsyncClient(transport=_provider_transport()) as client:
        await ai_provider_keys.save_key(org, provider="openai", api_key=SECRET_KEY, actor_id=ObjectId(),
                                        client=client, database=database)
    async with httpx.AsyncClient(transport=_provider_transport(status=401)) as client:
        with pytest.raises(Exception) as failure:
            await ai_provider_keys.save_key(org, provider="anthropic", api_key="sk-ant-SYNTHETIC-bad-key-000002",
                                            actor_id=ObjectId(), client=client, database=database)
    assert failure.value.detail["error"]["code"] == "AI_KEY_TEST_FAILED"
    assert "rejected this API key" in failure.value.detail["error"]["message"]
    route = await ai_provider_keys.resolve_route(org, "reply_suggestion", database=database)
    assert route["provider"] == "openai" and route["apiKey"] == SECRET_KEY


@pytest.mark.asyncio
async def test_byok_mode_spends_no_credits_and_requires_a_key(database):
    org = await _workspace(database, credits=7)
    await ai_billing.set_mode(org, ai_billing.BYOK, database=database)
    with pytest.raises(ai_billing.PausedError) as paused:
        async with ai_billing.ai_action(org, "reply_suggestion"):
            pass
    assert paused.value.code == "AI_KEY_MISSING"
    async with httpx.AsyncClient(transport=_provider_transport()) as client:
        await ai_provider_keys.save_key(org, provider="anthropic", api_key="sk-ant-SYNTHETIC-good-key-0003",
                                        actor_id=ObjectId(), client=client, database=database)
    async with ai_billing.ai_action(org, "reply_suggestion") as action:
        await action.before_call()
        assert action.byok and action.route["provider"] == "anthropic"
        await action.record([_ok(provider="anthropic")], source="test")
    assert await _balance(database, org) == 7  # balance kept across the mode change, nothing spent
    event = await database[EVENTS].find_one({"organizationId": org, "feature": "reply_suggestion"})
    assert event["billingMode"] == "byok" and event["totalTokens"] == 120


@pytest.mark.asyncio
async def test_customer_key_failure_never_falls_back_to_vistaar(database, monkeypatch):
    """A rejected customer key fails the draft and marks the key; Vistaar's provider is not called."""
    from app import ai_draft

    org = await _workspace(database)
    async with httpx.AsyncClient(transport=_provider_transport()) as client:
        await ai_provider_keys.save_key(org, provider="openai", api_key=SECRET_KEY, actor_id=ObjectId(),
                                        client=client, database=database)
    await ai_billing.set_mode(org, ai_billing.BYOK, database=database)
    monkeypatch.setattr(settings, "ai_provider", "anthropic")
    monkeypatch.setattr(settings, "anthropic_api_key", "vistaar-managed-key-SYNTHETIC")
    seen: list[httpx.Request] = []
    real_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient",
                        lambda **kwargs: real_client(transport=_provider_transport(status=401, seen=seen), **kwargs))
    with pytest.raises(Exception) as failure:
        async with ai_billing.ai_action(org, "reply_suggestion") as action:
            await action.before_call()
            await ai_draft.DefaultAiProvider().generate_reply_draft(system_prompt="Facts", thread_text="Hi",
                                                                     route=action.route)
    assert failure.value.detail["error"]["code"] == "AI_PROVIDER_ERROR"
    assert seen and all(request.url.host == "api.openai.com" for request in seen)
    assert all("vistaar-managed-key" not in request.headers.get("authorization", "") for request in seen)


@pytest.mark.asyncio
async def test_mode_switch_while_work_is_queued_reruns_under_the_new_mode(database):
    org = await _workspace(database, credits=5)
    with pytest.raises(ai_billing.PausedError) as paused:
        async with ai_billing.ai_action(org, "follow_up", key="queued-1", trigger=ai_billing.AUTOMATION) as action:
            await ai_billing.set_mode(org, ai_billing.BYOK, database=database)  # switched before the call
            await action.before_call()
    assert paused.value.code == "AI_MODE_CHANGED"
    assert await _balance(database, org) == 5  # the hold went back


@pytest.mark.asyncio
async def test_paused_promise_follow_up_is_recorded_as_paused_not_failed(database):
    """A promise that comes due while AI is paused is skipped on the lead's timeline, visibly."""
    from app.follow_up_channel import FollowUpChannel
    from app.promise_follow_up import PromiseFollowUpService

    org = await _workspace(database, credits=0)
    conversation = {"_id": ObjectId(), "organizationId": org, "stage": "contacted", "aiAutomationEnabled": True,
                    "promisedFollowUpAt": db.utc_now(), "aiFacts": {}}
    skips, called = [], []

    async def claim(**_kwargs):
        return conversation

    async def get_followup(*args, **kwargs):
        called.append(args)
        return {"message": "hello"}

    async def no_messages(**_kwargs):
        return []

    async def context(**_kwargs):
        return {}

    async def connected(*_args):
        return FollowUpChannel()

    service = PromiseFollowUpService(get_followup=get_followup, resolve_channel=connected)
    service._claim_promised_follow_up = claim
    service._find_messages_by_conversation_cursor = no_messages
    service._build_ai_brain_context = context

    async def record_skip(claimed, reason, due_at):
        skips.append(reason)

    service._record_skip = record_skip
    outcome = await service._process_conversation(conversation, db.utc_now())
    assert outcome == "skipped" and skips == ["ai_paused"] and called == []


# ---------------------------------------------------------------------------------------------
# Token normalization
# ---------------------------------------------------------------------------------------------

def test_anthropic_cache_tokens_are_part_of_input_once():
    usage = normalize_usage("anthropic", {"input_tokens": 100, "output_tokens": 40, "cache_read_input_tokens": 300,
                                          "cache_creation_input_tokens": 50})
    assert usage["inputTokens"] == 450
    assert usage["cachedInputTokens"] == 300 and usage["cacheWriteTokens"] == 50
    assert usage["totalTokens"] == 490 and usage["usageReported"] is True


def test_openai_cached_and_reasoning_tokens_are_not_double_counted():
    usage = normalize_usage("openai", {"prompt_tokens": 1000, "completion_tokens": 300,
                                       "prompt_tokens_details": {"cached_tokens": 600},
                                       "completion_tokens_details": {"reasoning_tokens": 200}})
    assert usage["inputTokens"] == 1000 and usage["cachedInputTokens"] == 600
    assert usage["outputTokens"] == 300 and usage["reasoningTokens"] == 200
    assert usage["totalTokens"] == 1300


def test_openrouter_reported_cost_is_kept_as_provider_reported():
    usage = normalize_usage("openrouter", {"prompt_tokens": 10, "completion_tokens": 5, "cost": 0.00042})
    assert usage["providerCost"] == {"amount": 0.00042, "currency": "USD"}


def test_missing_usage_is_not_zero():
    usage = normalize_usage("openai", None)
    assert usage["usageReported"] is False and usage["totalTokens"] is None


def test_brain_report_is_revalidated_not_trusted():
    # The brain reports normalized fields; crm-api re-checks them. A cached count larger than the
    # input it is part of is clamped, and anything that is not a token count is dropped.
    usage = from_brain_report({"usageReported": True, "inputTokens": 5, "outputTokens": 1, "cachedInputTokens": 9,
                               "prompt": "must not be kept"})
    assert usage["totalTokens"] == 6 and usage["cachedInputTokens"] == 5
    assert "must not be kept" not in repr(usage)
    assert from_brain_report({"usageReported": True, "inputTokens": "lots"})["usageReported"] is False


def test_ledger_rows_report_the_total_balance_after_each_entry():
    from app.ai_usage_analytics import serialize_ledger_row

    row = {"_id": ObjectId(), "type": "charge", "feature": "reply_suggestion", "credits": -1,
           "balanceAfter": {"free": 97, "purchased": 3}}
    assert serialize_ledger_row(row)["balanceAfter"] == 100
    assert serialize_ledger_row({**row, "balanceAfter": None})["balanceAfter"] is None
