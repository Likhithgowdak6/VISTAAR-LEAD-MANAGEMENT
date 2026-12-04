"""
Feature access: which parts of the product a workspace, and a person in it, may use.

ONE DECISION, FOUR LAYERS, IN THIS ORDER:

  1. Plan defaults       - the workspace's plan (Basic / Mid / Max) lists the features it includes.
  2. Workspace overrides - a platform operator can Unlock or Lock a single feature for one
                           workspace. Absent means Inherit.
  3. Dependencies        - a feature whose parent is off is off. Quotes need venue bookings and
                           billing; recurring invoices need billing. Applied AFTER overrides, so
                           unlocking Quotes on a workspace without Billing does not smuggle billing in.
  4. User overrides      - Inherit / Permit / Deny for one person. A user override can only narrow
                           what the workspace has: A WORKSPACE LOCK ALWAYS WINS. Permit records an
                           explicit allowance; it never grants a feature the workspace lacks.

ENTITLEMENT IS NOT PERMISSION. This module answers "may this workspace / person use Instagram at
all". Whether they may send a message is still `messages.send`, and which leads they see is still
their account access. Both checks run; neither implies the other.

LEGACY WORKSPACES KEEP EVERYTHING. A workspace whose plan is not one of the catalog plans (beta,
legacy, or the older starter / growth / scale / enterprise records) keeps full access until an
operator deliberately applies the migration (`app/feature_migration.py`). Changing that silently
would remove features from paying customers on deploy.

The catalog itself is `feature_catalog.json`, shared verbatim with the Node backend and the React
client; each of those has a parity test against this file.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable

from bson import ObjectId

from app import db
from app.subscription_pricing import SUBSCRIPTION_PRICING

_CATALOG_PATH = Path(__file__).with_name("feature_catalog.json")
CATALOG: dict[str, Any] = json.loads(_CATALOG_PATH.read_text(encoding="utf-8"))

FEATURES: list[dict[str, Any]] = CATALOG["features"]
FEATURE_KEYS: tuple[str, ...] = tuple(feature["key"] for feature in FEATURES)
FEATURES_BY_KEY: dict[str, dict[str, Any]] = {feature["key"]: feature for feature in FEATURES}
CORE_FEATURES: frozenset[str] = frozenset(f["key"] for f in FEATURES if f.get("core"))
DEFAULT_PLANS: list[dict[str, Any]] = CATALOG["defaultPlans"]
PLAN_KEYS: tuple[str, ...] = tuple(plan["key"] for plan in DEFAULT_PLANS)

PLANS = "saas_plans"

WORKSPACE_OVERRIDES = ("inherit", "unlock", "lock")
USER_OVERRIDES = ("inherit", "permit", "deny")

# Reason codes are stable: the admin UI maps them to words, tests assert on them.
REASON_CORE = "core"
REASON_PLAN = "plan"
REASON_NOT_IN_PLAN = "not_in_plan"
REASON_LEGACY = "legacy"
REASON_WORKSPACE_UNLOCK = "workspace_unlock"
REASON_WORKSPACE_LOCK = "workspace_lock"
REASON_DEPENDENCY = "dependency"
REASON_USER_PERMIT = "user_permit"
REASON_USER_DENY = "user_deny"

REASON_LABELS = {
    REASON_CORE: "Always included",
    REASON_PLAN: "Included in plan",
    REASON_NOT_IN_PLAN: "Not in plan",
    REASON_LEGACY: "Legacy access kept until migration",
    REASON_WORKSPACE_UNLOCK: "Unlocked for workspace",
    REASON_WORKSPACE_LOCK: "Locked by workspace",
    REASON_DEPENDENCY: "Needs another feature",
    REASON_USER_PERMIT: "Allowed for this user",
    REASON_USER_DENY: "Hidden for this user",
}


def default_plan_documents() -> list[dict[str, Any]]:
    """The editable plan rows seeded on first use."""
    return [
        {
            "key": plan["key"],
            "name": plan["name"],
            "tagline": plan.get("tagline", ""),
            "order": plan["order"],
            "features": list(plan["features"]),
            "limits": dict(plan["limits"]),
            "prices": {"monthlyPaise": SUBSCRIPTION_PRICING[plan["key"]].monthly_paise,
                       "yearlyPaise": SUBSCRIPTION_PRICING[plan["key"]].yearly_paise},
            "revision": 0,
        }
        for plan in DEFAULT_PLANS
    ]


def clean_overrides(raw: Any, allowed: Iterable[str]) -> dict[str, str]:
    """Drops unknown features, core features and unknown states, so a stray value cannot widen access."""
    allowed_states = set(allowed)
    if not isinstance(raw, dict):
        return {}
    return {
        key: value
        for key, value in raw.items()
        if key in FEATURES_BY_KEY and key not in CORE_FEATURES
        and isinstance(value, str) and value in allowed_states and value != "inherit"
    }


def is_catalog_plan(plan_key: Any) -> bool:
    return isinstance(plan_key, str) and plan_key in PLAN_KEYS


def _missing_parent(key: str, enabled: set[str]) -> str | None:
    for parent in FEATURES_BY_KEY[key].get("requires") or ():
        if parent not in enabled:
            return parent
    return None


def _apply_dependencies(result: dict[str, dict[str, Any]]) -> None:
    # Switching one parent off can switch off a chain of dependents.
    changed = True
    while changed:
        changed = False
        enabled = {key for key, row in result.items() if row["enabled"]}
        for key in enabled:
            parent = _missing_parent(key, enabled)
            if parent:
                result[key].update(enabled=False, reason=REASON_DEPENDENCY, parent=parent)
                changed = True


def resolve_workspace(organization: dict[str, Any], plan: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """
    Per-feature decision for a workspace: `{key: {enabled, reason, inherited, override, parent?}}`.

    `inherited` is what the plan alone would give - the admin UI shows it beside the override so
    an operator sees what Inherit would mean before choosing it.
    """
    plan_key = organization.get("saasPlan")
    legacy = not is_catalog_plan(plan_key) or plan is None
    plan_features = set(FEATURE_KEYS) if legacy else set(plan.get("features") or ()) & set(FEATURE_KEYS)
    overrides = clean_overrides(organization.get("featureOverrides"), WORKSPACE_OVERRIDES)

    result: dict[str, dict[str, Any]] = {}
    for key in FEATURE_KEYS:
        inherited = key in CORE_FEATURES or key in plan_features
        override = overrides.get(key, "inherit")
        if key in CORE_FEATURES:
            enabled, reason = True, REASON_CORE
        elif override == "lock":
            enabled, reason = False, REASON_WORKSPACE_LOCK
        elif override == "unlock":
            enabled, reason = True, REASON_WORKSPACE_UNLOCK
        elif inherited:
            enabled, reason = True, (REASON_LEGACY if legacy else REASON_PLAN)
        else:
            enabled, reason = False, REASON_NOT_IN_PLAN
        result[key] = {"enabled": enabled, "reason": reason, "inherited": inherited, "override": override}

    _apply_dependencies(result)
    return result


def resolve_user(workspace: dict[str, dict[str, Any]], user: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """Narrows the workspace decision for one person. Never widens it."""
    overrides = clean_overrides((user or {}).get("featureOverrides"), USER_OVERRIDES)
    result: dict[str, dict[str, Any]] = {}
    for key in FEATURE_KEYS:
        base = workspace[key]
        override = overrides.get(key, "inherit")
        row = {"enabled": base["enabled"], "reason": base["reason"], "override": override,
               "workspaceEnabled": base["enabled"], "workspaceReason": base["reason"]}
        if base.get("parent"):
            row["parent"] = base["parent"]
        if base["enabled"] and key not in CORE_FEATURES:
            if override == "deny":
                row.update(enabled=False, reason=REASON_USER_DENY)
            elif override == "permit":
                row["reason"] = REASON_USER_PERMIT
        result[key] = row
    _apply_dependencies(result)
    return result


def enabled_keys(decision: dict[str, dict[str, Any]]) -> list[str]:
    return [key for key in FEATURE_KEYS if decision[key]["enabled"]]


async def load_plan(plan_key: Any, *, database: Any = None) -> dict[str, Any] | None:
    """The stored plan row, or the catalog default when it has never been edited."""
    if not is_catalog_plan(plan_key):
        return None
    database = database if database is not None else db.get_database()
    stored = await database[PLANS].find_one({"key": plan_key})
    if stored:
        return stored
    return next(plan for plan in default_plan_documents() if plan["key"] == plan_key)


async def load_plans(*, database: Any = None) -> list[dict[str, Any]]:
    database = database if database is not None else db.get_database()
    stored = {row["key"]: row async for row in database[PLANS].find({"key": {"$in": list(PLAN_KEYS)}})}
    return [stored.get(plan["key"], plan) for plan in default_plan_documents()]


async def workspace_decision(organization: dict[str, Any], *, database: Any = None) -> dict[str, dict[str, Any]]:
    return resolve_workspace(organization, await load_plan(organization.get("saasPlan"), database=database))


async def user_decision(organization: dict[str, Any], user: dict[str, Any] | None, *,
                        database: Any = None) -> dict[str, dict[str, Any]]:
    return resolve_user(await workspace_decision(organization, database=database), user)


async def effective_features(organization: dict[str, Any], user: dict[str, Any] | None, *,
                             database: Any = None) -> list[str]:
    return enabled_keys(await user_decision(organization, user, database=database))


async def workspace_feature_enabled(organization_id: Any, key: str, *, user_id: Any = None,
                                    database: Any = None) -> bool:
    """
    The check a background job makes at EXECUTION time, re-reading the workspace.

    Work queued before a lock must not run after it: a job that checked when it was scheduled
    and not when it runs would keep sending for as long as its queue was deep.
    A workspace that cannot be found is treated as locked - there is nobody to send on behalf of.
    """
    if key in CORE_FEATURES:
        return True
    if not ObjectId.is_valid(str(organization_id)):
        return False
    database = database if database is not None else db.get_database()
    organization = await database.organizations.find_one(
        {"_id": ObjectId(str(organization_id))}, {"saasPlan": 1, "featureOverrides": 1},
    )
    if not organization:
        return False
    decision = await workspace_decision(organization, database=database)
    if not decision[key]["enabled"]:
        return False
    if user_id is None or not ObjectId.is_valid(str(user_id)):
        return True
    user = await database.users.find_one({"_id": ObjectId(str(user_id))}, {"featureOverrides": 1})
    return resolve_user(decision, user)[key]["enabled"]


class FeatureLocked(Exception):
    def __init__(self, key: str, reason: str) -> None:
        super().__init__(key)
        self.key = key
        self.reason = reason


def feature_locked_error(key: str, reason: str):
    """403 in the shared envelope. The client refreshes its feature list when it sees this code."""
    from fastapi import HTTPException

    feature = FEATURES_BY_KEY.get(key, {"label": key})
    return HTTPException(status_code=403, detail={"error": {
        "code": "FEATURE_LOCKED",
        "message": f"{feature['label']} is not available on this workspace.",
        "details": {"feature": key, "reason": reason},
    }})
