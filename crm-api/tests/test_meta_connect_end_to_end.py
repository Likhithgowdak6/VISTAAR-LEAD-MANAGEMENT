"""
Connecting Facebook lead forms, screen by screen, with only Facebook itself faked.

The route tests used to hand each route a stand-in shaped the way the route expected. The real
functions answered differently, so every test passed while no owner could get past "Form" ("Internal
server error."). Nothing between the HTTP request and Meta's own JSON is replaced here.
"""

import logging
from datetime import datetime, timezone
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import db, meta_graph_client
from app.config import settings
from app.lead_pipeline import create_lead_pipeline
from app.lead_sources_common import MetaGraphError
from app.lead_sources_repository import save_meta_connection
from app.main import app
from app.meta_lead_import_service import create_meta_lead_import_service
from app.routers import lead_sources as lead_sources_router
from tests.test_lead_sources_routes import ORG_ID, WA_ACCOUNT_ID, _auth

BASE = "/api/v1/lead-sources"
USER_TOKEN = "EAAuser" + "u" * 30
PAGES = {"777": ("Wedding Genie", "EAApage" + "a" * 30), "888": ("Trikal Cafe", "EAApage" + "b" * 30)}
FORMS = {"777": ["4001"], "888": ["5001"]}


class FakeFacebook:
    """Answers in Meta's own JSON, and refuses a call made with the wrong token, as Meta does."""

    def __init__(self):
        self.subscribed = {}
        self.refuse_subscription = False
        self.calls = []

    async def request(self, url, method="GET", client=None, timeout_ms=0):
        parts = urlsplit(url)
        path = parts.path.split("/", 2)[2]
        token = parse_qs(parts.query)["access_token"][0]
        self.calls.append((method, path))

        if path == "me/accounts":
            assert token == USER_TOKEN
            return {"data": [
                {"id": page_id, "name": name, "access_token": page_token,
                 "picture": {"data": {"url": f"https://cdn.example.com/{page_id}.jpg"}}}
                for page_id, (name, page_token) in PAGES.items()
            ]}

        owner = next(p for p in PAGES if path.startswith(p) or path.split("/")[0] in FORMS[p])
        assert token == PAGES[owner][1], "the Page's own token is needed here"

        if path.endswith("/leadgen_forms"):
            return {"data": [{"id": f, "name": f"Enquiry {f}", "status": "ACTIVE"} for f in FORMS[owner]]}
        if path.endswith("/subscribed_apps"):
            if method == "GET":
                return {"data": [{"id": "1", "subscribed_fields": self.subscribed.get(owner, [])}]}
            if self.refuse_subscription:
                raise MetaGraphError("Facebook refused.", code="META_PERMISSION_DENIED")
            self.subscribed[owner] = ["leadgen"]
            return {"success": True}
        if path.endswith("/leads"):
            return {"data": [{
                "id": "lead-1",
                "created_time": "2027-01-02T06:00:00+0000",
                "form_id": path.split("/")[0],
                "field_data": [
                    {"name": "full_name", "values": ["Test Person"]},
                    {"name": "phone_number", "values": ["+91 98765 43210"]},
                    {"name": "how_many", "values": ["250"]},
                ],
            }]}
        if path in FORMS[owner]:
            return {"id": path, "questions": [
                {"key": "full_name", "label": "Full name", "type": "FULL_NAME", "id": "1"},
                {"key": "how_many", "label": "How many?", "type": "CUSTOM", "id": "2",
                 "options": [{"key": "a", "value": "A"}]},
            ]}
        raise AssertionError(f"unexpected call {method} {path}")


@pytest_asyncio.fixture(autouse=True)
async def database(monkeypatch):
    mock = AsyncMongoMockClient()["vistaar_test"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    # The index production has: one source per page and form.
    await mock["leadsources"].create_index(
        [("organizationId", 1), ("meta.pageId", 1), ("meta.formId", 1)], unique=True
    )
    await save_meta_connection(
        organization_id=ORG_ID, meta_user_id="900", meta_user_name="Asha", access_token=USER_TOKEN
    )
    return mock


@pytest.fixture
def facebook(monkeypatch):
    fake = FakeFacebook()
    monkeypatch.setattr(meta_graph_client, "request_graph", fake.request)
    return fake


@pytest_asyncio.fixture
async def api():
    app.dependency_overrides[lead_sources_router._require_manage] = lambda: _auth()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    app.dependency_overrides.clear()


def _activate(page_id, form_id, **extra):
    return {"name": f"Source {form_id}", "pageId": page_id, "formId": form_id,
            "whatsappAccountId": WA_ACCOUNT_ID, "defaultCountryCode": "91", **extra}


@pytest.mark.asyncio
async def test_every_screen_answers_and_two_pages_can_be_connected(api, facebook, database):
    pages = await api.get(f"{BASE}/meta/pages")
    assert [p["id"] for p in pages.json()["data"]] == ["777", "888"]

    forms = await api.get(f"{BASE}/meta/pages/777/forms")
    assert forms.status_code == 200
    assert forms.json()["data"] == [{"id": "4001", "name": "Enquiry 4001", "status": "ACTIVE"}]

    fields = await api.get(f"{BASE}/meta/pages/777/forms/4001/fields")
    assert fields.status_code == 200
    assert [(f["key"], f["label"], f["suggestedFactKey"]) for f in fields.json()["data"]] == [
        ("full_name", "Full name", "name"),
        ("how_many", "How many?", None),
    ]

    bodies = [pages.text, forms.text, fields.text]
    for page_id, form_id in (("777", "4001"), ("888", "5001")):
        created = await api.post(f"{BASE}/meta/sources", json=_activate(page_id, form_id))
        assert created.status_code == 201, created.text
        data = created.json()["data"]
        assert data["webhookSubscribed"] is True and data["webhookError"] is None
        assert data["leadSource"]["status"] == "active"
        assert data["leadSource"]["meta"]["pageId"] == page_id
        bodies.append(created.text)

    assert await database["leadsources"].count_documents({"status": "active"}) == 2
    assert facebook.subscribed == {"777": ["leadgen"], "888": ["leadgen"]}
    # No Facebook credential ever reaches the browser.
    assert not any("EAA" in body for body in bodies)


@pytest.mark.asyncio
async def test_the_same_form_twice_is_explained_in_words(api, facebook):
    assert (await api.post(f"{BASE}/meta/sources", json=_activate("777", "4001"))).status_code == 201

    again = await api.post(f"{BASE}/meta/sources", json=_activate("777", "4001"))
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "META_FORM_ALREADY_CONNECTED"
    assert again.json()["error"]["message"].startswith('"Enquiry 4001" is already connected')


@pytest.mark.asyncio
async def test_a_refused_subscription_can_be_retried_and_checked(api, facebook):
    facebook.refuse_subscription = True
    created = (await api.post(f"{BASE}/meta/sources", json=_activate("777", "4001"))).json()["data"]
    assert created["webhookSubscribed"] is False
    assert created["webhookError"] == "Facebook refused."
    assert created["leadSource"]["status"] == "paused"

    where = f"{BASE}/meta/diagnostics?pageId=777&formId=4001"
    checks = {c["key"]: c["ok"] for c in (await api.get(where)).json()["data"]["checks"]}
    assert checks == {"connection": True, "page_access": True, "form_access": True, "webhook": False}

    facebook.refuse_subscription = False
    retried = await api.post(f"{BASE}/meta/sources/{created['leadSource']['id']}/subscribe")
    assert retried.status_code == 200
    assert retried.json()["data"]["webhookSubscribed"] is True
    assert retried.json()["data"]["leadSource"]["status"] == "active"
    assert (await api.get(where)).json()["data"]["ok"] is True


@pytest.mark.asyncio
async def test_a_failed_check_reads_as_a_sentence(api, facebook):
    result = (await api.get(f"{BASE}/meta/diagnostics?pageId=999")).json()["data"]
    assert result["ok"] is False
    assert result["checks"][0]["detail"] == "That page is not one this Facebook account manages."


@pytest.mark.asyncio
async def test_the_regular_check_reads_leads_with_the_owners_mapping(api, facebook, database):
    """Reaches Facebook with the Page token and the form id the right way round."""
    created = await api.post(f"{BASE}/meta/sources", json=_activate(
        "777", "4001",
        fieldMappings=[{"metaKey": "how_many", "metaLabel": "How many?", "factKey": "guest_count"}],
    ))
    assert created.status_code == 201
    source = await database["leadsources"].find_one({})
    source["importFromTime"] = datetime(2027, 1, 1, tzinfo=timezone.utc)

    seen = []
    pipeline = create_lead_pipeline()

    async def record(lead_source, leads):
        seen.extend(leads)
        return await create_lead_pipeline().import_leads(lead_source=lead_source, leads=[])

    with patch.object(pipeline, "import_leads", record), patch.object(settings, "meta_lead_ads_enabled", True):
        await create_meta_lead_import_service(pipeline=pipeline).import_from_source(source)

    assert ("GET", "4001/leads") in facebook.calls
    assert len(seen) == 1
    assert "guest_count" in str(seen[0])


@pytest.mark.asyncio
async def test_an_unexpected_crash_is_logged_without_credentials(api, facebook, monkeypatch, caplog):
    async def broken(*args, **kwargs):
        raise AttributeError(f"bad access_token={USER_TOKEN}")

    monkeypatch.setattr(lead_sources_router, "list_meta_lead_forms", broken)
    with caplog.at_level(logging.ERROR, logger="crm-api.lead-sources"):
        answer = await api.get(f"{BASE}/meta/pages/777/forms")

    assert answer.status_code == 500
    assert "AttributeError" in caplog.text and "list_connected_meta_forms_route" in caplog.text
    assert USER_TOKEN not in caplog.text


@pytest.mark.parametrize("name,line", [
    ("httpx", "HTTP Request: GET https://graph.facebook.com/v1/4001/leads?access_token=x"),
    ("uvicorn.access", "GET /api/v1/meta/oauth/callback?code=x&state=y HTTP/1.1"),
])
def test_credentials_in_a_url_are_kept_out_of_the_logs(name, line):
    record = logging.LogRecord(name, logging.INFO, "", 0, line, None, None)
    assert not logging.getLogger(name).filter(record)
    harmless = logging.LogRecord(name, logging.INFO, "", 0, "GET /api/v1/health", None, None)
    assert logging.getLogger(name).filter(harmless)
