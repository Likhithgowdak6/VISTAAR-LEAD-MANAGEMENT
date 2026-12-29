"""
The Conversions API from end to end: a lead imported from Meta, a stage moved through the real CRM
route, the background sweep, and a fake Meta answering over HTTP. Nothing leaves this machine.

The fake sits at the network layer, so the real client, real error sorting and real queue all run.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import capi_service, db
from app.capi_client import post_events
from app.capi_events_repository import EVENTS, MAX_ATTEMPTS, ensure_capi_indexes
from app.capi_service import run_due_deliveries
from app.conversations_repository import update_stage
from app.deps import AuthContext, authenticate, require_password_changed
from app.domain.capi_events import DEFAULT_SELECTED_EVENTS, hash_email, hash_phone
from app.lead_pipeline import create_lead_pipeline
from app.main import app
from app.meta_lead_mapper import map_meta_graph_lead

ORG, OTHER_ORG = ObjectId(), ObjectId()
TOKEN = "EAAfakeConversionsApiTokenForTests0001"
DATASET = "1234567890123"
META_LEAD_ID = "1234567890123456"
PHONE, EMAIL = "919876543210", "riya@example.com"
CONNECT = {"datasetId": DATASET, "accessToken": TOKEN}
CAPI = "/api/v1/settings/capi"


class FakeMeta:
    """Answers like graph.facebook.com. `answers` are used up first; then everything is accepted."""

    def __init__(self) -> None:
        self.bodies: list[dict] = []
        self.answers: list = []
        self.client = httpx.AsyncClient(transport=httpx.MockTransport(self._answer))

    def _answer(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "graph.facebook.com"
        assert TOKEN not in str(request.url)
        body = json.loads(request.content)
        self.bodies.append(body)
        answer = self.answers.pop(0) if self.answers else None

        if callable(answer):
            answer = answer(body)
        if isinstance(answer, Exception):
            raise answer

        return answer or httpx.Response(200, json={"events_received": len(body["data"])})

    @property
    def events(self) -> list[dict]:
        return [event for body in self.bodies for event in body["data"]]


def refusal(code: int, status: int = 400, headers: dict | None = None, **extra) -> httpx.Response:
    """A Meta error whose text quotes the request back, which must never reach a screen or a log."""
    message = f"Bad request for {EMAIL} using {TOKEN}"
    return httpx.Response(
        status, headers=headers, json={"error": {"code": code, "message": message, **extra}}
    )


@pytest_asyncio.fixture
async def database(monkeypatch):
    mock = AsyncMongoMockClient()["vistaar_capi_flow"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    await mock["organizations"].insert_many(
        [{"_id": ORG, "status": "active"}, {"_id": OTHER_ORG, "status": "active"}]
    )
    await ensure_capi_indexes(mock)
    return mock


@pytest_asyncio.fixture
async def meta(monkeypatch):
    fake = FakeMeta()

    async def through_the_fake(**kwargs):
        return await post_events(**{**kwargs, "client": fake.client})

    monkeypatch.setattr(capi_service, "post_events", through_the_fake)
    yield fake
    await fake.client.aclose()


@pytest_asyncio.fixture
async def api(database):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        sign_in()
        yield client
    app.dependency_overrides.clear()


def sign_in(organization=ORG, permissions=("settings.manage", "conversations.read_all")) -> None:
    auth = AuthContext(
        user={"_id": ObjectId(), "organizationId": organization, "status": "active"},
        organization={"_id": organization, "status": "active"},
        session={},
        permissions=list(permissions),
    )
    app.dependency_overrides[require_password_changed] = lambda: auth
    app.dependency_overrides[authenticate] = lambda: auth


async def turn_on(api, **over) -> None:
    assert (await api.put(CAPI, json={**CONNECT, **over})).status_code == 200
    assert (await api.post(f"{CAPI}/enabled", json={"enabled": True})).status_code == 200


async def import_lead(database, organization=ORG, *, lead_id=META_LEAD_ID, created=None) -> ObjectId:
    """The real importer, fed what the Graph API returns for a lead."""
    created = created or datetime.now(timezone.utc)
    lead = map_meta_graph_lead(
        {
            "id": lead_id,
            "created_time": created.strftime("%Y-%m-%dT%H:%M:%S+0000"),
            "form_id": "4455",
            "field_data": [
                {"name": "full_name", "values": ["Riya"]},
                {"name": "phone_number", "values": [f"+{PHONE}"]},
                {"name": "email", "values": [EMAIL]},
            ],
        }
    )
    source = {
        "_id": ObjectId(), "organizationId": organization, "whatsappAccountId": ObjectId(),
        "name": "Enquiry form", "defaultCountryCode": "91",
    }
    assert await create_lead_pipeline(fn_send_new_lead_alert=None).import_lead(source, lead) == "imported"
    row = await database["leadsubmissions"].find_one({"organizationId": organization}, sort=[("_id", -1)])
    return row["conversationId"]


async def move(api, conversation, stage) -> None:
    response = await api.patch(f"/api/v1/conversations/{conversation}/stage", json={"stage": stage})
    assert response.status_code == 200, response.text


async def rows(database, **query) -> list[dict]:
    return await database[EVENTS].find(query).sort("_id", 1).to_list(None)


async def sweep(after: timedelta = timedelta(0)) -> dict:
    return await run_due_deliveries(now=datetime.now(timezone.utc) + after)


# ---- From an imported lead to Meta -------------------------------------------------------------


@pytest.mark.asyncio
async def test_qualified_and_won_reach_meta_with_the_meta_lead_id(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)

    await move(api, conversation, "qualified")
    await move(api, conversation, "won")
    assert meta.bodies == [], "nothing may be sent from inside the CRM request"
    assert (await sweep())["sent"] == 2

    assert [event["event_name"] for event in meta.events] == ["QualifiedLead", "Won"]
    for event in meta.events:
        assert event["action_source"] == "system_generated"
        assert event["custom_data"] == {"event_source": "crm", "lead_event_source": "Aiware Os"}
        assert event["user_data"] == {
            "lead_id": int(META_LEAD_ID), "em": [hash_email(EMAIL)], "ph": [hash_phone(PHONE)],
        }
    assert "test_event_code" not in meta.bodies[0]

    # The queue holds no plain contact details, and a second sweep has nothing left to send.
    stored = str(await rows(database))
    assert EMAIL not in stored and PHONE not in stored
    await sweep(timedelta(days=1))
    assert len(meta.events) == 2


@pytest.mark.asyncio
async def test_a_later_website_form_does_not_hide_the_meta_lead_id(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)
    await database["leadsubmissions"].insert_one({
        "organizationId": ORG, "conversationId": conversation, "externalId": "website:abc",
        "submittedAt": datetime.now(timezone.utc) + timedelta(minutes=5),
    })

    await move(api, conversation, "qualified")

    assert (await rows(database))[0]["payload"]["user_data"]["lead_id"] == int(META_LEAD_ID)


@pytest.mark.asyncio
async def test_a_contact_detail_that_cannot_be_read_does_not_lose_the_event(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)
    await database["contacts"].update_many({}, {"$set": {"encryptedPhone": {"broken": True}}})

    await move(api, conversation, "qualified")

    assert "ph" not in (await rows(database))[0]["payload"]["user_data"]


# ---- Only real, new, chosen transitions --------------------------------------------------------


@pytest.mark.asyncio
async def test_setting_the_stage_a_lead_already_has_sends_nothing(api, database, meta):
    """The lead was qualified before this was switched on. Saving Qualified again is not news."""
    conversation = await import_lead(database)
    await move(api, conversation, "qualified")
    await turn_on(api)

    await move(api, conversation, "qualified")
    await update_stage(
        conversation_id=conversation, organization_id=ORG, stage="qualified", expected_stage="qualified"
    )

    assert await rows(database) == []


@pytest.mark.asyncio
async def test_off_by_default_and_nothing_historical_is_sent_after_enabling(api, database, meta):
    conversation = await import_lead(database)
    await move(api, conversation, "qualified")
    await api.put(CAPI, json=CONNECT)
    await move(api, conversation, "won")  # connected, but not switched on
    assert (await api.get(CAPI)).json()["data"]["enabled"] is False

    await api.post(f"{CAPI}/enabled", json={"enabled": True})
    await sweep()

    assert await rows(database) == [] and meta.bodies == []


@pytest.mark.asyncio
async def test_importing_older_leads_after_enabling_sends_nothing(api, database, meta):
    await turn_on(api, selectedEvents=["lead_received"])
    await import_lead(database, created=datetime.now(timezone.utc) - timedelta(days=2))
    assert await rows(database) == []

    # A lead that arrives afterwards is reported.
    await import_lead(
        database, lead_id="9876543210987654", created=datetime.now(timezone.utc) + timedelta(seconds=2)
    )
    assert [row["eventKey"] for row in await rows(database)] == ["lead_received"]


@pytest.mark.asyncio
async def test_a_lead_that_is_not_from_meta_is_not_reported_as_received(api, database, meta):
    await turn_on(api, selectedEvents=["lead_received"])
    await import_lead(
        database, lead_id="row-17", created=datetime.now(timezone.utc) + timedelta(seconds=2)
    )
    assert await rows(database) == []


@pytest.mark.asyncio
async def test_an_action_that_was_not_chosen_is_not_sent(api, database, meta):
    await turn_on(api, selectedEvents=["lead_won"])
    conversation = await import_lead(database)

    await move(api, conversation, "qualified")
    await move(api, conversation, "won")

    assert [row["eventKey"] for row in await rows(database)] == ["lead_won"]


@pytest.mark.asyncio
async def test_a_call_outcome_that_moves_the_stage_is_reported(api, database, meta):
    from app.permissions import PERMISSION_VALUES

    await turn_on(api)
    conversation = await import_lead(database)
    sign_in(permissions=PERMISSION_VALUES)

    for _ in range(2):
        response = await api.post(
            f"/api/v1/conversations/{conversation}/call-outcome",
            json={"outcome": "interested", "resumeAi": False},
        )
        assert response.status_code in (200, 201), response.text

    assert [row["eventKey"] for row in await rows(database)] == ["lead_qualified"]


@pytest.mark.asyncio
async def test_an_owner_answer_saved_by_the_node_service_is_reported_once(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)

    async def answer(when):
        await database["activitylogs"].insert_one({
            "organizationId": ORG, "conversationId": conversation, "createdAt": when,
            "eventType": "ai_brain.handover_resolved", "metadata": {"stage": "won"},
        })

    await answer(datetime.now(timezone.utc) - timedelta(days=1))  # before switching on
    await sweep()
    assert meta.events == []

    await answer(datetime.now(timezone.utc))
    await sweep()
    await sweep()
    assert [event["event_name"] for event in meta.events] == ["Won"]


@pytest.mark.asyncio
async def test_the_stage_still_changes_when_the_queue_is_down(api, database, meta, monkeypatch):
    await turn_on(api)
    conversation = await import_lead(database)

    async def broken(*args, **kwargs):
        raise RuntimeError("queue unavailable")

    monkeypatch.setattr(capi_service, "enqueue", broken)
    await move(api, conversation, "qualified")

    assert (await database["conversations"].find_one({"_id": conversation}))["stage"] == "qualified"


# ---- Failures ----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_temporary_failure_is_retried_with_the_same_event_id(api, database, meta):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")
    meta.answers = [httpx.ConnectTimeout("slow"), httpx.Response(503), httpx.Response(200, text="<html>")]

    for hours in range(3):
        await sweep(timedelta(hours=hours))
        assert (await rows(database))[0]["state"] == "pending"
    await sweep(timedelta(hours=4))

    assert (await rows(database))[0]["state"] == "sent"
    assert len({event["event_id"] for event in meta.events}) == 1 and len(meta.events) == 4
    assert (await api.get(CAPI)).json()["data"]["lastError"] is None


@pytest.mark.asyncio
async def test_one_bad_event_fails_alone_and_can_be_retried(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)
    await move(api, conversation, "qualified")
    await move(api, conversation, "won")

    def refuse_won(body):
        bad = any(event["event_name"] == "Won" for event in body["data"])
        return refusal(100, error_subcode=2804019) if bad else None

    meta.answers = [refuse_won] * 3
    await sweep()

    assert {row["eventKey"]: row["state"] for row in await rows(database)} == {
        "lead_qualified": "sent", "lead_won": "failed",
    }
    status = (await api.get(f"{CAPI}/status")).json()["data"]
    assert status["counts"]["failed"] == 1
    assert status["recentFailures"][0]["lastError"] == "Meta rejected this event as invalid. (Meta code 100/2804019)"

    before = (await rows(database, state="failed"))[0]["eventId"]
    assert (await api.post(f"{CAPI}/retry")).json()["data"] == {"queued": 1}
    await sweep(timedelta(seconds=5))
    assert (await rows(database, state="sent", eventKey="lead_won"))[0]["eventId"] == before


@pytest.mark.asyncio
async def test_retry_leaves_out_events_meta_might_count_twice(api, database, meta):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")
    long_ago = datetime.now(timezone.utc) - timedelta(hours=60)
    await database[EVENTS].update_many({}, {"$set": {"state": "failed", "uncertainAt": long_ago}})

    assert (await api.post(f"{CAPI}/retry")).json()["data"] == {"queued": 0}

    # The same rule holds when delivery itself was paused for days.
    await database[EVENTS].update_many({}, {"$set": {"state": "pending"}})
    await sweep(timedelta(seconds=5))
    assert meta.bodies == [] and (await rows(database))[0]["state"] == "failed"


@pytest.mark.asyncio
async def test_a_dead_token_stops_the_workspace_until_it_is_replaced(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)
    await move(api, conversation, "qualified")
    meta.answers = [refusal(190, status=401)]
    await sweep()
    await move(api, conversation, "won")
    await sweep(timedelta(minutes=5))
    assert len(meta.bodies) == 1, "a dead token must not be tried again every minute"

    data = (await api.get(CAPI)).json()["data"]
    assert data["needsAttention"] is True and "Generate a new one" in data["lastError"]

    assert (await api.put(CAPI, json=CONNECT)).json()["data"]["enabled"] is True
    await sweep(timedelta(seconds=5))
    assert {row["state"] for row in await rows(database)} == {"sent"}
    assert (await api.get(CAPI)).json()["data"]["needsAttention"] is False


@pytest.mark.asyncio
async def test_slow_down_waits_as_long_as_meta_asks_and_uses_no_attempt(api, database, meta):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")
    meta.answers = [refusal(80004, headers={"Retry-After": "7200"})]
    await sweep()

    row = (await rows(database))[0]
    assert (row["state"], row["attempts"]) == ("pending", 0)
    await sweep(timedelta(hours=1, minutes=50))
    assert len(meta.bodies) == 1
    await sweep(timedelta(hours=2, minutes=1))
    assert len(meta.bodies) == 2


@pytest.mark.asyncio
async def test_a_crash_after_claiming_does_not_strand_the_event(api, database, meta):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")
    meta.answers = [RuntimeError("process died")]
    await sweep()
    await sweep(timedelta(seconds=60))
    assert len(meta.bodies) == 1, "still claimed"
    await sweep(timedelta(seconds=200))
    assert (await rows(database))[0]["state"] == "sent"


@pytest.mark.asyncio
async def test_it_gives_up_after_the_last_attempt(api, database, meta):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")
    meta.answers = [httpx.Response(500)] * MAX_ATTEMPTS
    for hours in range(MAX_ATTEMPTS):
        await sweep(timedelta(hours=2 * hours))
    assert (await rows(database))[0]["state"] == "failed"


# ---- The settings routes -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_token_and_customer_data_never_come_back_or_get_logged(api, database, meta, caplog):
    caplog.set_level(logging.DEBUG)
    await turn_on(api, testEventCode="TEST12345")
    await move(api, await import_lead(database), "qualified")
    meta.answers = [refusal(100), refusal(190)]
    await sweep()
    test = await api.post(f"{CAPI}/test")
    assert test.status_code == 502

    seen = test.text + (await api.get(CAPI)).text + (await api.get(f"{CAPI}/status")).text
    organization = await database["organizations"].find_one({"_id": ORG})
    # A body that fails validation must not echo the token either.
    seen += (await api.put(CAPI, json={**CONNECT, "datasetId": "nope"})).text
    seen += (await api.put(CAPI, json={**CONNECT, "surprise": TOKEN})).text

    for text in (seen, str(organization), str(await rows(database)), caplog.text):
        assert TOKEN not in text and EMAIL not in text and PHONE not in text


@pytest.mark.asyncio
async def test_the_test_button_needs_a_code_and_sends_only_made_up_data(api, database, meta):
    assert (await api.post(f"{CAPI}/test")).status_code == 409
    await api.put(CAPI, json=CONNECT)
    assert (await api.post(f"{CAPI}/test")).json()["error"]["code"] == "CAPI_TEST_CODE_REQUIRED"
    assert meta.bodies == []

    await import_lead(database)
    await api.put(CAPI, json={**CONNECT, "testEventCode": "TEST12345"})
    assert (await api.post(f"{CAPI}/test")).status_code == 200

    assert meta.bodies[0]["test_event_code"] == "TEST12345"
    assert meta.events[0]["event_name"] == "AiwareTestEvent"
    assert meta.events[0]["user_data"] == {"em": [hash_email("capi-test@example.com")]}
    assert await rows(database) == []


@pytest.mark.asyncio
async def test_disconnecting_forgets_the_token_and_cancels_the_queue(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)
    await move(api, conversation, "qualified")

    response = await api.delete(CAPI)
    assert response.json()["data"]["cancelledEvents"] == 1
    assert "capi" not in await database["organizations"].find_one({"_id": ORG})

    await turn_on(api)
    await sweep()
    assert meta.bodies == [] and (await rows(database))[0]["state"] == "cancelled"


@pytest.mark.asyncio
async def test_a_different_dataset_starts_off_and_gets_nothing_from_the_old_one(api, database, meta):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")

    changed = await api.put(CAPI, json={**CONNECT, "datasetId": "9999999999999"})

    assert changed.json()["data"]["enabled"] is False
    assert (await rows(database))[0]["state"] == "cancelled"


@pytest.mark.asyncio
@pytest.mark.parametrize("disconnect_first", [False, True])
async def test_failed_events_never_follow_to_a_new_dataset(api, database, meta, disconnect_first):
    await turn_on(api)
    await move(api, await import_lead(database), "qualified")
    await database["capi_events"].update_many({}, {"$set": {"state": "failed"}})

    if disconnect_first:
        await api.delete(CAPI)
    await api.put(CAPI, json={**CONNECT, "datasetId": "9999999999999"})
    await api.post(f"{CAPI}/enabled", json={"enabled": True})

    assert (await api.post(f"{CAPI}/retry")).json()["data"]["queued"] == 0
    await sweep()
    assert meta.bodies == [] and (await rows(database))[0]["state"] == "cancelled"


@pytest.mark.asyncio
async def test_a_new_connection_chooses_qualified_and_won(api):
    data = (await api.put(CAPI, json=CONNECT)).json()["data"]
    assert data["selectedEvents"] == list(DEFAULT_SELECTED_EVENTS)
    assert (await api.post(f"{CAPI}/events", json={"selectedEvents": ["lead_won"]})).status_code == 200
    assert (await api.post(f"{CAPI}/events", json={"selectedEvents": []})).status_code == 400


@pytest.mark.asyncio
async def test_another_workspace_is_untouched(api, database, meta):
    await turn_on(api)
    conversation = await import_lead(database)
    await move(api, conversation, "qualified")

    sign_in(OTHER_ORG)
    assert (await api.get(CAPI)).json()["data"]["connected"] is False
    assert (await api.get(f"{CAPI}/status")).json()["data"]["counts"]["pending"] == 0
    other = await import_lead(database, OTHER_ORG)
    await move(api, other, "qualified")
    await api.delete(CAPI)

    assert [(row["organizationId"], row["state"]) for row in await rows(database)] == [(ORG, "pending")]


@pytest.mark.asyncio
async def test_staff_are_refused_everywhere(api):
    sign_in(permissions=["conversations.read_all"])
    for method, path, body in (
        ("GET", "", None), ("PUT", "", CONNECT), ("DELETE", "", None), ("GET", "/status", None),
        ("POST", "/enabled", {"enabled": True}), ("POST", "/events", {"selectedEvents": ["lead_won"]}),
        ("POST", "/test", None), ("POST", "/retry", None),
    ):
        response = await api.request(method, CAPI + path, json=body)
        assert response.status_code == 403, (method, path)


# ---- The worker --------------------------------------------------------------------------------


def test_the_worker_really_starts_delivery():
    """crm-worker does not set ENABLE_BACKGROUND_RUNNERS, which used to leave this one off."""
    from app.config import settings
    from app.runners import create_all_runners

    assert settings.enable_background_runners is False
    runner = next(r for r in create_all_runners().runners if getattr(r, "name", "") == "capi_delivery")
    assert runner.enabled is True


@pytest.mark.asyncio
async def test_connect_with_meta_http_flow(api, monkeypatch):
    from urllib.parse import parse_qs, urlsplit
    from unittest.mock import AsyncMock
    from app import capi_oauth

    api.base_url = httpx.URL("https://crm.test")
    monkeypatch.setattr(capi_oauth.settings, "meta_app_id", "1234567")
    monkeypatch.setattr(capi_oauth.settings, "meta_app_secret", "fixture-secret")
    monkeypatch.setattr(capi_oauth.settings, "capi_meta_config_id", "9876543")
    monkeypatch.setattr(capi_oauth.settings, "capi_meta_redirect_uri", "https://crm.test" + capi_oauth.CALLBACK_PATH)
    monkeypatch.setattr(capi_oauth, "discover", AsyncMock(return_value=(
        TOKEN, "123", [{"id": DATASET, "name": "Studio Ads"}],
    )))

    response = await api.post(CAPI + "/meta/start")
    assert response.status_code == 200
    url = response.json()["data"]["authorizeUrl"]
    state = parse_qs(urlsplit(url).query)["state"][0]
    callback = await api.get(CAPI + "/meta/callback", params={"state": state, "code": "fixture"})
    assert callback.status_code == 303
    attempt_id = parse_qs(urlsplit(callback.headers["location"]).query)["capiConnect"][0]
    attempt = CAPI + "/meta/" + attempt_id
    assert (await api.get(attempt)).json()["data"]["datasets"] == [{"id": DATASET, "name": "Studio Ads"}]
    saved = await api.post(attempt + "/dataset", json={"datasetId": DATASET})
    assert saved.status_code == 200
    assert not saved.json()["data"]["enabled"]
    assert saved.json()["data"]["credentialSource"] == "meta"
