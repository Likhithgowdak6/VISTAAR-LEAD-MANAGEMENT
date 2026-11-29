"""
Moves existing workspaces onto Basic / Mid / Max. NOTHING HAPPENS UNTIL AN OPERATOR APPLIES IT.

Until then every workspace on a non-catalog plan (beta, legacy, starter, growth, scale,
enterprise, or none) keeps full feature access - see `features.resolve_workspace`.

WHAT APPLYING DOES, per workspace:
  - sets `saasPlan` to the mapped catalog plan and remembers the old value in
    `saasPlanBeforeMigration`, so the move can be reversed by hand
  - with `preserve_access` (the default), adds an Unlock override for every feature the new plan
    does not include, so nobody loses anything on the day it runs. An operator then removes
    those overrides deliberately, workspace by workspace.
  - keeps the workspace's current limits as limit adjustments, for the same reason
  - DOES NOT TOUCH the paid-through date, interval, amount, or `saasManaged`
  - deletes nothing: invoices, payments, conversations and team members are never involved

THE TOKEN. The preview returns a short hash of exactly what would change. Applying requires it
and recomputes the plan first; if any workspace changed in between, the hashes differ and the
apply is refused. "Apply what I reviewed" is therefore enforced, not just hoped for.

CLI (dry-run is the default):
    python -m app.feature_migration                 # print the plan
    python -m app.feature_migration --apply TOKEN   # apply exactly that plan
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
from typing import Any

from app import db
from app.features import FEATURE_KEYS, PLAN_KEYS, CORE_FEATURES, WORKSPACE_OVERRIDES, clean_overrides
from app.saas import error

LEGACY_MAP = {"beta": "basic", "starter": "basic", "growth": "mid", "scale": "max", "enterprise": "max"}
DEFAULT_TARGET = "max"
LIMIT_KEYS = ("users", "whatsappAccounts", "aiRequests")


async def migration_plan(database: Any, *, preserve_access: bool = True) -> dict:
    from app.platform_admin import plans_by_key, paid_through_date

    plans = await plans_by_key(database)
    entries = []
    async for org in database.organizations.find(
        {"$or": [{"saasPlan": {"$nin": list(PLAN_KEYS)}}, {"saasPlan": {"$exists": False}}]},
        {"name": 1, "slug": 1, "saasPlan": 1, "saasLimits": 1, "saasManaged": 1, "featureOverrides": 1,
         "saasSubscription": 1, "businessProfile.timezone": 1},
    ).sort("name", 1):
        current = org.get("saasPlan") or "legacy"
        target = LEGACY_MAP.get(current, DEFAULT_TARGET)
        plan = plans[target]
        included = set(plan.get("features") or ()) | CORE_FEATURES
        existing = clean_overrides(org.get("featureOverrides"), WORKSPACE_OVERRIDES)
        would_lose = [k for k in FEATURE_KEYS if k not in included and existing.get(k) != "unlock"
                      and existing.get(k) != "lock"]
        overrides = dict(existing)
        if preserve_access:
            overrides.update({k: "unlock" for k in would_lose})
        limits = org.get("saasLimits") or {}
        limit_overrides = {k: limits[k] for k in LIMIT_KEYS
                           if isinstance(limits.get(k), int) and limits[k] != (plan.get("limits") or {}).get(k)}
        entries.append({
            "id": str(org["_id"]), "name": org["name"], "slug": org["slug"], "from": current, "to": target,
            "toName": plan["name"], "limitsEnforced": bool(org.get("saasManaged")),
            "paidThrough": paid_through_date(org),
            "featuresOutsidePlan": would_lose,
            "losesAccess": [] if preserve_access else would_lose,
            "overrides": overrides, "limitOverrides": limit_overrides,
        })
    token_source = json.dumps([{k: e[k] for k in ("id", "from", "to", "overrides", "limitOverrides")} for e in entries],
                              sort_keys=True)
    return {"entries": entries, "preserveAccess": preserve_access, "count": len(entries),
            "losingAccess": sum(1 for e in entries if e["losesAccess"]),
            "token": hashlib.sha256(token_source.encode()).hexdigest()[:16],
            "note": "Paid-through dates, intervals and amounts are not changed. No records are deleted."}


async def apply_migration(database: Any, token: str, *, preserve_access: bool = True, actor: Any = None) -> dict:
    from app.platform_admin import audit, effective_limits, plans_by_key

    plan = await migration_plan(database, preserve_access=preserve_access)
    if plan["token"] != token:
        raise error(409, "MIGRATION_CHANGED", "Workspaces changed since this preview. Review the new preview before applying.")
    plans = await plans_by_key(database)
    now = db.utc_now()
    applied = 0
    for entry in plan["entries"]:
        from bson import ObjectId

        target = plans[entry["to"]]
        org_id = ObjectId(entry["id"])
        limits = effective_limits(target, {"saasLimitOverrides": entry["limitOverrides"]})
        result = await database.organizations.update_one(
            # Guarded on still being off-catalog, so a second apply is a no-op.
            {"_id": org_id, "saasPlan": {"$nin": list(PLAN_KEYS)}},
            {"$set": {"saasPlan": entry["to"], "saasPlanBeforeMigration": entry["from"],
                      "featureOverrides": entry["overrides"], "saasLimitOverrides": entry["limitOverrides"],
                      "saasLimits": limits, "updatedAt": now}, "$inc": {"saasRevision": 1}})
        if result.modified_count and actor is not None:
            applied += 1
            await audit(database, actor=actor, action="workspace.migrated", target_type="workspace",
                        target_id=org_id, organization_id=org_id, before={"plan": entry["from"]},
                        after={"plan": entry["to"], "overrides": entry["overrides"],
                               "limitOverrides": entry["limitOverrides"]},
                        summary=f"Migrated from {entry['from']} to {target['name']}")
        elif result.modified_count:
            applied += 1
    return {"applied": applied, "planned": plan["count"]}


def main() -> None:
    parser = argparse.ArgumentParser(description="Move existing workspaces onto Basic / Mid / Max.")
    parser.add_argument("--apply", metavar="TOKEN", help="Apply exactly the previewed plan")
    parser.add_argument("--no-preserve", action="store_true",
                        help="Do not add Unlock overrides; workspaces lose features outside their new plan")
    args = parser.parse_args()
    preserve = not args.no_preserve

    async def run():
        database = db.get_database()
        if args.apply:
            result = await apply_migration(database, args.apply, preserve_access=preserve)
            print(f"Applied {result['applied']} of {result['planned']} planned workspace moves.")
            return
        plan = await migration_plan(database, preserve_access=preserve)
        for e in plan["entries"]:
            lost = ", ".join(e["losesAccess"]) or "nothing"
            print(f"{e['slug']:<32} {e['from']:>10} -> {e['to']:<5} paid through {e['paidThrough'] or '-':<10} loses: {lost}")
        print(f"\n{plan['count']} workspaces. {plan['note']}")
        print(f"To apply exactly this plan: python -m app.feature_migration --apply {plan['token']}"
              + (" --no-preserve" if not preserve else ""))

    asyncio.run(run())


if __name__ == "__main__":
    main()
