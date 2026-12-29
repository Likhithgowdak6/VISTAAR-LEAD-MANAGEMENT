"""
Turning real CRM milestones into Conversions API events, and delivering them.

WHAT COUNTS AS A MILESTONE, AND WHAT DOES NOT. Every event here is driven by a state that
actually changed in this CRM:

  - `lead_received` when a Meta lead is imported. This is the "raw lead" event Meta asks for, and
    it is what makes Lead Coverage reach the 60% they require - without it, Meta sees qualified
    leads appearing for leads it was never told about.
  - `lead_qualified` / `lead_won` when the conversation stage changes. Not when somebody opens a
    thread, not when the AI replies.
  - `purchase` when MONEY ARRIVES - a row in the payment ledger. Deliberately NOT when an invoice
    is raised or issued. An invoice is a request for money; reporting it as a purchase would tell
    Meta a conversion happened every time the business asked to be paid, and would optimise the
    ad account toward people who are invoiced rather than people who pay.

DISABLED BY DEFAULT AND PER WORKSPACE. `record_milestone` is called from the ordinary CRM paths
and does nothing at all unless that organisation has connected a dataset AND enabled delivery AND
selected the milestone in question. A workspace that has never heard of CAPI pays one indexed
read for the organisation it had already loaded.

NOTHING HERE RAISES INTO A CRM REQUEST. A stage change must not fail because Meta is having a bad
afternoon, so every failure is swallowed into the queue and surfaced on the settings panel
instead.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

from app import db
from app.features import workspace_feature_enabled
from app.capi_client import REJECTED, post_events
from app.capi_credentials import decrypt_access_token
from app.capi_events_repository import (
    EVENTS,
    MAX_ATTEMPTS,
    build_event_document,
    cancel_pending,
    claim_batch,
    delivery_summary,
    enqueue,
    mark_failed,
    mark_sent,
    mark_state,
    mark_uncertain,
    organizations_with_pending,
    recent_failures,
    release_pending,
    retry_failed,
)
from app.domain.capi_events import (
    BATCH_SIZE,
    EVENT_NAMES,
    build_event,
    build_test_event,
    event_id,
    hash_email,
    hash_phone,
    normalize_lead_id,
    payload_is_matchable,
    MAX_BACKFILL_DAYS,
    SAFE_RESEND_HOURS,
    within_backfill_window,
)
from app.lead_sources_common import META_GRAPH_FAILURE_KINDS, MetaGraphError

logger = logging.getLogger("crm-api.capi")

#: How long to wait before retrying a transient failure. Grows with attempts so a Meta outage is
#: not hammered, capped so a recovered outage is not waited out for an hour.
RETRY_BACKOFF_SECONDS = (60, 300, 900, 1800, 3600, 3600)

#: How long a workspace waits after "slow down" when Meta does not say how long.
RATE_LIMIT_PAUSE_SECONDS = 900

#: Finding one bad event in a batch takes many requests, so the batch is held for longer.
ISOLATION_LEASE_SECONDS = 1800

#: How far back the sweep looks for owner answers saved by the Node service.
OWNER_ANSWER_LOOKBACK = timedelta(days=2)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _retry_delay(attempts: int) -> int:
    index = min(max(0, attempts), len(RETRY_BACKOFF_SECONDS) - 1)

    return RETRY_BACKOFF_SECONDS[index]


async def _capi_config(organization_id: Any, database: Any) -> dict[str, Any] | None:
    """
    The organisation's CAPI settings, or None if this workspace is not sending anything.

    Returns None for every reason that means "do nothing": no dataset, no token, not enabled.
    The caller does not need to tell those apart - they all mean the same thing at the call site.
    """
    organization = await database["organizations"].find_one(
        {"_id": organization_id}, {"capi": 1}
    )

    capi = (organization or {}).get("capi") or {}

    if not capi.get("enabled"):
        return None

    if not capi.get("datasetId") or not capi.get("encryptedAccessToken"):
        return None

    return capi


async def capi_enabled_for(*, organization_id: Any, db_override: Any = None) -> bool:
    """
    Whether this workspace reports anything at all.

    Exists so a caller can skip gathering a contact's details for a workspace that has never
    connected a dataset - which is most of them. One indexed read answers it.
    """
    database = db_override if db_override is not None else db.get_database()

    return await _capi_config(organization_id, database) is not None


async def resolve_lead_id(
    *, organization_id: Any, conversation_id: Any, db_override: Any = None
) -> int | None:
    """
    The Meta lead id behind a conversation, if it came from a Meta form.

    READ FROM `leadsubmissions`, which is where the importer already records it as `externalId`.
    Nothing is copied onto the conversation: duplicating an identifier means two places to keep
    in step, and this is read once per milestone, not per message. Served by the existing
    (organizationId, conversationId, submittedAt) index.

    THE NEWEST REAL ID WINS, not the newest row: somebody who filled a Meta form and later a website
    form is still the person Meta knows.

    `externalId` is only a Meta lead id when the lead actually came from Meta - for a CSV or a
    sheet without one the importer stores a row hash instead. `normalize_lead_id` rejects those
    by shape, which is why a walk-in lead simply reports no lead id rather than reporting a hash
    as though it were one.
    """
    database = db_override if db_override is not None else db.get_database()

    cursor = (
        database["leadsubmissions"]
        .find(
            {"organizationId": organization_id, "conversationId": conversation_id},
            {"externalId": 1},
        )
        .sort("submittedAt", -1)
        .limit(50)
    )

    async for submission in cursor:
        lead_id = normalize_lead_id(submission.get("externalId"))

        if lead_id is not None:
            return lead_id

    return None


async def record_milestone(
    *,
    organization_id: Any,
    event_key: str,
    subject_id: Any,
    occurred_at: datetime | None = None,
    contact: dict[str, Any] | None = None,
    conversation: dict[str, Any] | None = None,
    lead_id: Any = None,
    value_paise: int | None = None,
    db_override: Any = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """
    Queues one milestone, if this workspace reports it.

    Returns `{"outcome": ...}` describing what happened, for tests and for the caller's logs:
    `queued`, `duplicate`, `disabled`, `not_selected`, `before_enabled`, `unmatchable`, or
    `expired`. The last two also leave a row, without a payload, so the panel can count them.

    `subject_id` IS WHAT MAKES THE EVENT ID STABLE. For a stage change it is the conversation; for
    a purchase it is the payment row. Two payments against one invoice are two purchases; the same
    payment replayed is one.

    `now` pins the clock the 7-day window is measured against (tests); production passes nothing.
    """
    database = db_override if db_override is not None else db.get_database()

    if event_key not in EVENT_NAMES:
        raise ValueError(f"Not a reportable milestone: {event_key}.")

    capi = await _capi_config(organization_id, database)

    if capi is None:
        return {"outcome": "disabled"}

    if event_key not in set(capi.get("selectedEvents") or []):
        return {"outcome": "not_selected"}

    moment = _aware(occurred_at or now or db.utc_now())

    # Switching this on never sends history: importing last week's leads today is still last week.
    if capi.get("enabledAt") and moment < _aware(capi["enabledAt"]):
        return {"outcome": "before_enabled"}

    identifier = event_id(
        organization_id=organization_id, event_key=event_key, subject_id=subject_id
    )

    async def store(payload: dict[str, Any], *, state: str = "pending", reason: str | None = None):
        return await enqueue(
            build_event_document(
                organization_id=organization_id,
                event_id=identifier,
                event_key=event_key,
                event_time=moment,
                payload=payload,
                contact_id=(contact or {}).get("_id"),
                conversation_id=(conversation or {}).get("_id"),
                subject_id=subject_id,
                now=now or db.utc_now(),
                state=state,
                reason=reason,
            ),
            db_override=database,
        )

    if not within_backfill_window(moment, now=now):
        # Older than Meta's 7-day window, or implausibly in the future. Recorded as expired rather
        # than queued, so the panel shows it was dropped and why instead of silently losing it.
        await store({}, state="expired", reason="Meta only accepts events from the last 7 days.")

        return {"outcome": "expired"}

    # The Meta lead id is the match key that actually works. The importer already knows it and
    # passes it directly; everything else looks it up from the lead submission behind the thread.
    resolved_lead_id = normalize_lead_id(lead_id)

    if resolved_lead_id is None and (conversation or {}).get("_id") is not None:
        resolved_lead_id = await resolve_lead_id(
            organization_id=organization_id,
            conversation_id=conversation["_id"],
            db_override=database,
        )

    payload = build_event(
        event_key=event_key,
        event_time=moment,
        event_id_value=identifier,
        lead_id=resolved_lead_id,
        # Hashed HERE, at enqueue time, so no plaintext email or phone is ever written to the
        # queue. A dump of `capi_events` is digests, not a customer list.
        hashed_email=hash_email((contact or {}).get("email")),
        hashed_phone=hash_phone((contact or {}).get("phone")),
        value_paise=value_paise,
    )

    if not payload_is_matchable(payload):
        # Meta rejects an event with nothing to match on. Queuing it would spend an attempt to
        # learn that, so it is recorded as unmatchable and counted on the panel - a workspace with
        # many of these has an attribution problem worth seeing.
        await store(
            {},
            state="unmatchable",
            reason="No Meta lead ID, email or full phone number to match this lead with.",
        )

        return {"outcome": "unmatchable"}

    if await store(payload) is None:
        return {"outcome": "duplicate", "eventId": identifier}

    return {"outcome": "queued", "eventId": identifier}


async def deliver_for_organization(
    *,
    organization_id: Any,
    client: Any = None,
    now: datetime | None = None,
    db_override: Any = None,
) -> dict[str, int]:
    """
    Sends one organisation's queued events, in small batches.

    SMALL BATCHES ON PURPOSE. Meta accepts a thousand per request and answers the WHOLE request
    with an error when one event is malformed. The batch is then halved until the bad event is
    alone, so only that one fails. Repeating the good ones is safe: Meta keeps the first copy of an
    `event_id`.

    Never raises. A tenant whose token has been revoked must not stop every other tenant's events
    from being delivered.
    """
    database = db_override if db_override is not None else db.get_database()
    moment = now or db.utc_now()

    counts = {"sent": 0, "failed": 0, "expired": 0}

    capi = await _capi_config(organization_id, database)

    if capi is None:
        return counts

    try:
        token = decrypt_access_token(capi["encryptedAccessToken"])
    except Exception as exc:  # noqa: BLE001 - said on the panel, not only in a log
        logger.error("A saved Conversions API token could not be read: %s", type(exc).__name__)
        token = None

    if not token:
        await _record_connection_error(
            organization_id=organization_id,
            capi=capi,
            message="The saved access token could not be read. Save it again.",
            needs_attention=True,
            hold_until=moment + timedelta(seconds=RETRY_BACKOFF_SECONDS[-1]),
            moment=moment,
            database=database,
        )

        return counts

    batch = await claim_batch(
        organization_id=organization_id,
        limit=BATCH_SIZE,
        now=moment,
        db_override=database,
    )

    if not batch:
        return counts

    # Anything that aged out while queued is retired before the request is built, rather than
    # posted and rejected one event at a time.
    fresh: list[dict[str, Any]] = []
    stale: list[Any] = []
    unsafe: list[Any] = []

    for row in batch:
        first_doubt = row.get("uncertainAt")

        if not within_backfill_window(row["eventTime"], now=moment):
            stale.append(row["_id"])
        elif first_doubt and moment - _aware(first_doubt) > timedelta(hours=SAFE_RESEND_HOURS):
            unsafe.append(row["_id"])
        else:
            fresh.append(row)

    if unsafe:
        counts["failed"] += await mark_state(
            ids=unsafe,
            state="failed",
            reason=(
                "Meta may already have this event. It was not sent again, because after two days "
                "Meta could count it twice."
            ),
            now=moment,
            db_override=database,
        )


    if stale:
        counts["expired"] += await mark_state(
            ids=stale,
            state="expired",
            reason="Older than Meta's 7-day backfill window before it could be delivered.",
            now=moment,
            db_override=database,
        )

    if not fresh:
        return counts

    failure = await _send_rows(
        fresh, capi=capi, token=token, client=client, moment=moment, database=database, counts=counts
    )

    if failure is None:
        await _update_connection(
            organization_id,
            capi,
            {
                "capi.lastDeliveredAt": moment,
                "capi.lastError": None,
                "capi.lastErrorAt": None,
                "capi.needsAttention": False,
                "capi.holdUntil": None,
            },
            database,
        )

        return counts

    needs_attention = failure.failure_kind == META_GRAPH_FAILURE_KINDS.NEEDS_ATTENTION
    rate_limited = failure.failure_kind == META_GRAPH_FAILURE_KINDS.RATE_LIMITED
    hold_until = None

    # Both are about the whole workspace, so everything it has queued waits, not only this batch.
    if needs_attention:
        hold_until = moment + timedelta(seconds=RETRY_BACKOFF_SECONDS[-1])
    elif rate_limited:
        hold_until = moment + timedelta(seconds=_rate_limit_pause(failure))

    await _record_connection_error(
        organization_id=organization_id,
        capi=capi,
        message=str(failure),
        needs_attention=needs_attention,
        hold_until=hold_until,
        moment=moment,
        database=database,
    )

    logger.warning(
        "Conversions API delivery failed: organization=%s kind=%s code=%s",
        organization_id,
        failure.failure_kind,
        failure.code,
    )

    return counts


def _rate_limit_pause(failure: MetaGraphError) -> int:
    return getattr(failure, "retry_after_seconds", None) or RATE_LIMIT_PAUSE_SECONDS


async def _send_rows(
    rows: list[dict[str, Any]],
    *,
    capi: dict[str, Any],
    token: str,
    client: Any,
    moment: datetime,
    database: Any,
    counts: dict[str, int],
) -> MetaGraphError | None:
    """
    Sends rows and records what happened to each one.

    Returns None when Meta answered for every row, including a row it refused. Returns the failure
    when the CONNECTION is the problem, so the caller stops instead of trying the rest.
    """
    ids = [row["_id"] for row in rows]
    refusal = "Meta did not accept this event."

    try:
        report = await post_events(
            dataset_id=str(capi["datasetId"]),
            access_token=token,
            events=[row["payload"] for row in rows],
            test_event_code=capi.get("testEventCode"),
            **({"meta_login": True} if capi.get("credentialSource") == "meta" else {}),
            client=client,
        )
    except MetaGraphError as exc:
        if exc.failure_kind != REJECTED:
            await _hand_back(rows, exc, moment=moment, database=database)
            counts["failed"] += len(rows)

            return exc

        refusal = str(exc)
    else:
        received = report.get("events_received")

        if not isinstance(received, int) or received >= len(rows):
            counts["sent"] += await mark_sent(ids=ids, now=moment, db_override=database)

            return None

    if len(rows) == 1:
        counts["failed"] += await mark_state(
            ids=ids, state="failed", reason=refusal, now=moment, db_override=database
        )

        return None

    # Meta does not say WHICH event it refused, and may have kept the others.
    await mark_uncertain(
        ids=ids, now=moment, lease_seconds=ISOLATION_LEASE_SECONDS, db_override=database
    )

    middle = len(rows) // 2
    send = {
        "capi": capi, "token": token, "client": client,
        "moment": moment, "database": database, "counts": counts,
    }
    failure = await _send_rows(rows[:middle], **send)

    if failure is not None:
        await _hand_back(rows[middle:], failure, moment=moment, database=database)
        counts["failed"] += len(rows) - middle

        return failure

    return await _send_rows(rows[middle:], **send)


async def _hand_back(
    rows: list[dict[str, Any]], failure: MetaGraphError, *, moment: datetime, database: Any
) -> None:
    """Puts rows back in the queue after a connection-level failure, with the right wait."""
    rate_limited = failure.failure_kind == META_GRAPH_FAILURE_KINDS.RATE_LIMITED

    if rate_limited:
        delay = _rate_limit_pause(failure)
    elif failure.failure_kind == META_GRAPH_FAILURE_KINDS.NEEDS_ATTENTION:
        # A credential that Meta has rejected will be rejected again in a minute. Back it off to
        # the maximum rather than retrying six times in ten minutes against a dead token.
        delay = RETRY_BACKOFF_SECONDS[-1]
    else:
        delay = _retry_delay(max((row.get("attempts") or 0) for row in rows))

    await mark_failed(
        ids=[row["_id"] for row in rows],
        error=str(failure),
        retry_in_seconds=delay,
        count_attempt=not rate_limited,
        uncertain=getattr(failure, "uncertain", False),
        now=moment,
        db_override=database,
    )


async def _update_connection(
    organization_id: Any, capi: dict[str, Any], changes: dict[str, Any], database: Any
) -> None:
    """
    Writes to the connection a send was made with, and to no other.

    An admin can disconnect or replace the token while a batch is in flight. The result of the old
    one must not mark the new one broken, or leave a stub behind after a disconnect.
    """
    await database["organizations"].update_one(
        {
            "_id": organization_id,
            "capi.datasetId": capi["datasetId"],
            "capi.accessTokenSetAt": capi.get("accessTokenSetAt"),
        },
        {"$set": changes},
    )


async def _record_connection_error(
    *,
    organization_id: Any,
    capi: dict[str, Any],
    message: str,
    needs_attention: bool,
    hold_until: datetime | None,
    moment: datetime,
    database: Any,
) -> None:
    """
    Puts the reason on the settings panel.

    `needsAttention` is the difference between "Meta was busy, we will retry" and "your token is
    gone, nothing will work until you paste a new one". Only the second is worth interrupting
    somebody for, and conflating them trains people to ignore both.
    """
    changes: dict[str, Any] = {
        "capi.lastError": message[:500],
        "capi.lastErrorAt": moment,
        "capi.holdUntil": hold_until,
    }

    if needs_attention:
        changes["capi.needsAttention"] = True

    await _update_connection(organization_id, capi, changes, database)


# ---- What an admin does from the settings panel -----------------------------------------------


async def save_connection(
    *, organization_id: Any, connection: dict[str, Any], db_override: Any = None
) -> dict[str, Any] | None:
    """
    Stores a dataset and token.

    Replacing the token of the SAME dataset keeps delivery as it was and lets waiting events go at
    once. A DIFFERENT dataset starts switched off, and whatever was queued for the old one is
    cancelled: those events belong to another ad account.
    """
    database = db_override if db_override is not None else db.get_database()
    organization = await database["organizations"].find_one({"_id": organization_id}, {"capi": 1})
    existing = (organization or {}).get("capi") or {}
    same_dataset = existing.get("datasetId") == connection["datasetId"]

    connection = {
        **connection,
        "enabled": same_dataset and bool(existing.get("enabled")),
        "enabledAt": existing.get("enabledAt") if same_dataset else None,
        "lastDeliveredAt": existing.get("lastDeliveredAt") if same_dataset else None,
        "needsAttention": False,
        "holdUntil": None,
    }

    if not same_dataset:
        await cancel_pending(
            organization_id=organization_id,
            reason="The dataset was changed before this was sent.",
            db_override=database,
        )

    await database["organizations"].update_one(
        {"_id": organization_id}, {"$set": {"capi": connection}}
    )

    if same_dataset:
        await release_pending(organization_id=organization_id, db_override=database)

    return await database["organizations"].find_one({"_id": organization_id}, {"capi": 1})


async def set_delivery_enabled(
    *, organization_id: Any, enabled: bool, db_override: Any = None
) -> dict[str, Any] | None:
    """Switches delivery on or off. Returns None when there is no connection to switch on."""
    database = db_override if db_override is not None else db.get_database()

    if not enabled:
        # Filtered, so pausing a workspace that never connected does not create a stub.
        await database["organizations"].update_one(
            {"_id": organization_id, "capi": {"$exists": True}}, {"$set": {"capi.enabled": False}}
        )

        return await database["organizations"].find_one({"_id": organization_id}, {"capi": 1})

    # `enabledAt` moves only on a real off-to-on change: it is the line before which nothing is
    # sent, and pressing the button twice must not move it.
    await database["organizations"].update_one(
        {
            "_id": organization_id,
            "capi.datasetId": {"$type": "string"},
            "capi.encryptedAccessToken": {"$ne": None},
            "capi.enabled": {"$ne": True},
        },
        {"$set": {"capi.enabled": True, "capi.enabledAt": db.utc_now(), "capi.holdUntil": None}},
    )

    organization = await database["organizations"].find_one({"_id": organization_id}, {"capi": 1})
    capi = (organization or {}).get("capi") or {}

    return organization if capi.get("enabled") and capi.get("encryptedAccessToken") else None


async def disconnect(*, organization_id: Any, db_override: Any = None) -> int:
    """
    Forgets the dataset and token, and cancels what was not sent. Returns how many were cancelled.

    Credentials first, so nothing new is queued or sent while the queue is being cleared. Rows are
    kept: they are what stops an old event being sent again after reconnecting.
    """
    database = db_override if db_override is not None else db.get_database()

    await database["organizations"].update_one({"_id": organization_id}, {"$unset": {"capi": ""}})

    return await cancel_pending(
        organization_id=organization_id,
        reason="The dataset was disconnected before this was sent.",
        db_override=database,
    )


async def retry_failed_events(*, organization_id: Any, db_override: Any = None) -> int:
    """Queues failed events again and lets them go now. Same event ids, so no double counting."""
    database = db_override if db_override is not None else db.get_database()
    queued = await retry_failed(organization_id=organization_id, db_override=database)

    if queued:
        await database["organizations"].update_one(
            {"_id": organization_id, "capi": {"$exists": True}}, {"$set": {"capi.holdUntil": None}}
        )

    return queued


async def send_test_event(*, capi: dict[str, Any], client: Any = None) -> None:
    """
    Sends one made-up event with the workspace's test code. Raises `MetaGraphError` on failure.

    The caller has checked that a test code is set. Not queued and not counted: it is an answer to
    somebody pressing a button, not something that happened to a lead.
    """
    report = await post_events(
        dataset_id=str(capi["datasetId"]),
        access_token=decrypt_access_token(capi["encryptedAccessToken"]) or "",
        events=[build_test_event(event_id_value=f"test-{uuid4().hex}", now=db.utc_now())],
        test_event_code=capi["testEventCode"],
        **({"meta_login": True} if capi.get("credentialSource") == "meta" else {}),
        client=client,
    )

    if report.get("events_received") == 0:
        raise MetaGraphError("Meta answered but did not accept the test event.")


# ---- The background sweep ----------------------------------------------------------------------


async def collect_owner_answers(
    *, now: datetime | None = None, db_override: Any = None
) -> None:
    """
    Reports stages the owner set by answering a WhatsApp card.

    Those answers are saved by the Node service, which owns the WhatsApp socket and writes the stage
    itself, so `update_stage` never sees them. It does write an activity row, which is read here.
    The cards are only raised for leads that are not yet won, lost or closed, so an answer is a real
    move, and the stable event id makes reading the same row again harmless.
    """
    from app.capi_hooks import STAGE_MILESTONES, on_stage_changed

    database = db_override if db_override is not None else db.get_database()
    moment = now or db.utc_now()

    organizations = database["organizations"].find(
        {
            "capi.enabled": True,
            "capi.enabledAt": {"$ne": None},
            "capi.selectedEvents": {"$in": list(STAGE_MILESTONES.values())},
        },
        {"capi.enabledAt": 1},
    )

    async for organization in organizations:
        since = max(_aware(organization["capi"]["enabledAt"]), moment - OWNER_ANSWER_LOOKBACK)
        answers = database["activitylogs"].find(
            {
                "organizationId": organization["_id"],
                "eventType": "ai_brain.handover_resolved",
                "createdAt": {"$gte": since},
                "metadata.stage": {"$in": list(STAGE_MILESTONES)},
            },
            {"conversationId": 1, "createdAt": 1, "metadata.stage": 1},
        )

        async for answer in answers:
            stage = answer["metadata"]["stage"]
            subject = f"{answer.get('conversationId')}:{stage}"

            if await database[EVENTS].find_one(
                {
                    "organizationId": organization["_id"],
                    "eventId": event_id(
                        organization_id=organization["_id"],
                        event_key=STAGE_MILESTONES[stage],
                        subject_id=subject,
                    ),
                },
                {"_id": 1},
            ):
                continue

            conversation = await database["conversations"].find_one(
                {"_id": answer.get("conversationId"), "organizationId": organization["_id"]},
                {"organizationId": 1, "contactId": 1},
            )

            if conversation:
                await on_stage_changed(
                    {**conversation, "updatedAt": answer["createdAt"]},
                    stage=stage,
                    db_override=database,
                )


async def run_due_deliveries(
    *,
    limit: int = 25,
    client: Any = None,
    now: datetime | None = None,
    db_override: Any = None,
) -> dict[str, int]:
    """
    The sweep: every tenant that owes Meta anything, one batch each.

    ONE BATCH PER TENANT PER TICK, not everything they owe. A workspace that has just imported a
    thousand leads does not get to monopolise the runner, and whatever is left is still due on the
    next tick a minute later.

    `limit` counts only workspaces that may send. A locked workspace is skipped without using a
    slot, so any number of locked workspaces cannot starve the entitled ones behind them.
    """
    database = db_override if db_override is not None else db.get_database()
    moment = now or db.utc_now()

    totals = {"organizations": 0, "sent": 0, "failed": 0, "expired": 0}

    try:
        await collect_owner_answers(now=moment, db_override=database)
    except Exception as exc:  # noqa: BLE001 - must not stop what is already queued
        logger.error("Reading owner answers for Meta failed: %s", type(exc).__name__)

    organizations = await organizations_with_pending(now=moment, db_override=database)

    for organization_id in organizations:
        if totals["organizations"] >= max(1, limit):
            break

        # A workspace whose Conversions API feature is locked sends nothing. Its queued events are
        # kept while Meta would still accept them (an unlock within the window delivers them);
        # older ones are retired as expired here, since the delivery path that normally expires
        # them never runs for a locked workspace. None are deleted. The same goes for a workspace
        # that is paused, or waiting because Meta refused its token or asked it to slow down.
        try:
            entitled = await workspace_feature_enabled(organization_id, "conversions_api", database=database)
            capi = await _capi_config(organization_id, database) if entitled else None
            waiting = capi is None or (
                capi.get("holdUntil") is not None and _aware(capi["holdUntil"]) > moment
            )
        except Exception as exc:  # noqa: BLE001 - one tenant must not stop the sweep
            logger.error("Conversions API entitlement check failed for organization=%s %s",
                         organization_id, type(exc).__name__)
            continue

        if waiting:
            why = "delivery was paused or waiting" if entitled else "Conversions API was locked"

            try:
                totals["expired"] += await _expire_aged_out(organization_id, moment, database, why)
            except Exception as exc:  # noqa: BLE001
                logger.error("Conversions API expiry failed for organization=%s %s",
                             organization_id, type(exc).__name__)
            continue

        totals["organizations"] += 1

        try:
            counts = await deliver_for_organization(
                organization_id=organization_id,
                client=client,
                now=moment,
                db_override=database,
            )
        except Exception as exc:  # noqa: BLE001 - one tenant must not stop the sweep
            logger.error(
                "Conversions API sweep failed for organization=%s %s",
                organization_id,
                type(exc).__name__,
            )
            continue

        for key in ("sent", "failed", "expired"):
            totals[key] += counts.get(key, 0)

    return totals


async def _expire_aged_out(
    organization_id: Any, moment: datetime, database: Any, why: str
) -> int:
    """Retires a waiting workspace's pending events that are past Meta's backfill window."""
    result = await database[EVENTS].update_many(
        {
            "organizationId": organization_id,
            "state": "pending",
            "eventTime": {"$lt": moment - timedelta(days=MAX_BACKFILL_DAYS)},
        },
        {
            "$set": {
                "state": "expired",
                "leaseUntil": None,
                "lastError": f"Older than Meta's 7-day backfill window; {why}.",
                "lastErrorAt": moment,
                "updatedAt": moment,
            }
        },
    )

    return result.modified_count


async def delivery_status(*, organization_id: Any, db_override: Any = None) -> dict[str, Any]:
    """What the settings panel shows: counts by state and the most recent failures."""
    database = db_override if db_override is not None else db.get_database()

    return {
        "counts": await delivery_summary(
            organization_id=organization_id, db_override=database
        ),
        "recentFailures": await recent_failures(
            organization_id=organization_id, db_override=database
        ),
        "maxAttempts": MAX_ATTEMPTS,
        "collection": EVENTS,
    }
