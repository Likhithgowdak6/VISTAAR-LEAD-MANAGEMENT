"""
The Leads list's "Lead form" filter: which Meta form each lead came through.

NOTHING NEW IS STORED. Every Meta submission already keeps its `formId` and `formName` on
`leadsubmissions`, linked to the lead by `conversationId`, and the page sits on the lead source
that imported it. So the filter reaches older leads without a migration, and a lead with no
recorded form is simply never matched - it is not guessed at from a campaign or an answer.

THE ID IS THE IDENTITY, the name is only a label. Two forms may share a name, and one form may be
renamed. A lead who submitted two forms belongs to both, so it is found under either.

COUNTS START FROM THE CALLER'S OWN LIST FILTER. A form is offered only when a lead this person can
open matches it, which is what keeps a colleague's form names and totals out of the menu.
"""

from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from bson import ObjectId

from app import db

LEAD_SUBMISSIONS = "leadsubmissions"
HAS_FORM = {"$type": "string", "$ne": ""}
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


async def ensure_lead_form_index() -> None:
    await db.get_database()[LEAD_SUBMISSIONS].create_index(
        [("organizationId", 1), ("formId", 1), ("conversationId", 1)], name="lead_form_filter")


async def conversation_ids_for_form(organization_id: ObjectId, form_id: str) -> list[ObjectId]:
    ids = await db.get_database()[LEAD_SUBMISSIONS].distinct(
        "conversationId", {"organizationId": organization_id, "formId": form_id})
    return [value for value in ids if value]


def _text(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def _aware(value: Any) -> datetime:
    if not isinstance(value, datetime):
        return _EPOCH
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def label_forms(options: list[dict[str, Any]]) -> None:
    """Name first; the page, then the ID, are added only where the name alone is ambiguous."""
    def repeated(key: str) -> set[str]:
        seen: dict[str, int] = defaultdict(int)
        for option in options:
            seen[option[key].casefold()] += 1
        return {value for value, n in seen.items() if n > 1}

    for option in options:
        option["label"] = option["formName"] or f"Form {option['formId']}"
    shared = repeated("label")
    for option in options:
        if option["label"].casefold() in shared and option["pageName"]:
            option["label"] += f" ({option['pageName']})"
    shared = repeated("label")
    for option in options:
        if option["label"].casefold() in shared:
            option["label"] += f" · {option['formId']}"


async def list_lead_forms(organization_id: ObjectId, conversation_filter: dict[str, Any]) -> list[dict[str, Any]]:
    """The forms behind the leads `conversation_filter` matches, each with its distinct lead count."""
    database = db.get_database()
    groups = await database[LEAD_SUBMISSIONS].aggregate([
        {"$match": {"organizationId": organization_id, "formId": HAS_FORM, "conversationId": {"$ne": None}}},
        {"$group": {
            "_id": {"form": "$formId", "name": "$formName"},
            "leads": {"$addToSet": "$conversationId"},
            "sources": {"$addToSet": "$leadSourceId"},
            "latest": {"$max": "$createdAt"},
        }},
    ]).to_list(length=None)
    candidates = list({lead for group in groups for lead in group["leads"]})
    if not candidates:
        return []

    visible = {row["_id"] async for row in database["conversations"].find(
        {"$and": [conversation_filter, {"_id": {"$in": candidates}}]}, {"_id": 1})}

    forms: dict[str, dict[str, Any]] = {}
    # Newest first, so a renamed form shows its current name.
    for group in sorted(groups, key=lambda g: _aware(g.get("latest")), reverse=True):
        leads = visible.intersection(group["leads"])
        if not leads:
            continue
        form = forms.setdefault(group["_id"]["form"], {"leads": set(), "sources": [], "name": None})
        form["leads"] |= leads
        form["sources"] += [s for s in group["sources"] if s and s not in form["sources"]]
        form["name"] = form["name"] or _text(group["_id"].get("name"))

    source_ids = list({s for form in forms.values() for s in form["sources"]})
    sources = {} if not source_ids else {row["_id"]: row.get("meta") or {} async for row in database["leadsources"].find(
        {"organizationId": organization_id, "_id": {"$in": source_ids}},
        {"meta.pageName": 1, "meta.formId": 1, "meta.formName": 1})}

    options = []
    for form_id, form in forms.items():
        metas = [sources[s] for s in form["sources"] if s in sources]
        configured = next((_text(m.get("formName")) for m in metas if m.get("formId") == form_id and _text(m.get("formName"))), None)
        options.append({
            "formId": form_id,
            "formName": form["name"] or configured,
            "pageName": next((name for m in metas if (name := _text(m.get("pageName")))), None),
            "count": len(form["leads"]),
        })
    label_forms(options)
    return sorted(options, key=lambda o: (-o["count"], o["label"].casefold(), o["formId"]))
