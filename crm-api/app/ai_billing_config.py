"""
The AI credit catalogue: which customer-facing AI actions exist, what each costs in credits, which
credit packs are on sale, and what providers charge Vistaar per token.

THREE PRICE LISTS THAT MUST NEVER BE CONFUSED:

  - The CREDIT RATE CARD says how many credits a customer-facing action costs. It is Vistaar's
    price to the customer, set by an operator. It has nothing to do with tokens: an action is
    charged the same whether the model answered in 200 tokens or 2,000.
  - CREDIT PACKS are what a workspace can buy: a quantity of credits for a rupee amount. Also an
    operator decision. Both live in the one `ai_billing_config` document so a change to either is
    a single audited, revisioned write.
  - PROVIDER RATES are what OpenAI, Anthropic or OpenRouter charge Vistaar per million tokens. They
    feed the operator's cost view and the credit calculator only. They never change a balance,
    never price an action, and are stored apart (`ai_provider_rates`) so no code path can mistake
    one for the other.

The rate-card defaults below are starting values, not a pricing decision: every one is editable in
the platform admin. Packs ship EMPTY on purpose - what a pack costs is Vistaar's commercial call,
and until an operator defines one, "Buy credits" says packs are not on sale yet.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from bson import ObjectId
from bson.decimal128 import Decimal128

from app import db

CONFIG = "ai_billing_config"
PROVIDER_RATES = "ai_provider_rates"
CONFIG_ID = "current"

AUTOMATION = "automation"
INTERACTIVE = "interactive"

# Every AI action the CRM can run. `trigger` is the default: whether a person clicked something
# (interactive) or the system decided to act (automation). The monthly automation limit applies to
# automation only, so a workspace that caps automations can still draft replies by hand.
FEATURES: dict[str, dict[str, Any]] = {
    "lead_reply": {
        "label": "AI reply to a lead",
        "unit": "replies",
        "trigger": AUTOMATION,
        "price": 1,
        "description": "Reads a new lead message, qualifies the enquiry and drafts or sends the reply.",
        "calls": "1-2 model calls",
    },
    "lead_screening": {
        "label": "Lead screening",
        "unit": "messages screened",
        "trigger": AUTOMATION,
        "price": 0,
        "description": "Checks an incoming message for a new enquiry, a promised date or a firm no.",
        "calls": "up to 3 short model calls",
    },
    "reply_suggestion": {
        "label": "Suggested reply",
        "unit": "drafts",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "Drafts a reply in the inbox. You review it before anything is sent.",
        "calls": "1 model call",
    },
    "assistant_question": {
        "label": "Assistant question",
        "unit": "questions",
        "trigger": INTERACTIVE,
        "price": 2,
        "description": "One question to the assistant, however many look-ups it needs (up to 6 steps).",
        "calls": "1-6 model calls",
    },
    "owner_assistant": {
        "label": "Owner WhatsApp question",
        "unit": "questions",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "A question you send the AI from your own WhatsApp.",
        "calls": "2 model calls",
    },
    "draft_revision": {
        "label": "Revise a drafted reply",
        "unit": "revisions",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "Asks the AI to rewrite a reply that is waiting for your approval.",
        "calls": "1 model call",
    },
    "follow_up": {
        "label": "Follow-up message",
        "unit": "follow-ups",
        "trigger": AUTOMATION,
        "price": 1,
        "description": "A follow-up written for a lead who has gone quiet or was promised a call back.",
        "calls": "1 model call",
    },
    "lead_greeting": {
        "label": "Greeting for a new lead",
        "unit": "greetings",
        "trigger": AUTOMATION,
        "price": 1,
        "description": "The first message to an imported or manually added lead.",
        "calls": "1-2 model calls",
    },
    "outcome_check": {
        "label": "Won or lost check",
        "unit": "checks",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "Reads a conversation and suggests whether the deal is won, lost or still open.",
        "calls": "1 model call",
    },
    "summary": {
        "label": "Conversation summary",
        "unit": "summaries",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "A catch-up summary of a whole conversation.",
        "calls": "1 model call",
    },
    "template_generation": {
        "label": "Price message templates",
        "unit": "sets of templates",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "Turns your rough prices into four ready-to-send quote messages.",
        "calls": "1 model call",
    },
    "knowledge_optimize": {
        "label": "Tidy a knowledge note",
        "unit": "notes",
        "trigger": INTERACTIVE,
        "price": 1,
        "description": "Rewrites a rough instruction for the AI into a clear one.",
        "calls": "1 model call",
    },
    "proposal": {
        "label": "Proposal draft or revision",
        "unit": "proposals",
        "trigger": INTERACTIVE,
        "price": 2,
        "description": "Drafts or revises a client proposal from the conversation.",
        "calls": "1 long model call",
    },
    "connection_test": {
        "label": "API key test",
        "unit": "tests",
        "trigger": INTERACTIVE,
        "price": 0,
        "description": "The one-token request that checks a connected API key works.",
        "calls": "1 tiny model call",
        "hidden": True,
    },
}

MAX_PRICE = 1_000
MAX_PACK_CREDITS = 1_000_000
MAX_PACK_PAISE = 10_000_000 * 100  # one crore rupees; anything larger is a typo
PACK_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")
PROVIDERS = ("openai", "anthropic", "openrouter")
RATE_PROVIDERS = PROVIDERS + ("groq", "grok")
CURRENCIES = ("USD", "INR")


def default_config() -> dict[str, Any]:
    return {
        "_id": CONFIG_ID,
        "rates": {key: spec["price"] for key, spec in FEATURES.items()},
        "packs": [],
        "revision": 0,
        "updatedAt": None,
        "updatedBy": None,
    }


def _merge(stored: dict[str, Any] | None) -> dict[str, Any]:
    """Stored values over defaults, so a feature added after the last save still has a price."""
    config = default_config()
    if not stored:
        return config
    rates = dict(config["rates"])
    for key, value in (stored.get("rates") or {}).items():
        if key in FEATURES and type(value) is int and 0 <= value <= MAX_PRICE:
            rates[key] = value
    config.update({
        "rates": rates,
        "packs": [pack for pack in stored.get("packs") or [] if isinstance(pack, dict)],
        "revision": int(stored.get("revision") or 0),
        "updatedAt": stored.get("updatedAt"),
        "updatedBy": stored.get("updatedBy"),
    })
    return config


async def load_config(*, database=None, session=None) -> dict[str, Any]:
    database = database if database is not None else db.get_database()
    stored = await database[CONFIG].find_one({"_id": CONFIG_ID}, session=session)
    return _merge(stored)


def price_of(config: dict[str, Any], feature: str) -> int:
    if feature not in FEATURES:
        raise KeyError(feature)
    return int(config["rates"].get(feature, FEATURES[feature]["price"]))


def active_packs(config: dict[str, Any]) -> list[dict[str, Any]]:
    return [pack for pack in config["packs"] if pack.get("active", True)]


def find_pack(config: dict[str, Any], pack_id: str) -> dict[str, Any] | None:
    for pack in active_packs(config):
        if pack.get("id") == pack_id:
            return pack
    return None


def validate_rates(rates: dict[str, Any]) -> dict[str, int]:
    clean: dict[str, int] = {}
    for key, value in rates.items():
        if key not in FEATURES:
            raise ValueError(f"Unknown AI action: {key}.")
        if type(value) is not int or not 0 <= value <= MAX_PRICE:
            raise ValueError(f"The price for {FEATURES[key]['label']} must be a whole number from 0 to {MAX_PRICE}.")
        clean[key] = value
    return clean


def validate_packs(packs: list[Any]) -> list[dict[str, Any]]:
    clean: list[dict[str, Any]] = []
    seen: set[str] = set()
    for pack in packs:
        if not isinstance(pack, dict):
            raise ValueError("Each pack must be an object.")
        pack_id = pack.get("id")
        credits, price = pack.get("credits"), pack.get("pricePaise")
        if not isinstance(pack_id, str) or not PACK_ID.match(pack_id):
            raise ValueError("Pack ids are 2-32 lowercase letters, digits, hyphens or underscores.")
        if pack_id in seen:
            raise ValueError(f"Pack id {pack_id} is used twice.")
        if type(credits) is not int or not 1 <= credits <= MAX_PACK_CREDITS:
            raise ValueError(f"Pack {pack_id} needs a whole number of credits from 1 to {MAX_PACK_CREDITS}.")
        # Razorpay's own floor is one rupee.
        if type(price) is not int or not 100 <= price <= MAX_PACK_PAISE:
            raise ValueError(f"Pack {pack_id} needs a price of at least 1 rupee, in paise.")
        label = str(pack.get("label") or f"{credits} credits").strip()[:60]
        seen.add(pack_id)
        clean.append({"id": pack_id, "label": label, "credits": credits, "pricePaise": price,
                      "active": pack.get("active", True) is not False})
    return clean


async def save_config(*, rates: dict[str, Any] | None, packs: list[Any] | None, expected_revision: int,
                      actor: dict[str, Any], session=None, database=None) -> tuple[dict, dict]:
    """
    Optimistic write: a second operator editing an older copy gets a conflict, not a silent
    overwrite. Returns (before, after) for the audit row.
    """
    database = database if database is not None else db.get_database()
    before = await load_config(database=database, session=session)
    if before["revision"] != expected_revision:
        raise RevisionConflict()
    after = dict(before)
    if rates is not None:
        after["rates"] = {**before["rates"], **validate_rates(rates)}
    if packs is not None:
        after["packs"] = validate_packs(packs)
    after["revision"] = before["revision"] + 1
    after["updatedAt"] = db.utc_now()
    after["updatedBy"] = actor.get("_id")
    query = {"_id": CONFIG_ID, "revision": before["revision"]} if before["revision"] else {"_id": CONFIG_ID}
    document = {key: after[key] for key in ("rates", "packs", "revision", "updatedAt", "updatedBy")}
    if before["revision"] == 0:
        # The first save creates the document. A concurrent first save collides on _id.
        from pymongo.errors import DuplicateKeyError

        try:
            await database[CONFIG].insert_one({"_id": CONFIG_ID, **document}, session=session)
        except DuplicateKeyError:
            raise RevisionConflict() from None
    else:
        result = await database[CONFIG].update_one(query, {"$set": document}, session=session)
        if not result.matched_count:
            raise RevisionConflict()
    return before, after


class RevisionConflict(Exception):
    """Somebody saved the catalogue since this copy was loaded."""


def serialize_config(config: dict[str, Any]) -> dict[str, Any]:
    from app.serialization import serialize_date

    return {
        "rates": [
            {"feature": key, "label": spec["label"], "description": spec["description"],
             "unit": spec["unit"], "trigger": spec["trigger"], "calls": spec["calls"],
             "credits": price_of(config, key), "defaultCredits": spec["price"]}
            for key, spec in FEATURES.items() if not spec.get("hidden")
        ],
        "packs": [dict(pack) for pack in config["packs"]],
        "revision": config["revision"],
        "updatedAt": serialize_date(config.get("updatedAt")),
    }


# ---------------------------------------------------------------------------------------------
# Provider token rates (operator cost view and calculator only)
# ---------------------------------------------------------------------------------------------

RATE_FIELDS = ("inputPerMTok", "outputPerMTok", "cachedInputPerMTok", "cacheWritePerMTok")


def _decimal(value: Any, field: str, *, required: bool) -> float | None:
    if value is None or value == "":
        if required:
            raise ValueError(f"{field} is required.")
        return None
    if isinstance(value, Decimal128):
        value = value.to_decimal()
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a number.") from None
    if not 0 <= number <= 10_000:
        raise ValueError(f"{field} must be between 0 and 10,000 per million tokens.")
    return round(number, 6)


def validate_provider_rate(body: dict[str, Any]) -> dict[str, Any]:
    provider = str(body.get("provider") or "").strip().lower()
    model = str(body.get("model") or "").strip()
    currency = str(body.get("currency") or "USD").strip().upper()
    if provider not in RATE_PROVIDERS:
        raise ValueError("Choose OpenAI, Anthropic, OpenRouter, Groq or Grok.")
    if not 1 <= len(model) <= 120 or not re.fullmatch(r"[A-Za-z0-9._:/@-]+", model):
        raise ValueError("Enter the model id exactly as the provider names it.")
    if currency not in CURRENCIES:
        raise ValueError("Currency must be USD or INR.")
    effective = body.get("effectiveFrom")
    if isinstance(effective, str):
        try:
            effective = datetime.fromisoformat(effective.replace("Z", "+00:00"))
        except ValueError:
            raise ValueError("Effective date must be a date like 2026-12-01.") from None
    if not isinstance(effective, datetime):
        raise ValueError("Effective date is required.")
    rate = {
        "provider": provider, "model": model, "currency": currency, "effectiveFrom": effective,
        "inputPerMTok": _decimal(body.get("inputPerMTok"), "Input price", required=True),
        "outputPerMTok": _decimal(body.get("outputPerMTok"), "Output price", required=True),
        "cachedInputPerMTok": _decimal(body.get("cachedInputPerMTok"), "Cached input price", required=False),
        "cacheWritePerMTok": _decimal(body.get("cacheWritePerMTok"), "Cache write price", required=False),
        "source": str(body.get("source") or "").strip()[:200],
    }
    return rate


async def list_provider_rates(*, database=None) -> list[dict[str, Any]]:
    database = database if database is not None else db.get_database()
    cursor = database[PROVIDER_RATES].find({"deletedAt": None}).sort([("provider", 1), ("model", 1), ("effectiveFrom", -1)])
    return [row async for row in cursor]


def rate_for(rates: list[dict[str, Any]], provider: str, model: str, at: datetime) -> dict[str, Any] | None:
    """The rate in force for this provider and model at `at`, or None. Latest effective date wins."""
    from app.saas_subscription import utc

    best = None
    for row in rates:
        if row.get("provider") != provider or row.get("model") != model:
            continue
        effective = row.get("effectiveFrom")
        if not isinstance(effective, datetime) or utc(effective) > utc(at):
            continue
        if best is None or utc(effective) > utc(best["effectiveFrom"]):
            best = row
    return best


def serialize_rate(row: dict[str, Any]) -> dict[str, Any]:
    from app.serialization import serialize_date, serialize_id

    return {
        "id": serialize_id(row.get("_id")), "provider": row["provider"], "model": row["model"],
        "currency": row["currency"], "effectiveFrom": serialize_date(row.get("effectiveFrom")),
        **{field: row.get(field) for field in RATE_FIELDS},
        "source": row.get("source") or "", "createdAt": serialize_date(row.get("createdAt")),
    }


def new_rate_document(rate: dict[str, Any], actor_id: ObjectId) -> dict[str, Any]:
    return {"_id": ObjectId(), **rate, "createdAt": db.utc_now(), "createdBy": actor_id, "deletedAt": None}


async def ensure_indexes(database=None) -> None:
    database = database if database is not None else db.get_database()
    await database[PROVIDER_RATES].create_index(
        [("provider", 1), ("model", 1), ("effectiveFrom", -1)], name="ai_provider_rates_lookup")
