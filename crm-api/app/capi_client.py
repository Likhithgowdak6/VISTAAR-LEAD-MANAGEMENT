"""
Posting a batch of CRM events to Meta's Conversions API.

A SEPARATE CLIENT FROM `meta_graph_client`, PINNED TO ITS OWN VERSION, and that is deliberate.
The Lead Ads importer is pinned to v25.0 and works; bumping the shared constant to add a new
feature would change how every existing lead is fetched as a side effect of shipping this one.
Meta keeps a version usable for two years after its successor ships, so v25.0 is in no danger -
but a new integration should not start life on an old schema either. The two move independently
until somebody decides to align them, which is a change worth making on purpose.

Its FAILURE KINDS are reused, because a 190 means the same thing here as it does there: the token is
gone and retrying cannot fix it. The WORDING is not: the importer's messages talk about Page tokens
and `leads_retrieval`, which send an admin to the wrong screen. One kind is added, `rejected`: Meta
refused the event itself, so sending the same thing again cannot work.

META'S OWN ERROR TEXT IS NEVER REPEATED. It can quote back the request, and these messages are stored
and shown on a screen. Only its numeric code is kept, which is what somebody needs to search for.

THE ACCESS TOKEN NEVER APPEARS IN A LOG OR AN ERROR. It goes in the request body, not the URL, so
it cannot be captured by anything that records request lines.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any

import httpx

from app.config import settings
from app.domain.capi_events import GRAPH_API_VERSION
from app.lead_sources_common import META_GRAPH_FAILURE_KINDS, MetaGraphError

CAPI_BASE_URL = "https://graph.facebook.com"

DEFAULT_TIMEOUT_MS = 15000

#: Meta refused the event itself. Retrying the same payload cannot succeed.
REJECTED = "rejected"

#: Longest pause taken from a rate-limit response, so a bad header cannot stop delivery for days.
MAX_RETRY_AFTER_SECONDS = 24 * 3600


class CapiError(MetaGraphError):
    """
    A failed send.

    `uncertain` means there was no clear answer, so Meta may have counted the events. That matters
    because Meta only recognises a repeated `event_id` for 48 hours.
    """

    def __init__(
        self,
        message: str,
        *,
        retry_after_seconds: int | None = None,
        uncertain: bool = False,
        **kwargs: Any,
    ) -> None:
        super().__init__(message, **kwargs)
        self.retry_after_seconds = retry_after_seconds
        self.uncertain = uncertain


def _retry_after_seconds(headers: Any) -> int | None:
    """How long Meta asked us to wait: `Retry-After`, or minutes in its business usage header."""
    waits: list[float] = []

    try:
        waits.append(float(headers.get("retry-after") or 0))
    except ValueError:
        pass

    try:
        usage = json.loads(headers.get("x-business-use-case-usage") or "{}")
        for rows in usage.values():
            waits.extend(float(row.get("estimated_time_to_regain_access") or 0) * 60 for row in rows)
    except (ValueError, TypeError, AttributeError):
        pass

    longest = max(waits, default=0)

    # `<` also discards NaN, and the cap handles infinity.
    return int(min(longest, MAX_RETRY_AFTER_SECONDS)) if 0 < longest else None


def to_capi_error(payload: Any, http_status: int, headers: Any = None) -> CapiError:
    """Sorts a refusal into: fix the connection, wait, the event is bad, or try again."""
    body = payload.get("error") if isinstance(payload, dict) else None
    body = body if isinstance(body, dict) else {}
    code = body.get("code") if isinstance(body.get("code"), int) else None
    subcode = body.get("error_subcode") if isinstance(body.get("error_subcode"), int) else None

    suffix = f" (Meta code {code}{f'/{subcode}' if subcode else ''})" if code is not None else ""
    details = {"meta_code": code, "meta_subcode": subcode, "http_status": http_status}

    if code in (102, 190, 463, 467) or (code is None and http_status == 401):
        return CapiError(
            "Meta no longer accepts this access token. Generate a new one in Events Manager and "
            f"save it here.{suffix}",
            code="META_TOKEN_EXPIRED",
            failure_kind=META_GRAPH_FAILURE_KINDS.NEEDS_ATTENTION,
            **details,
        )

    if (
        code == 10
        or (code is not None and 200 <= code <= 299)
        or code == 803
        or (code == 100 and subcode == 33)
        or (code is None and http_status in (403, 404))
    ):
        return CapiError(
            "This access token cannot send events to this dataset. Check the dataset ID, and "
            f"generate the token from that same dataset.{suffix}",
            code="META_PERMISSION_DENIED",
            failure_kind=META_GRAPH_FAILURE_KINDS.NEEDS_ATTENTION,
            **details,
        )

    if (
        code in (4, 17, 32, 341, 368, 613)
        or (code is not None and 80_000 <= code <= 80_014)
        or http_status == 429
    ):
        return CapiError(
            f"Meta asked us to slow down. Events stay queued and are sent later.{suffix}",
            code="META_RATE_LIMITED",
            failure_kind=META_GRAPH_FAILURE_KINDS.RATE_LIMITED,
            retry_after_seconds=_retry_after_seconds(headers or {}),
            **details,
        )

    if code == 100 and body.get("is_transient") is not True and http_status < 500:
        return CapiError(
            f"Meta rejected this event as invalid.{suffix}",
            code="META_EVENT_REJECTED",
            failure_kind=REJECTED,
            **details,
        )

    return CapiError(
        f"Meta is having a temporary problem. It will be tried again.{suffix}",
        code="META_TRANSIENT_ERROR",
        failure_kind=META_GRAPH_FAILURE_KINDS.TRANSIENT,
        uncertain=http_status >= 500 or http_status < 400,
        **details,
    )


def build_events_url(dataset_id: str) -> str:
    return f"{CAPI_BASE_URL}/{GRAPH_API_VERSION}/{dataset_id}/events"


async def post_events(
    *,
    dataset_id: str,
    access_token: str,
    events: list[dict[str, Any]],
    test_event_code: str | None = None,
    meta_login: bool = False,
    client: httpx.AsyncClient | None = None,
    timeout_ms: int = DEFAULT_TIMEOUT_MS,
) -> dict[str, Any]:
    """
    Sends one batch and returns Meta's report of it.

    THE TOKEN IS IN THE BODY, NOT THE QUERY STRING. Meta accepts either; a query string is
    recorded by proxies, load balancers and its own error messages.

    `test_event_code` makes the batch show up in the Test Events tab. It does NOT keep the events
    out of the dataset: Meta says test events "are not dropped" and still feed targeting and
    measurement. It is passed through exactly as configured and never defaulted.

    Raises `MetaGraphError`, already classified as transient or needing attention, so the caller
    can decide between retrying and stopping without parsing Meta's error codes again.
    """
    body: dict[str, Any] = {
        "data": events,
        "access_token": access_token,
    }

    if meta_login:
        if not settings.meta_app_secret:
            raise CapiError(
                "Meta login is not configured on the server. Ask a workspace administrator to check the connection.",
                code="META_LOGIN_NOT_CONFIGURED", failure_kind=META_GRAPH_FAILURE_KINDS.NEEDS_ATTENTION,
            )
        body["appsecret_proof"] = hmac.new(
            settings.meta_app_secret.encode(), access_token.encode(), hashlib.sha256,
        ).hexdigest()

    if test_event_code:
        body["test_event_code"] = test_event_code

    timeout = timeout_ms / 1000.0
    url = build_events_url(dataset_id)

    async def _send(c: httpx.AsyncClient) -> httpx.Response:
        return await c.post(url, json=body, timeout=timeout)

    try:
        if client is not None:
            response = await _send(client)
        else:
            async with httpx.AsyncClient() as owned:
                response = await _send(owned)
    except httpx.HTTPError as exc:
        # A timeout and a dropped connection are indistinguishable from here, and BOTH may have
        # been delivered. Transient is the only honest classification: the batch is retried, and
        # Meta's own `event_id` deduplication is what stops a double count.
        raise CapiError(
            "Meta could not be reached. It will be tried again.",
            code="META_TRANSIENT_ERROR",
            failure_kind=META_GRAPH_FAILURE_KINDS.TRANSIENT,
            uncertain=True,
        ) from exc

    try:
        payload = response.json()
    except (json.JSONDecodeError, ValueError):
        payload = None

    report = payload if isinstance(payload, dict) else {}

    # A success is a 200 that says how many events were taken. Anything else, including a proxy's
    # own 200 page, is not proof that a conversion arrived.
    if (
        response.status_code != 200
        or "error" in report
        or not isinstance(report.get("events_received"), int)
    ):
        raise to_capi_error(payload, response.status_code, response.headers)

    return {
        # How many Meta says it took. Compared against what we sent, because a 200 that received
        # fewer events than were posted is a silent partial loss.
        "events_received": report.get("events_received"),
        "fbtrace_id": report.get("fbtrace_id"),
        "messages": report.get("messages") or [],
    }
