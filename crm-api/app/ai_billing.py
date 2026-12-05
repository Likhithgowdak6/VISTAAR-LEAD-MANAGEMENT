"""
AI credit accounts, the credit ledger, and the reserve -> settle / release lifecycle of an AI action.

THE MODEL
---------
A workspace has ONE billing account (`ai_billing_accounts`, _id = organization id) holding:

  - `mode`       "managed" (Vistaar's provider credentials, spends credits) or "byok" (the
                 customer's own key; the provider bills them; zero credits). Exactly one is active.
  - `metering`   "credits" (enforced) or "legacy". Every workspace created after this feature gets
                 an account at signup, metered, with the one-time welcome grant. A workspace that
                 existed before has no account; it reads as legacy - AI keeps working unmetered, its
                 usage is still recorded - until an operator moves it. Nobody loses AI on deploy.
  - `free`, `purchased`  the two credit buckets. Spending takes free credits first. `purchased` may
                 go negative after a refund or chargeback reverses credits that were already spent.
  - `automationLimit`, `automationMonth`, `automationCredits`  the optional monthly cap a workspace
                 admin sets on credits spent by automations (not by people clicking buttons).
  - `version`    bumped on every write; the compare-and-set token outside a transaction.

Every change to a balance writes a row to `ai_credit_ledger` with a per-workspace UNIQUE
`idempotencyKey` and the balances after. That key is what makes every operation exactly-once: a
replayed grant, a duplicate webhook, a retried reservation all collide on it and change nothing.

AN ACTION (`ai_actions`) is one customer-facing thing the AI does - one suggested reply, one
assistant question, one AI reply to a lead - however many provider requests it takes. It is
charged ONCE, at its rate-card price:

    begin    -> managed+metered: credits RESERVED (taken off the balance, held on the action)
    success  -> SETTLED the first time any provider request in it succeeds (hold becomes charge)
    no success when it ends -> RELEASED (hold returned to the same buckets)
    abandoned (crash) -> the sweeper releases it after AI_ACTION_TTL_SECONDS, flagged `expired`

Every provider request inside the action, retries included, is logged in `ai_usage_events` with
its own tokens, so a retried request is visible in analytics and in Vistaar's cost - and still
costs the customer nothing extra. A duplicate event (the same inbound message processed twice, a
job re-run after a crash) arrives with the same action key and attaches to the existing action
instead of reserving again.

CONCURRENCY. Every balance change runs in a MongoDB transaction (`saas.atomic`): two requests
reserving against the last credit conflict at the account document, the loser retries, re-reads
the balance and is refused. Outside a transaction (the test driver only) the same logic holds
through the `version` compare-and-set, and every write that claims an idempotency key happens
BEFORE the balance changes, so a replay can never apply twice.
"""
from __future__ import annotations

import asyncio
import logging
import secrets
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncIterator, Callable
from zoneinfo import ZoneInfo

from bson import ObjectId
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from app import db
from app.ai_billing_config import AUTOMATION, FEATURES, INTERACTIVE, load_config, price_of
from app.config import settings
from app.saas import atomic

logger = logging.getLogger(__name__)

ACCOUNTS = "ai_billing_accounts"
LEDGER = "ai_credit_ledger"
ACTIONS = "ai_actions"

MANAGED, BYOK = "managed", "byok"
METERED, LEGACY = "credits", "legacy"
MODES = (MANAGED, BYOK)

OPEN, SETTLED, RELEASED = "open", "settled", "released"


# ---------------------------------------------------------------------------------------------
# Errors. Every refusal carries a stable code the frontend turns into "Buy credits" / "Use my
# API key", and never a provider's own message.
# ---------------------------------------------------------------------------------------------

# The refusals a customer resolves by topping up, raising the limit or fixing their key. The
# frontend answers these with "Buy credits" / "Use my API key".
PAUSE_CODES = ("AI_CREDITS_EXHAUSTED", "AI_AUTOMATION_LIMIT_REACHED", "AI_KEY_MISSING", "AI_KEY_INVALID")
# What a background job treats as "wait and try on a later run", not as a failure: the pauses
# above, plus a mode switch mid-job (the work reruns under the new mode) and a customer key that
# cannot be used yet. A busy ledger is NOT here - that is a transient failure and retries normally.
WAIT_CODES = PAUSE_CODES + ("AI_MODE_CHANGED", "AI_KEY_UNREADABLE", "AI_BYOK_UNAVAILABLE")


class BillingError(HTTPException):
    """An HTTPException (so routes answer with the usual error JSON) that carries its code."""

    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None) -> None:
        super().__init__(status_code=status, detail={"error": {"code": code, "message": message,
                                                              "details": details or None}})
        self.code = code


class PausedError(BillingError):
    """AI work this workspace cannot run right now. Background jobs skip and try again later."""


def billing_error(status: int, code: str, message: str, **details: Any) -> BillingError:
    kind = PausedError if code in WAIT_CODES else BillingError
    return kind(status, code, message, details)


def credits_exhausted(feature: str, price: int, available: int) -> HTTPException:
    message = ("This workspace has run out of AI credits. Buy credits or connect your own API key to keep using AI."
               if settings.ai_credit_purchases_enabled else
               "This workspace has used its free AI credits. Connect your own API key to keep using AI. "
               "Replying by hand still works.")
    return billing_error(402, "AI_CREDITS_EXHAUSTED", message,
                         feature=feature, credits=price, balance=available, reason="credits")


def automation_limit_reached(feature: str, limit: int) -> HTTPException:
    return billing_error(402, "AI_AUTOMATION_LIMIT_REACHED",
                         "This workspace has reached its monthly credit limit for AI automations. "
                         "Raise the limit, or connect your own API key.",
                         feature=feature, limit=limit, reason="automation_limit")


# ---------------------------------------------------------------------------------------------
# Time
# ---------------------------------------------------------------------------------------------

def month_key(moment: datetime | None = None) -> str:
    """The automation-limit month, in the business's own timezone - not UTC."""
    moment = moment or db.utc_now()
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(ZoneInfo(settings.whatsapp_business_timezone)).strftime("%Y-%m")


def _utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


# ---------------------------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------------------------

def _database(database=None):
    return database if database is not None else db.get_database()


def default_account(organization_id: ObjectId) -> dict[str, Any]:
    return {
        "_id": organization_id, "mode": MANAGED, "metering": LEGACY, "free": 0, "purchased": 0,
        "version": 0, "automationLimit": None, "automationMonth": None, "automationCredits": 0,
        "welcomeGrant": None, "createdAt": None, "updatedAt": None, "stored": False,
    }


async def get_account(organization_id: ObjectId, *, database=None, session=None) -> dict[str, Any]:
    """The stored account, or the legacy default a workspace has until something is written."""
    stored = await _database(database)[ACCOUNTS].find_one({"_id": organization_id}, session=session)
    if not stored:
        return default_account(organization_id)
    account = {**default_account(organization_id), **stored, "stored": True}
    return account


async def _load_for_update(organization_id: ObjectId, database, session) -> dict[str, Any]:
    """The account, creating the legacy default first so there is a document to compare-and-set."""
    collection = database[ACCOUNTS]
    stored = await collection.find_one({"_id": organization_id}, session=session)
    if stored:
        return {**default_account(organization_id), **stored, "stored": True}
    now = db.utc_now()
    seed = {key: value for key, value in default_account(organization_id).items() if key != "stored"}
    seed.update({"createdAt": now, "updatedAt": now})
    try:
        await collection.update_one({"_id": organization_id}, {"$setOnInsert": seed}, upsert=True, session=session)
    except DuplicateKeyError:
        pass
    stored = await collection.find_one({"_id": organization_id}, session=session)
    return {**default_account(organization_id), **stored, "stored": True}


def available(account: dict[str, Any]) -> int:
    return int(account.get("free") or 0) + int(account.get("purchased") or 0)


def is_metered(account: dict[str, Any]) -> bool:
    return account.get("metering") == METERED and settings.ai_credits_enforced


class _Busy(Exception):
    pass


async def _cas_account(organization_id: ObjectId, compute: Callable[[dict[str, Any]], dict[str, Any]],
                       database, session) -> tuple[dict[str, Any], dict[str, Any]]:
    """
    Apply `compute(account) -> changes` with a version compare-and-set. Returns (before, after).
    `compute` raises to refuse (insufficient credits and the like).
    """
    for _ in range(40):
        before = await _load_for_update(organization_id, database, session)
        changes = compute(before)
        result = await database[ACCOUNTS].update_one(
            {"_id": organization_id, "version": before["version"]},
            {"$set": {**changes, "updatedAt": db.utc_now()}, "$inc": {"version": 1}},
            session=session,
        )
        if result.matched_count:
            return before, {**before, **changes, "version": before["version"] + 1}
        if session is not None:
            # Inside a transaction a lost race surfaces as a write conflict the driver retries;
            # reaching here means something else moved the document - start the transaction over.
            raise _Busy()
        await asyncio.sleep(0.001)
    raise _Busy()


def _ledger_row(organization_id: ObjectId, *, key: str, kind: str, before: dict[str, Any],
                after: dict[str, Any], **fields: Any) -> dict[str, Any]:
    free_delta = int(after.get("free") or 0) - int(before.get("free") or 0)
    purchased_delta = int(after.get("purchased") or 0) - int(before.get("purchased") or 0)
    return {
        "_id": ObjectId(), "organizationId": organization_id, "idempotencyKey": key, "type": kind,
        "credits": free_delta + purchased_delta, "free": free_delta, "purchased": purchased_delta,
        "balanceAfter": {"free": int(after.get("free") or 0), "purchased": int(after.get("purchased") or 0)},
        "createdAt": db.utc_now(), **fields,
    }


async def _run(body, *, retries: int = 6):
    """`saas.atomic` with a bounded retry for the compare-and-set race outside the driver's own."""
    for attempt in range(retries):
        try:
            return await atomic(body)
        except _Busy:
            await asyncio.sleep(0.005 * (attempt + 1))
    raise billing_error(503, "AI_BILLING_BUSY", "AI credits are busy right now. Try again in a moment.")


async def _ledger_mutation(organization_id: ObjectId, *, key: str, kind: str,
                           compute: Callable[[dict[str, Any]], dict[str, Any]], database=None,
                           **fields: Any) -> tuple[dict[str, Any], bool]:
    """
    One idempotent balance change: claim the ledger key, change the account, finish the row.
    Returns (ledger row, replayed). A replay returns the original row and changes nothing.
    """
    database = _database(database)
    ledger = database[LEDGER]

    async def body(session):
        existing = await ledger.find_one({"organizationId": organization_id, "idempotencyKey": key}, session=session)
        if existing:
            return existing, True
        claim_id = ObjectId()
        await ledger.insert_one({"_id": claim_id, "organizationId": organization_id, "idempotencyKey": key,
                                 "type": kind, "status": "pending", "createdAt": db.utc_now()}, session=session)
        try:
            before, after = await _cas_account(organization_id, compute, database, session)
        except BaseException:
            if session is None:
                await ledger.delete_one({"_id": claim_id, "status": "pending"})
            raise
        row = _ledger_row(organization_id, key=key, kind=kind, before=before, after=after, **fields)
        row["_id"] = claim_id
        row["status"] = "applied"
        await ledger.replace_one({"_id": claim_id}, row, session=session)
        return row, False

    try:
        return await _run(body)
    except DuplicateKeyError:
        existing = await ledger.find_one({"organizationId": organization_id, "idempotencyKey": key})
        if existing:
            return existing, True
        raise


async def create_account_with_welcome_grant(organization_id: ObjectId, *, session=None, database=None) -> int:
    """
    Called inside the workspace-creation transaction, and only there. That is the whole of the
    "once per workspace" guarantee: inviting users, rotating keys or switching providers never
    reach this function, and the account _id plus the ledger key `welcome_grant` are both unique,
    so even a replayed signup cannot grant twice.
    """
    database = _database(database)
    credits = max(0, int(settings.ai_welcome_credits))
    now = db.utc_now()
    account = {key: value for key, value in default_account(organization_id).items() if key != "stored"}
    account.update({"metering": METERED, "free": credits, "createdAt": now, "updatedAt": now,
                    "welcomeGrant": {"credits": credits, "at": now} if credits else None})
    await database[ACCOUNTS].insert_one(account, session=session)
    if credits:
        await database[LEDGER].insert_one(_ledger_row(
            organization_id, key="welcome_grant", kind="welcome_grant",
            before={"free": 0, "purchased": 0}, after={"free": credits, "purchased": 0},
            status="applied", actorType="system", note="Free AI credits for a new workspace",
        ), session=session)
    return credits


async def operator_grant(organization_id: ObjectId, *, credits: int, reason: str, idempotency_key: str,
                         actor_id: ObjectId, database=None) -> tuple[dict[str, Any], bool]:
    """Free credits granted by an operator - including any grant to a workspace that predates credits."""
    if type(credits) is not int or not 1 <= credits <= 1_000_000:
        raise billing_error(400, "AI_GRANT_INVALID", "Grant a whole number of credits from 1 to 1,000,000.")
    return await _ledger_mutation(
        organization_id, key=f"operator_grant:{idempotency_key}", kind="operator_grant",
        compute=lambda account: {"free": int(account.get("free") or 0) + credits},
        database=database, actorType="operator", actorId=actor_id, note=reason[:200],
    )


async def operator_adjustment(organization_id: ObjectId, *, credits: int, bucket: str, reason: str,
                              idempotency_key: str, actor_id: ObjectId, database=None) -> tuple[dict[str, Any], bool]:
    """A signed correction to either bucket, for a mistake no other path covers. Always audited."""
    if bucket not in ("free", "purchased"):
        raise billing_error(400, "AI_ADJUSTMENT_INVALID", "Choose the free or purchased bucket.")
    if type(credits) is not int or credits == 0 or abs(credits) > 1_000_000:
        raise billing_error(400, "AI_ADJUSTMENT_INVALID", "Adjust by a non-zero whole number of credits.")

    def compute(account):
        value = int(account.get(bucket) or 0) + credits
        if bucket == "free" and value < 0:
            raise billing_error(400, "AI_ADJUSTMENT_INVALID", "Free credits cannot go below zero.")
        return {bucket: value}

    return await _ledger_mutation(organization_id, key=f"operator_adjustment:{idempotency_key}",
                                  kind="operator_adjustment", compute=compute, database=database,
                                  actorType="operator", actorId=actor_id, note=reason[:200])


async def apply_purchase(organization_id: ObjectId, *, order_id: ObjectId, credits: int, payment_id: str,
                         database=None) -> tuple[dict[str, Any], bool]:
    """
    A verified top-up. Keyed by the order, so a webhook, the payer's return and the reconciler
    can all arrive for the same payment and the credits are added once.
    """
    return await _ledger_mutation(
        organization_id, key=f"topup:{order_id}", kind="topup",
        compute=lambda account: {"purchased": int(account.get("purchased") or 0) + credits},
        database=database, actorType="system", orderId=order_id, providerPaymentId=payment_id,
    )


async def reverse_purchase(organization_id: ObjectId, *, key: str, kind: str, credits: int, order_id: ObjectId,
                           note: str, database=None) -> tuple[dict[str, Any], bool]:
    """
    Takes purchased credits back after a refund or a chargeback. The purchased bucket may go
    below zero: credits already spent stay spent, and the next top-up pays that back first
    (spending looks at the total balance, not at the bucket).
    """
    if credits <= 0:
        raise ValueError("credits must be positive")
    return await _ledger_mutation(
        organization_id, key=key, kind=kind,
        compute=lambda account: {"purchased": int(account.get("purchased") or 0) - credits},
        database=database, actorType="system", orderId=order_id, note=note[:200],
    )


async def restore_purchase(organization_id: ObjectId, *, key: str, credits: int, order_id: ObjectId,
                           note: str, database=None) -> tuple[dict[str, Any], bool]:
    """A chargeback the merchant won: the credits taken back when it opened are returned."""
    return await _ledger_mutation(
        organization_id, key=key, kind="dispute_won",
        compute=lambda account: {"purchased": int(account.get("purchased") or 0) + credits},
        database=database, actorType="system", orderId=order_id, note=note[:200],
    )


async def set_metering(organization_id: ObjectId, metering: str, *, database=None) -> tuple[dict, dict]:
    if metering not in (METERED, LEGACY):
        raise billing_error(400, "AI_METERING_INVALID", "Metering is either credits or legacy.")
    database = _database(database)

    async def body(session):
        return await _cas_account(organization_id, lambda account: {"metering": metering}, database, session)

    return await _run(body)


async def set_mode(organization_id: ObjectId, mode: str, *, database=None) -> tuple[dict, dict]:
    if mode not in MODES:
        raise billing_error(400, "AI_MODE_INVALID", "Choose Vistaar credits or your own API key.")
    database = _database(database)

    async def body(session):
        return await _cas_account(organization_id, lambda account: {"mode": mode}, database, session)

    return await _run(body)


async def set_automation_limit(organization_id: ObjectId, limit: int | None, *, database=None) -> tuple[dict, dict]:
    if limit is not None and (type(limit) is not int or not 0 <= limit <= 1_000_000):
        raise billing_error(400, "AI_LIMIT_INVALID", "Set a whole number of credits from 0 to 1,000,000, or no limit.")
    database = _database(database)

    async def body(session):
        return await _cas_account(organization_id, lambda account: {"automationLimit": limit}, database, session)

    return await _run(body)


def automation_used(account: dict[str, Any], now: datetime | None = None) -> int:
    return int(account.get("automationCredits") or 0) if account.get("automationMonth") == month_key(now) else 0


def paused_reason(account: dict[str, Any], byok_status: str | None, *, cheapest: int = 1) -> str | None:
    """Why managed or automated AI is paused right now, for banners. None when nothing is paused."""
    if account.get("mode") == BYOK:
        if byok_status is None:
            return "key_missing"
        if byok_status != "active":
            return "key_invalid"
        return None
    if not is_metered(account):
        return None
    if available(account) < max(1, cheapest):
        return "credits"
    limit = account.get("automationLimit")
    if isinstance(limit, int) and automation_used(account) >= limit:
        return "automation_limit"
    return None


# ---------------------------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------------------------

def _action_key(feature: str, key: str | None) -> str:
    if key:
        return f"{feature}:{key}"[:200]
    return f"{feature}:auto:{secrets.token_hex(12)}"


def _reserve_compute(feature: str, price: int, trigger: str):
    def compute(account: dict[str, Any]) -> dict[str, Any]:
        free, purchased = int(account.get("free") or 0), int(account.get("purchased") or 0)
        balance = free + purchased
        # A zero-priced action (screening) still needs a positive balance: with no credits at all,
        # every managed AI request pauses, not just the priced ones.
        if balance < max(price, 1):
            raise credits_exhausted(feature, price, balance)
        changes: dict[str, Any] = {}
        if trigger == AUTOMATION:
            month = month_key()
            used = int(account.get("automationCredits") or 0) if account.get("automationMonth") == month else 0
            limit = account.get("automationLimit")
            if isinstance(limit, int) and (used + price > limit or (price == 0 and used >= limit)):
                raise automation_limit_reached(feature, limit)
            changes.update({"automationMonth": month, "automationCredits": used + price})
        from_free = min(max(free, 0), price)
        changes.update({"free": free - from_free, "purchased": purchased - (price - from_free)})
        return changes
    return compute


async def _reserve_body(database, session, *, organization_id, action_id, feature, price, trigger, attempt):
    before, after = await _cas_account(organization_id, _reserve_compute(feature, price, trigger), database, session)
    reserved = {"free": int(before.get("free") or 0) - int(after.get("free") or 0),
                "purchased": int(before.get("purchased") or 0) - int(after.get("purchased") or 0)}
    await database[LEDGER].insert_one(_ledger_row(
        organization_id, key=f"reserve:{action_id}:{attempt}", kind="reserve", before=before, after=after,
        status="applied", actionId=action_id, feature=feature, trigger=trigger, actorType="system",
    ), session=session)
    return reserved, after


async def begin_action(organization_id: ObjectId, feature: str, *, key: str | None = None,
                       trigger: str | None = None, user_id: ObjectId | None = None,
                       conversation_id: ObjectId | None = None, database=None) -> tuple[dict[str, Any], bool]:
    """
    Start (or attach to) an action. Returns (action, owned). Raises the pause errors when the work
    must not run. Only the owner - whoever created or reopened the action - finishes it; a duplicate
    that joins a running action must not release the hold out from under the original.

    Resolves the workspace's mode NOW - at execution - not when the work was queued, so a job
    queued under one mode and run after a switch uses the mode in force when it runs.
    """
    if feature not in FEATURES:
        raise ValueError(f"unknown AI feature {feature}")
    database = _database(database)
    config = await load_config(database=database)
    price = price_of(config, feature)
    trigger = trigger if trigger in (AUTOMATION, INTERACTIVE) else FEATURES[feature]["trigger"]
    action_key = _action_key(feature, key)
    actions = database[ACTIONS]

    existing = await actions.find_one({"organizationId": organization_id, "actionKey": action_key})
    if existing:
        return await _attach_or_reopen(existing, database)

    account = await get_account(organization_id, database=database)
    mode = account["mode"]
    metered = mode == MANAGED and is_metered(account)
    now = db.utc_now()
    action_id = ObjectId()
    action = {
        "_id": action_id, "organizationId": organization_id, "actionKey": action_key, "feature": feature,
        "trigger": trigger, "mode": mode, "metered": metered, "price": price if mode == MANAGED else 0,
        "status": OPEN, "attempt": 0, "reserved": {"free": 0, "purchased": 0}, "charged": 0,
        "calls": 0, "okCalls": 0, "usageMissing": False, "month": month_key(now),
        "userId": user_id, "conversationId": conversation_id,
        "createdAt": now, "updatedAt": now,
        "expiresAt": now + timedelta(seconds=settings.ai_action_ttl_seconds),
    }
    if mode == BYOK:
        # Checked before anything is written: no key, no action, and certainly no fallback.
        from app.ai_provider_keys import require_active_key

        await require_active_key(organization_id, database=database)

    async def body(session):
        await actions.insert_one(dict(action), session=session)
        if not metered:
            return dict(action), True
        try:
            reserved, _ = await _reserve_body(database, session, organization_id=organization_id,
                                              action_id=action_id, feature=feature, price=price,
                                              trigger=trigger, attempt=0)
        except BaseException:
            if session is None:
                await actions.delete_one({"_id": action_id, "status": OPEN, "calls": 0})
            raise
        await actions.update_one({"_id": action_id}, {"$set": {"reserved": reserved}}, session=session)
        return {**action, "reserved": reserved}, True

    try:
        return await _run(body)
    except DuplicateKeyError:
        # The same work began concurrently (a duplicate event). Join it instead of paying twice.
        existing = await actions.find_one({"organizationId": organization_id, "actionKey": action_key})
        if existing:
            return await _attach_or_reopen(existing, database)
        raise


async def _attach_or_reopen(action: dict[str, Any], database) -> tuple[dict[str, Any], bool]:
    if action["status"] in (OPEN, SETTLED):
        return action, False
    # Released: the earlier attempt never produced anything. A retry of the same work reserves
    # again under the next attempt number, with the mode in force now.
    account = await get_account(action["organizationId"], database=database)
    if account["mode"] != action["mode"]:
        raise billing_error(409, "AI_MODE_CHANGED", "The AI mode changed. This work will run again under the new mode.",
                            feature=action["feature"])
    if account["mode"] == BYOK:
        from app.ai_provider_keys import require_active_key

        await require_active_key(action["organizationId"], database=database)
    attempt = int(action.get("attempt") or 0) + 1
    now = db.utc_now()
    metered = action["mode"] == MANAGED and is_metered(account)

    async def body(session):
        result = await database[ACTIONS].update_one(
            {"_id": action["_id"], "status": RELEASED, "attempt": action.get("attempt", 0)},
            {"$set": {"status": OPEN, "attempt": attempt, "metered": metered, "updatedAt": now,
                      "expiresAt": now + timedelta(seconds=settings.ai_action_ttl_seconds),
                      "reserved": {"free": 0, "purchased": 0}, "releasedAt": None, "releaseReason": None}},
            session=session)
        if not result.matched_count:
            return None
        if not metered:
            return True
        try:
            reserved, _ = await _reserve_body(database, session, organization_id=action["organizationId"],
                                              action_id=action["_id"], feature=action["feature"],
                                              price=action["price"], trigger=action["trigger"], attempt=attempt)
        except BaseException:
            if session is None:
                await database[ACTIONS].update_one({"_id": action["_id"], "attempt": attempt, "status": OPEN},
                                                   {"$set": {"status": RELEASED, "attempt": action.get("attempt", 0)}})
            raise
        await database[ACTIONS].update_one({"_id": action["_id"]}, {"$set": {"reserved": reserved}}, session=session)
        return True

    reopened = await _run(body)
    current = await database[ACTIONS].find_one({"_id": action["_id"]})
    # Somebody else reopened it first: join theirs.
    return current, bool(reopened)


async def settle_action(action: dict[str, Any], *, database=None) -> dict[str, Any]:
    """The hold becomes a charge. Idempotent: only an OPEN action at this attempt settles."""
    database = _database(database)
    attempt = action.get("attempt", 0)
    charged = action["price"] if action.get("metered") else 0

    async def body(session):
        result = await database[ACTIONS].update_one(
            {"_id": action["_id"], "status": OPEN, "attempt": attempt},
            {"$set": {"status": SETTLED, "charged": charged, "settledAt": db.utc_now(), "updatedAt": db.utc_now()}},
            session=session)
        if not result.matched_count or not action.get("metered"):
            return bool(result.matched_count)
        account = await get_account(action["organizationId"], database=database, session=session)
        await database[LEDGER].insert_one(_ledger_row(
            action["organizationId"], key=f"settle:{action['_id']}:{attempt}", kind="charge",
            before=account, after=account, status="applied", actionId=action["_id"], feature=action["feature"],
            trigger=action["trigger"], charged=charged, chargedBuckets=action.get("reserved"), actorType="system",
        ), session=session)
        return True

    await _run(body)
    return await database[ACTIONS].find_one({"_id": action["_id"]})


async def release_action(action: dict[str, Any], *, reason: str, database=None) -> dict[str, Any]:
    """Return the hold to the buckets it came from. Idempotent for the same attempt."""
    database = _database(database)
    attempt = action.get("attempt", 0)

    async def body(session):
        result = await database[ACTIONS].update_one(
            {"_id": action["_id"], "status": OPEN, "attempt": attempt},
            {"$set": {"status": RELEASED, "releasedAt": db.utc_now(), "releaseReason": reason,
                      "expired": reason == "expired", "updatedAt": db.utc_now()}},
            session=session)
        if not result.matched_count or not action.get("metered"):
            return
        current = await database[ACTIONS].find_one({"_id": action["_id"]}, session=session)
        reserved = (current or action).get("reserved") or {"free": 0, "purchased": 0}

        def compute(account):
            changes = {"free": int(account.get("free") or 0) + int(reserved.get("free") or 0),
                       "purchased": int(account.get("purchased") or 0) + int(reserved.get("purchased") or 0)}
            if action["trigger"] == AUTOMATION and account.get("automationMonth") == action.get("month"):
                changes["automationCredits"] = max(0, int(account.get("automationCredits") or 0) - int(action["price"]))
            return changes

        before, after = await _cas_account(action["organizationId"], compute, database, session)
        await database[LEDGER].insert_one(_ledger_row(
            action["organizationId"], key=f"release:{action['_id']}:{attempt}", kind="release",
            before=before, after=after, status="applied", actionId=action["_id"], feature=action["feature"],
            reason=reason, actorType="system",
        ), session=session)

    await _run(body)
    return await database[ACTIONS].find_one({"_id": action["_id"]})


async def note_calls(action: dict[str, Any], *, calls: int, ok_calls: int, usage_missing: bool, database=None) -> None:
    database = _database(database)
    update: dict[str, Any] = {"$inc": {"calls": calls, "okCalls": ok_calls}, "$set": {"updatedAt": db.utc_now()}}
    if usage_missing:
        update["$set"]["usageMissing"] = True
    await database[ACTIONS].update_one({"_id": action["_id"]}, update)


async def sweep_expired(*, database=None, limit: int = 200) -> dict[str, int]:
    """Release actions a crashed worker or a lost request left holding credits."""
    database = _database(database)
    now = db.utc_now()
    released = 0
    cursor = database[ACTIONS].find({"status": OPEN, "expiresAt": {"$lte": now}}).limit(limit)
    async for action in cursor:
        try:
            if int(action.get("okCalls") or 0) > 0:
                # A success was recorded but the settle write did not land: settle now.
                await settle_action(action, database=database)
            else:
                await release_action(action, reason="expired", database=database)
                released += 1
        except Exception as exc:  # noqa: BLE001
            logger.warning("AI action sweep failed for one action (%s)", type(exc).__name__)
    return {"released": released}


def create_ai_action_sweep_runner():
    from app.runners import IntervalRunner

    async def tick():
        return await sweep_expired()

    return IntervalRunner(name="ai_action_sweep", tick=tick, interval_seconds=120)


# ---------------------------------------------------------------------------------------------
# The action context: what every AI call site runs inside.
# ---------------------------------------------------------------------------------------------

@dataclass
class ActionHandle:
    organization_id: ObjectId | None
    feature: str
    action: dict[str, Any] | None
    route: dict[str, Any] | None = None
    owned: bool = True
    calls: int = 0
    ok_calls: int = 0
    _settled: bool = field(default=False)

    @property
    def mode(self) -> str:
        return (self.action or {}).get("mode") or MANAGED

    @property
    def byok(self) -> bool:
        return self.mode == BYOK

    async def before_call(self, *, database=None) -> None:
        """
        Re-checked before EVERY provider request in the action: the mode may have changed and a
        customer key may have been rotated, removed or rejected since the action began. A mode
        change fails the request - it never continues on the other credentials.
        """
        if self.action is None or self.organization_id is None:
            return
        database = _database(database)
        if self.calls >= settings.ai_max_calls_per_action:
            raise billing_error(429, "AI_ACTION_CALL_LIMIT", "This AI action made too many requests and was stopped.")
        account = await get_account(self.organization_id, database=database)
        if account["mode"] != self.action["mode"]:
            raise billing_error(409, "AI_MODE_CHANGED", "The AI mode changed while this was running. Try again.",
                                feature=self.feature)
        if self.byok:
            from app.ai_provider_keys import resolve_route

            self.route = await resolve_route(self.organization_id, self.feature, database=database)

    async def record(self, attempts: list[dict[str, Any]], *, source: str, database=None) -> None:
        """Log every provider attempt and settle on the first success."""
        from app.ai_usage import record_attempt

        database = _database(database)
        ok = 0
        missing = False
        for entry in attempts:
            usage = entry["usage"]
            if entry["status"] == "ok":
                ok += 1
                missing = missing or not usage.get("usageReported")
            await record_attempt(
                organization_id=self.organization_id, action=self.action, feature=self.feature,
                billing_mode=self.mode, provider=entry.get("provider") or "unknown", model=entry.get("model") or "unknown",
                status=entry["status"], usage=usage, attempt=entry.get("attempt", 1),
                latency_ms=entry.get("latencyMs"), error_code=entry.get("errorCode"), source=source, database=database,
            )
        self.calls += len(attempts)
        self.ok_calls += ok
        if self.action is not None:
            await note_calls(self.action, calls=len(attempts), ok_calls=ok, usage_missing=missing, database=database)
            if ok and not self._settled and self.action["status"] == OPEN:
                self.action = await settle_action(self.action, database=database)
                self._settled = True

    async def finish(self, *, database=None) -> None:
        if self.action is None or not self.owned:
            return
        current = await _database(database)[ACTIONS].find_one({"_id": self.action["_id"]})
        if current and current["status"] == OPEN and current.get("attempt") == self.action.get("attempt"):
            if int(current.get("okCalls") or 0) > 0:
                await settle_action(current, database=database)
            else:
                await release_action(current, reason="no_successful_call", database=database)


_current: ContextVar[ActionHandle | None] = ContextVar("ai_action", default=None)


def current_action() -> ActionHandle | None:
    return _current.get()


@asynccontextmanager
async def ai_action(organization_id: ObjectId | None, feature: str, *, key: str | None = None,
                    trigger: str | None = None, user_id: ObjectId | None = None,
                    conversation_id: ObjectId | None = None) -> AsyncIterator[ActionHandle]:
    """
    Run AI work as one billable action. Nested calls for the same workspace join the outer action,
    so the assistant's six steps, a reply's qualify-then-draft, and the brain's own retries are one
    charge. Without a resolvable workspace the work runs unbilled (it is still logged), which is
    how it ran before credits existed.
    """
    parent = _current.get()
    if parent is not None and parent.organization_id == organization_id:
        yield parent
        return
    if organization_id is None:
        handle = ActionHandle(organization_id=None, feature=feature, action=None)
    else:
        action, owned = await begin_action(organization_id, feature, key=key, trigger=trigger, user_id=user_id,
                                           conversation_id=conversation_id)
        handle = ActionHandle(organization_id=organization_id, feature=action["feature"], action=action,
                              owned=owned, _settled=action["status"] == SETTLED)
    token = _current.set(handle)
    try:
        yield handle
    finally:
        _current.reset(token)
        try:
            await asyncio.shield(handle.finish())
        except Exception as exc:  # noqa: BLE001 - the sweeper releases anything left open
            logger.warning("AI action could not be finished (%s)", type(exc).__name__)


# ---------------------------------------------------------------------------------------------
# Indexes
# ---------------------------------------------------------------------------------------------

async def ensure_indexes(database=None) -> None:
    database = _database(database)
    await database[LEDGER].create_index([("organizationId", 1), ("idempotencyKey", 1)], unique=True,
                                        name="ai_ledger_idempotency")
    await database[LEDGER].create_index([("organizationId", 1), ("createdAt", -1)], name="ai_ledger_org_recent")
    await database[ACTIONS].create_index([("organizationId", 1), ("actionKey", 1)], unique=True,
                                         name="ai_actions_key")
    await database[ACTIONS].create_index([("status", 1), ("expiresAt", 1)], name="ai_actions_open_expiry")
    await database[ACTIONS].create_index([("organizationId", 1), ("createdAt", -1)], name="ai_actions_org_recent")
