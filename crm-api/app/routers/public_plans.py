"""
The public plans: what the VISTAAR CRM website shows in its pricing section.

ONE SOURCE. These are the platform admin's Basic / Mid / Max plans - the stored `saas_plans` rows,
or the catalog default for a plan that has never been edited. They are the same rows the admin
dashboard edits and the same features workspace access is decided from, so the website cannot
promise a feature a plan does not unlock.

PUBLIC FIELDS ONLY: name, tagline, order, included features, the three limits and the prices.
Revisions, editors, timestamps, workspace counts, workspace overrides and anything else about who
is on which plan stay behind the operator-only admin API.

The website shows "Contact us for pricing" when a price is missing or below the configured margin floor.
"""

from typing import Any

from fastapi import APIRouter, Response

from app.features import FEATURES, FEATURE_KEYS, load_plans
from app.subscription_pricing import SUBSCRIPTION_PRICING

router = APIRouter()

LIMIT_KEYS = ("users", "whatsappAccounts", "aiRequests")


def _price(value: Any, minimum: int) -> int | None:
    return value if type(value) is int and value >= minimum else None


def public_plan(plan: dict) -> dict:
    prices = plan.get("prices") or {}
    pricing = SUBSCRIPTION_PRICING[plan["key"]]
    limits = plan.get("limits") or {}
    included = set(plan.get("features") or ())
    return {
        "key": plan["key"],
        "name": plan.get("name") or plan["key"].title(),
        "tagline": plan.get("tagline") or "",
        "order": int(plan.get("order") or 0),
        "features": [key for key in FEATURE_KEYS if key in included],
        "limits": {key: limits.get(key) if type(limits.get(key)) is int else None for key in LIMIT_KEYS},
        "prices": {period: _price(prices.get(period), pricing.minimum_price(period))
                   for period in ("monthlyPaise", "yearlyPaise")},
        "implementationPaise": pricing.implementation_paise,
    }


def public_feature(feature: dict) -> dict:
    return {"key": feature["key"], "label": feature["label"], "group": feature["group"],
            "description": feature["description"], "core": bool(feature.get("core")),
            "requires": list(feature.get("requires") or [])}


@router.get("")
async def plans(response: Response):
    # Shared by every visitor and safe to cache briefly: a price change shows within minutes.
    response.headers["Cache-Control"] = "public, max-age=300"
    rows = sorted(await load_plans(), key=lambda plan: plan.get("order") or 0)
    return {"data": {"plans": [public_plan(row) for row in rows],
                     "features": [public_feature(feature) for feature in FEATURES]}}
