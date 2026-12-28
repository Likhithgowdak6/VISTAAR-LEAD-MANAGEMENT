"""Workspace health and downloadable monthly reports for account managers."""

import asyncio
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from app.takeover import CANCELLED
from fastapi import APIRouter, Depends, Query, Response

from app import db
from app.analytics_pipelines import FAILED_STATUSES
from app.csv import CsvColumn, to_csv
from app.deps import AuthContext, require_permission, require_feature
from app.permissions import INVOICES_READ, SETTINGS_MANAGE
from app.sales_report import collected_paise, lead_match, money_amount
from app.saas import error
from app.serialization import serialize_date

router = APIRouter(dependencies=[Depends(require_feature("sales_reports"))])
_require_manage = require_permission(SETTINGS_MANAGE)


def month_window(month: str | None, zone: ZoneInfo, now: datetime) -> tuple[str, datetime, datetime]:
    local_now = now.astimezone(zone)
    try:
        start = datetime.strptime(month, "%Y-%m").replace(tzinfo=zone) if month else local_now.replace(
            day=1, hour=0, minute=0, second=0, microsecond=0,
        )
        next_month = start.replace(month=start.month + 1) if start.month < 12 else start.replace(
            year=start.year + 1, month=1,
        )
    except (ValueError, OverflowError):
        raise error(400, "INVALID_REPORT_MONTH", "Choose a valid report month.") from None
    if start > local_now:
        raise error(400, "INVALID_REPORT_MONTH", "Choose this month or an earlier month.")
    return start.strftime("%Y-%m"), start.astimezone(timezone.utc), next_month.astimezone(timezone.utc)


async def monthly_report(auth: AuthContext, month: str | None, now: datetime) -> dict:
    database = db.get_database()
    organization = auth.organization
    org_id = auth.organization_id
    zone = ZoneInfo((organization.get("businessProfile") or {}).get("timezone") or "Asia/Kolkata")
    key, start, end = month_window(month, zone, now)
    window = {"$gte": start, "$lt": min(end, now)}
    automated = {"organizationId": org_id, "direction": "out", "authoredBy": "ai", "createdAt": window}
    totals = await asyncio.gather(
        database.conversations.count_documents({**lead_match(org_id), "createdAt": window}),
        database.messages.count_documents({**automated, "status": {"$in": ["sent", "delivered", "read"]}}),
        database.messages.count_documents({**automated, "status": {"$in": list(FAILED_STATUSES)},
                                          "lastDeliveryError": {"$nin": list(CANCELLED)}}),
        database.capi_events.count_documents({"organizationId": org_id, "createdAt": window, "state": "failed"}),
    )
    return {
        "month": key,
        "timeZone": str(zone),
        "newLeads": totals[0],
        "automatedMessagesSent": totals[1],
        "automatedMessagesFailed": totals[2],
        "conversionEventsFailed": totals[3],
        "collected": money_amount(await collected_paise(database, org_id, start, min(end, now)))
        if auth.has_permission(INVOICES_READ) else None,
    }


@router.get("/operations")
async def operations(month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
                     auth: AuthContext = Depends(_require_manage)):
    database = db.get_database()
    org_id = auth.organization_id
    whatsapp = database.whatsappaccounts.find(
        {"organizationId": org_id, "status": {"$in": ["disconnected", "blocked"]}},
        {"name": 1, "status": 1},
    )
    instagram = database.instagramaccounts.find(
        {"organizationId": org_id, "status": {"$in": ["disconnected", "needs_attention"]}},
        {"username": 1, "pageName": 1, "status": 1},
    )
    report, whatsapp_rows, instagram_rows = await asyncio.gather(
        monthly_report(auth, month, db.utc_now()), whatsapp.to_list(length=50), instagram.to_list(length=50),
    )
    disconnected = [
        {"channel": "WhatsApp", "name": row.get("name") or "WhatsApp account", "status": row["status"]}
        for row in whatsapp_rows
    ] + [
        {"channel": "Instagram", "name": row.get("username") or row.get("pageName") or "Instagram account",
         "status": row["status"]}
        for row in instagram_rows
    ]
    return {"data": {"report": report, "attentionAccounts": disconnected, "asOf": serialize_date(db.utc_now())}}


@router.get("/operations/report.csv", dependencies=[Depends(require_feature("full_reporting"))])
async def download_report(month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
                          auth: AuthContext = Depends(_require_manage)):
    report = await monthly_report(auth, month, db.utc_now())
    labels = [
        ("month", "Month"),
        ("timeZone", "Time zone"),
        ("newLeads", "New leads"),
        ("automatedMessagesSent", "AI messages sent"),
        ("automatedMessagesFailed", "AI messages with delivery failures"),
        ("conversionEventsFailed", "Failed conversion events"),
    ]
    if report["collected"] is not None:
        labels.append(("collected", "Collected (INR)"))
    columns = [CsvColumn(label, lambda row, key=key: row[key]) for key, label in labels]
    return Response(
        content=to_csv([report], columns), media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="vistaar-{report["month"]}.csv"',
                 "Cache-Control": "no-store"},
    )
