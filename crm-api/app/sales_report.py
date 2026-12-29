"""Tenant-scoped conversion and collections reports from the lead and payment ledgers."""

import asyncio
from datetime import datetime, timedelta
from typing import Any

from app import db

TERMINAL_STAGES = ("won", "lost", "closed")
# A lead still being worked, whichever stage it is in: a workspace's own stages count as open.
OPEN_LEADS = {"stage": {"$nin": list(TERMINAL_STAGES)}, "status": {"$ne": "closed"}}
SOURCE_EXPRESSION = {"$ifNull": ["$leadSourceId", "$leadOrigin"]}


def money_amount(paise: int) -> str:
    rupees, pennies = divmod(paise, 100)
    return f"{rupees}.{pennies:02d}"


def lead_match(organization_id: Any) -> dict:
    return {"organizationId": organization_id, "kind": {"$ne": "owner_assistant"}, "deletedAt": None}


async def _groups(collection: Any, pipeline: list[dict]) -> list[dict]:
    return [row async for row in collection.aggregate(pipeline)]


def collections_match(organization_id: Any, start: datetime, end: datetime) -> dict:
    return {
        "organizationId": organization_id,
        "voidedAt": None,
        "amountPaise": {"$gt": 0},
        "paidAt": {"$gte": start, "$lt": end},
    }


async def collected_paise(database: Any, organization_id: Any, start: datetime, end: datetime) -> int:
    rows = await _groups(database.payments, [
        {"$match": collections_match(organization_id, start, end)},
        {"$group": {"_id": None, "totalPaise": {"$sum": "$amountPaise"}}},
    ])
    return rows[0]["totalPaise"] if rows else 0


def _cohort_pipeline(organization_id: Any, start: datetime, end: datetime, through: datetime) -> list[dict]:
    return [
        {"$match": {**lead_match(organization_id), "createdAt": {"$gte": start, "$lt": end}}},
        {"$lookup": {
            "from": "invoices",
            "localField": "_id",
            "foreignField": "conversationId",
            "pipeline": [
                {"$match": {"organizationId": organization_id}},
                {"$lookup": {
                    "from": "payments",
                    "localField": "_id",
                    "foreignField": "invoiceId",
                    "pipeline": [
                        {"$match": {"organizationId": organization_id, "voidedAt": None,
                                    "amountPaise": {"$gt": 0}, "paidAt": {"$lt": through}}},
                        {"$limit": 1},
                        {"$project": {"_id": 1}},
                    ],
                    "as": "payment",
                }},
                {"$match": {"payment.0": {"$exists": True}}},
                {"$limit": 1},
                {"$project": {"_id": 1}},
            ],
            "as": "paidInvoice",
        }},
        {"$group": {
            "_id": SOURCE_EXPRESSION,
            "leads": {"$sum": 1},
            "paidLeads": {"$sum": {"$cond": [{"$gt": [{"$size": "$paidInvoice"}, 0]}, 1, 0]}},
        }},
    ]


def _collections_pipeline(organization_id: Any, start: datetime, end: datetime) -> list[dict]:
    return [
        {"$match": collections_match(organization_id, start, end)},
        {"$group": {"_id": "$invoiceId", "paise": {"$sum": "$amountPaise"}}},
        {"$lookup": {
            "from": "invoices",
            "localField": "_id",
            "foreignField": "_id",
            "pipeline": [{"$match": {"organizationId": organization_id}},
                         {"$project": {"conversationId": 1}}],
            "as": "invoice",
        }},
        {"$lookup": {
            "from": "conversations",
            "localField": "invoice.conversationId",
            "foreignField": "_id",
            "pipeline": [
                {"$match": {"organizationId": organization_id, "kind": {"$ne": "owner_assistant"}}},
                {"$project": {"source": SOURCE_EXPRESSION}},
            ],
            "as": "conversation",
        }},
        {"$group": {
            "_id": {
                "source": {"$ifNull": [{"$first": "$conversation.source"}, None]},
                "linked": {"$gt": [{"$size": "$conversation"}, 0]},
            },
            "paise": {"$sum": "$paise"},
        }},
    ]


def _stalled_pipeline(organization_id: Any, now: datetime) -> list[dict]:
    return [
        {"$match": {**lead_match(organization_id), **OPEN_LEADS}},
        {"$group": {
            "_id": {"$ifNull": ["$stage", "new"]},
            "openLeads": {"$sum": 1},
            "stalledLeads": {"$sum": {"$cond": [
                {"$lte": [{"$max": ["$lastInboundAt", "$lastOutboundAt", "$createdAt"]},
                          now - timedelta(days=7)]},
                1, 0,
            ]}},
        }},
        {"$sort": {"stalledLeads": -1, "_id": 1}},
    ]


async def sales_report(organization_id: Any, start: datetime, end: datetime, now: datetime) -> dict:
    database = db.get_database()
    through = min(end, now)
    cohort, collections, stalls = await asyncio.gather(
        _groups(database.conversations, _cohort_pipeline(organization_id, start, end, through)),
        _groups(database.payments, _collections_pipeline(organization_id, start, through)),
        _groups(database.conversations, _stalled_pipeline(organization_id, now)),
    )

    by_source = {row["_id"]: {"leads": row["leads"], "paidLeads": row["paidLeads"], "collectedPaise": 0}
                 for row in cohort}
    unlinked = 0
    for row in collections:
        if row["_id"]["linked"]:
            source = row["_id"]["source"]
            group = by_source.setdefault(source, {"leads": 0, "paidLeads": 0, "collectedPaise": 0})
            group["collectedPaise"] += row["paise"]
        else:
            unlinked += row["paise"]

    names = {"website": "Website enquiry form"}
    source_ids = [source for source in by_source if source is not None and source != "website"]
    if source_ids:
        async for source in database.leadsources.find(
            {"organizationId": organization_id, "_id": {"$in": source_ids}}, {"name": 1},
        ):
            names[source["_id"]] = source.get("name")
    stages = {}
    # Preserve user-defined labels, including for archived stages with open leads.
    if stalls:
        async for row in database.stages.find(
            {"organizationId": organization_id, "key": {"$in": [stage["_id"] for stage in stalls]}},
            {"key": 1, "label": 1},
        ):
            stages[row["key"]] = row["label"]

    rows = [{
        "sourceId": str(source) if source is not None else None,
        "sourceName": (names.get(source) or "Unavailable source") if source is not None else "Direct or unattributed",
        **counts,
        "collected": money_amount(counts["collectedPaise"]),
    } for source, counts in by_source.items()]
    rows.sort(key=lambda row: (-row["collectedPaise"], -row["leads"], row["sourceName"]))
    return {
        "sources": rows,
        "leads": sum(row["leads"] for row in rows),
        "paidLeads": sum(row["paidLeads"] for row in rows),
        "collected": money_amount(sum(row["collectedPaise"] for row in rows) + unlinked),
        "unlinkedCollections": money_amount(unlinked),
        "stages": [{
            "stage": row["_id"],
            "label": stages.get(row["_id"]) or row["_id"].replace("-", " ").capitalize(),
            "openLeads": row["openLeads"],
            "stalledLeads": row["stalledLeads"],
        } for row in stalls],
    }
