"""Record a confirmed Vistaar subscription from the platform operator's terminal.

This updates CRM access and renewal dates. It does not contact a payment provider.
"""

import argparse
import asyncio
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app import db
from app.saas import atomic
from app.saas_subscription import utc

# Basic / Mid / Max are the catalog plans. The older names stay accepted so a workspace already on
# one can be renewed from the terminal without being migrated first. The platform dashboard is the
# preferred path: it also writes the immutable payment history row this CLI does not.
PLAN_NAMES = ("basic", "mid", "max", "starter", "growth", "scale", "enterprise")


async def save_plan(args, *, actor_id=None):
    database = db.get_database()
    now = db.utc_now()
    limits = {
        "users": args.seats,
        "whatsappAccounts": args.whatsapp_accounts,
        "aiRequests": args.ai_requests,
    }

    async def save(session):
        org = await database.organizations.find_one({"slug": args.workspace}, session=session)
        if not org:
            raise ValueError("No workspace has that address.")
        # The last paid day is inclusive in the business's timezone.
        zone = ZoneInfo((org.get("businessProfile") or {}).get("timezone") or "Asia/Kolkata")
        until = utc(datetime.combine(args.paid_through + timedelta(days=1), time.min, tzinfo=zone))
        if until <= now:
            raise ValueError("The paid-through date must include today or a future day.")
        subscription = {
            "interval": args.interval,
            "amountPaise": args.amount_paise,
            "paidUntil": until,
        }
        current = org.get("saasSubscription") or {}
        current_until = current.get("paidUntil")
        if (
            isinstance(current_until, datetime)
            and utc(current_until) == until
            and current.get("interval") == args.interval
            and current.get("amountPaise") == args.amount_paise
            and org.get("saasPlan") == args.plan
            and org.get("saasLimits") == limits
        ):
            return org["name"], until, False
        if isinstance(current_until, datetime) and utc(current_until) > until:
            raise ValueError("The paid-through date would shorten a confirmed subscription.")

        changes = {
            "$set": {
                "saasManaged": True,
                "saasPlan": args.plan,
                "saasLimits": limits,
                "saasSubscription": subscription,
                "updatedAt": now,
            },
            "$inc": {"saasRevision": 1},
        }
        requested = org.get("saasPlanRequest") or {}
        if requested.get("plan") == args.plan and requested.get("interval") == args.interval:
            changes["$unset"] = {"saasPlanRequest": ""}
        await database.organizations.update_one({"_id": org["_id"]}, changes, session=session)
        await database.auditlogs.insert_one({
            "organizationId": org["_id"],
            "actorId": actor_id,
            "eventType": "SAAS_SUBSCRIPTION_RECORDED",
            "outcome": "success",
            "createdAt": now,
            "metadata": {"plan": args.plan, "interval": args.interval, **subscription, "limits": limits},
        }, session=session)
        return org["name"], until, True

    return await atomic(save)


async def record_plan(args: argparse.Namespace) -> None:
    name, until, changed = await save_plan(args)
    action = "Recorded" if changed else "Already recorded"
    print(f"{action} {args.plan} ({args.interval}) for {name}, through {args.paid_through} local time.")
    print(f"Access expires at {until.isoformat()}.")


async def list_requests() -> None:
    cursor = db.get_database().organizations.find(
        {"saasPlanRequest": {"$exists": True}},
        {"slug": 1, "saasPlanRequest": 1},
    ).sort("saasPlanRequest.requestedAt", 1)
    found = False
    async for org in cursor:
        found = True
        request = org["saasPlanRequest"]
        print(f"{org['slug']}\t{request['plan']}\t{request['interval']}")
    if not found:
        print("No pending plan requests.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("requests", help="List pending workspace plan requests")
    record = actions.add_parser("record", help="Record a confirmed payment and grant plan access")
    record.add_argument("--workspace", required=True, help="Exact workspace address")
    record.add_argument("--plan", required=True, choices=PLAN_NAMES)
    record.add_argument("--interval", required=True, choices=("monthly", "yearly"))
    record.add_argument("--paid-through", required=True, type=date.fromisoformat)
    record.add_argument("--amount-paise", required=True, type=int)
    record.add_argument("--seats", required=True, type=int)
    record.add_argument("--whatsapp-accounts", required=True, type=int)
    record.add_argument("--ai-requests", required=True, type=int, help="Workspace allowance per UTC month")
    args = parser.parse_args()
    if args.action == "requests":
        asyncio.run(list_requests())
        return
    if not (1 <= args.seats <= 10000 and 1 <= args.whatsapp_accounts <= 10000 and
            1 <= args.ai_requests <= 10000000 and 1 <= args.amount_paise <= 1000000000):
        parser.error("Enter positive, supported amounts and limits.")
    try:
        asyncio.run(record_plan(args))
    except (ValueError, OverflowError, ZoneInfoNotFoundError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
