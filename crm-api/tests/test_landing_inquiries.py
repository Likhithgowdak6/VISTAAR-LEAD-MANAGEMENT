"""
The public website: its enquiry endpoint, the plans it shows, and what an operator sees.

The promises under test:
  - success is reported only after the enquiry is stored, and a stored enquiry is never lost
    because filing it as a lead went wrong
  - a retry is the same enquiry, and never a second lead
  - contact details are not kept in the clear; a bot gets nothing
  - a lead is only ever filed in the one configured workspace - a wrong slug, an inactive
    workspace, a locked feature, a switched-off form or a removed account file it nowhere
  - every outcome is visible to a platform operator, who can file it again once fixed
  - the public plans are the admin's plans, with public fields only
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import db
from app.config import settings
from app.encryption import LEAD_SUBMISSION_PAYLOAD, decrypt_json
from app.errors import install_error_handlers
from app.platform_admin import CATALOG_PRICE_UPDATES, PLAN_PRICE_UPDATES, PLATFORM_AUDIT, seed_plans
from app.request_context import RequestContextMiddleware
from app.routers import landing_inquiries, platform_operations, public_plans, saas, website_enquiries
from tests.test_platform_admin import register

URL = "/api/v1/public/vistaar-inquiries"
SLUG = "vistaar-verse"


def run(coroutine):
    return asyncio.run(coroutine)


@pytest.fixture
def database(monkeypatch):
    database = AsyncMongoMockClient().landing_test
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(settings, "landing_inquiry_workspace_slug", "")
    monkeypatch.setattr(settings, "bcrypt_rounds", 4)
    monkeypatch.setattr(settings, "saas_signup_enabled", True)
    monkeypatch.setattr(settings, "saas_signup_invite_code", "")
    monkeypatch.setattr(saas.cache, "get_client", lambda: SimpleNamespace(eval=AsyncMock(return_value=1)))
    monkeypatch.setattr(landing_inquiries, "enqueue_conversation_changed", AsyncMock())
    return database


@pytest.fixture
def hits(monkeypatch):
    counter = {"n": 0}

    async def eval_(*_args):
        counter["n"] += 1
        return counter["n"]

    monkeypatch.setattr(website_enquiries.cache, "get_client", lambda: SimpleNamespace(eval=eval_))
    return counter


@pytest.fixture
def client(database, hits):
    app = FastAPI()
    app.add_middleware(RequestContextMiddleware)
    install_error_handlers(app)
    app.include_router(landing_inquiries.router, prefix="/api/v1/public/vistaar-inquiries")
    app.include_router(public_plans.router, prefix="/api/v1/public/plans")
    app.include_router(saas.public_router, prefix="/api/v1/auth")
    app.include_router(platform_operations.router, prefix="/api/v1/platform")
    return TestClient(app)


def body(**over):
    return {
        "requestId": str(uuid4()), "kind": "demo", "name": "Asha Rao", "businessName": "Rao Events",
        "email": "asha@raoevents.test", "phone": "+91 98123 45678", "teamSize": "6-15",
        "industry": "Event management", "interestedPlan": "mid", "message": "Please call after 4 PM.",
        "page": "/#contact", "website": "", "consent": True, **over,
    }


def plan_snapshot(**over):
    return {
        "billing": "yearly", "requirements": {"users": 8, "whatsappAccounts": 2, "aiRequests": 5000},
        "features": ["whatsapp", "instagram", "website_enquiries"], "recommendedPlan": "mid",
        "recommendation": "Mid includes everything you picked.", **over,
    }


def stored():
    return run(db.get_database()[landing_inquiries.INQUIRIES].find_one({}))


def vistaar_workspace(database, *, status="active", form=True, plan="internal", account_status="active"):
    """Vistaar's own workspace, with a website form pointing at one WhatsApp account."""
    org_id, account = ObjectId(), ObjectId()
    run(database.organizations.insert_one({
        "_id": org_id, "name": "Vistaar Verse", "slug": SLUG, "status": status, "saasPlan": plan,
        "websiteForm": {"enabled": form, "accountId": account, "publicId": "B" * 32}}))
    run(database.whatsappaccounts.insert_one({"_id": account, "organizationId": org_id, "status": account_status}))
    return org_id


# ----------------------------------------------------------------------------------------------
# Storing an enquiry
# ----------------------------------------------------------------------------------------------

def test_stores_an_enquiry_with_contact_details_encrypted(client):
    response = client.post(URL, json=body(kind="custom_plan", interestedPlan="custom", plan=plan_snapshot()))
    assert response.status_code == 200, response.text
    assert response.json()["data"]["received"] is True
    assert response.json()["data"]["reference"].startswith("VW-")
    doc = stored()
    assert doc["sourceLabel"] == "Website — Custom Plan"
    assert doc["planSnapshot"]["requirements"] == {"users": 8, "whatsappAccounts": 2, "aiRequests": 5000}
    assert doc["planSnapshot"]["recommendedPlan"] == "mid"
    text = repr(doc)
    for secret in ("Asha Rao", "asha@raoevents.test", "98123", "after 4 PM"):
        assert secret not in text
    assert response.headers["cache-control"] == "no-store"


def test_without_a_configured_workspace_it_is_stored_and_says_so(client):
    assert client.post(URL, json=body()).status_code == 200
    assert stored()["lead"]["status"] == "not_configured"


def test_a_retry_is_the_same_enquiry(client, database):
    payload = body()
    first = client.post(URL, json=payload)
    second = client.post(URL, json=payload)
    assert first.json() == second.json()
    assert run(database[landing_inquiries.INQUIRIES].count_documents({})) == 1


def test_a_bot_filling_the_honeypot_is_answered_but_nothing_is_kept(client, database):
    response = client.post(URL, json=body(website="https://spam.example"))
    assert response.status_code == 200 and response.json()["data"]["received"] is True
    assert run(database[landing_inquiries.INQUIRIES].count_documents({})) == 0


@pytest.mark.parametrize("change", [
    {"email": "not-an-email"},
    {"phone": "12"},
    {"consent": False},
    {"kind": "sales"},
    {"teamSize": "1000"},
    {"unexpected": "field"},
    {"name": "x" * 500},
    {"interestedPlan": "growth"},  # the old public tier names are gone
    {"plan": plan_snapshot(features=["teleportation"])},
    {"plan": plan_snapshot(monthlyPaise=99900)},  # a browser never sends a price
    {"plan": plan_snapshot(recommendedPlan="enterprise")},
])
def test_refuses_malformed_input(client, change):
    assert client.post(URL, json=body(**change)).status_code == 400


def test_rejects_an_unusable_phone_number(client):
    response = client.post(URL, json=body(phone="+0 000 000"))
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_PHONE"


def test_rate_limited_per_address(client, hits):
    hits["n"] = 8
    assert client.post(URL, json=body()).status_code == 429


def test_fails_closed_when_the_rate_limiter_is_down(client, monkeypatch):
    def broken():
        raise RuntimeError("redis down")
    monkeypatch.setattr(website_enquiries.cache, "get_client", broken)
    assert client.post(URL, json=body()).status_code == 503


# ----------------------------------------------------------------------------------------------
# Filing it as a lead - only ever in the configured workspace
# ----------------------------------------------------------------------------------------------

def test_files_a_lead_only_in_the_configured_workspace(client, database, monkeypatch):
    vistaar = vistaar_workspace(database)
    other = ObjectId()
    run(database.organizations.insert_one({"_id": other, "slug": "someone-else", "status": "active", "saasPlan": "internal",
                                           "websiteForm": {"enabled": True, "accountId": ObjectId(), "publicId": "C" * 32}}))
    monkeypatch.setattr(settings, "landing_inquiry_workspace_slug", SLUG)

    response = client.post(URL, json=body(kind="pricing", plan=plan_snapshot()))

    assert response.status_code == 200, response.text
    submission = run(database.leadsubmissions.find_one({}))
    assert submission["organizationId"] == vistaar
    assert submission["formName"] == "Website — Pricing Inquiry"
    fields = {f["key"]: f["value"] for f in decrypt_json(submission["encryptedPayload"], LEAD_SUBMISSION_PAYLOAD)["customFields"]}
    assert fields["email"] == "asha@raoevents.test" and fields["interested_plan"] == "Mid"
    assert "8 seats" in fields["plan_builder"] and "Instagram" in fields["plan_builder"]
    assert run(database.conversations.count_documents({"organizationId": other})) == 0
    lead = stored()["lead"]
    assert lead["status"] == "filed" and lead["organizationId"] == vistaar and lead["workspaceName"] == "Vistaar Verse"


@pytest.mark.parametrize("setup, reason", [
    ({"status": "suspended"}, "workspace_inactive"),
    ({"form": False}, "form_disabled"),
    ({"account_status": "removed"}, "account_unavailable"),
    ({"plan": "basic"}, "feature_locked"),  # Basic does not include Website enquiries
])
def test_a_workspace_that_cannot_take_leads_gets_none(client, database, monkeypatch, setup, reason):
    vistaar_workspace(database, **setup)
    monkeypatch.setattr(settings, "landing_inquiry_workspace_slug", SLUG)
    assert client.post(URL, json=body()).status_code == 200
    assert run(database.leadsubmissions.count_documents({})) == 0
    assert run(database.conversations.count_documents({})) == 0
    lead = stored()["lead"]
    assert (lead["status"], lead["reason"]) == ("skipped", reason)


def test_a_wrong_slug_never_falls_back_to_another_workspace(client, database, monkeypatch):
    vistaar_workspace(database)
    monkeypatch.setattr(settings, "landing_inquiry_workspace_slug", "vistaar-typo")
    assert client.post(URL, json=body()).status_code == 200
    assert run(database.leadsubmissions.count_documents({})) == 0
    assert (stored()["lead"]["status"], stored()["lead"]["reason"]) == ("skipped", "workspace_not_found")


def test_a_failure_while_filing_keeps_the_enquiry_and_a_retry_files_it_once(client, database, monkeypatch):
    vistaar_workspace(database)
    monkeypatch.setattr(settings, "landing_inquiry_workspace_slug", SLUG)
    original = landing_inquiries.file_as_lead

    async def broken(*_args, **_kwargs):
        raise RuntimeError("contacts collection unavailable")

    monkeypatch.setattr(landing_inquiries, "file_as_lead", broken)
    payload = body()
    first = client.post(URL, json=payload)
    assert first.status_code == 200  # stored: the visitor is told so
    assert (stored()["lead"]["status"], stored()["lead"]["reason"]) == ("failed", "RuntimeError")
    assert run(database.leadsubmissions.count_documents({})) == 0

    monkeypatch.setattr(landing_inquiries, "file_as_lead", original)
    second = client.post(URL, json=payload)  # the same request again
    assert second.json() == first.json()
    assert stored()["lead"]["status"] == "filed" and stored()["lead"]["attempts"] == 2
    run(landing_inquiries.route_to_crm(database, stored()))  # and once more: still one lead
    assert run(database.leadsubmissions.count_documents({})) == 1
    assert run(database[landing_inquiries.INQUIRIES].count_documents({})) == 1


# ----------------------------------------------------------------------------------------------
# What an operator sees
# ----------------------------------------------------------------------------------------------

@pytest.fixture
def operator(client, monkeypatch):
    ops = register(client, "vistaar-ops", "ops@vistaar.example")
    monkeypatch.setattr(settings, "saas_operator_user_ids", str(ops.user_id))
    return ops


def test_an_operator_sees_stored_enquiries_and_files_them_once_routing_is_fixed(client, database, operator, monkeypatch):
    monkeypatch.setattr(settings, "landing_inquiry_workspace_slug", SLUG)
    client.post(URL, json=body(plan=plan_snapshot()))  # no such workspace yet

    listing = client.get("/api/v1/platform/enquiries?view=attention", headers=operator.headers)
    assert listing.status_code == 200, listing.text
    data = listing.json()["data"]
    assert data["needsAttention"] == 1 and data["routing"]["workspaceSlug"] == SLUG
    row = data["enquiries"][0]
    assert (row["name"], row["email"], row["phone"]) == ("Asha Rao", "asha@raoevents.test", "919812345678")
    assert row["lead"]["status"] == "skipped" and row["lead"]["canRetry"] is True
    assert "No workspace has the configured slug" in row["lead"]["explanation"]
    assert row["planSummary"].startswith("Suggested: Mid")

    vistaar = vistaar_workspace(database)  # the operator fixes the workspace
    filed = client.post(f"/api/v1/platform/enquiries/{row['id']}/file", headers=operator.headers)
    assert filed.status_code == 200, filed.text
    assert filed.json()["data"]["enquiry"]["lead"]["status"] == "filed"
    assert run(database.leadsubmissions.count_documents({"organizationId": vistaar})) == 1
    entry = run(database.platform_audit.find_one({"action": "enquiry.file"}))
    assert entry["after"]["status"] == "filed"

    again = client.post(f"/api/v1/platform/enquiries/{row['id']}/file", headers=operator.headers)
    assert again.status_code == 200
    assert run(database.leadsubmissions.count_documents({})) == 1


def test_a_workspace_owner_cannot_read_website_enquiries(client, operator):
    owner = register(client, "studio-one")
    client.post(URL, json=body())
    assert client.get("/api/v1/platform/enquiries", headers=owner.headers).status_code == 403


# ----------------------------------------------------------------------------------------------
# The public plans
# ----------------------------------------------------------------------------------------------

def test_public_plans_default_to_the_subscription_prices(client):
    response = client.get("/api/v1/public/plans")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "public, max-age=300"
    data = response.json()["data"]
    assert [p["name"] for p in data["plans"]] == ["Basic", "Mid", "Max"]
    assert [p["prices"] for p in data["plans"]] == [
        {"monthlyPaise": 80000, "yearlyPaise": 912000},
        {"monthlyPaise": 160000, "yearlyPaise": 1728000},
        {"monthlyPaise": 320000, "yearlyPaise": 3456000},
    ]
    assert [p["implementationPaise"] for p in data["plans"]] == [160000, 320000, 640000]
    basic = data["plans"][0]
    assert basic["limits"] == {"users": 5, "whatsappAccounts": 1, "aiRequests": 1000}
    assert "website_enquiries" not in basic["features"] and "leads" in basic["features"]
    assert {f["key"] for f in data["features"]} >= {"leads", "instagram", "quotes"}


def test_public_plans_show_the_admins_edits_and_nothing_internal(client, database):
    run(database.saas_plans.insert_one({
        "key": "mid", "name": "Mid", "tagline": "Edited", "order": 2, "features": ["leads", "whatsapp", "instagram"],
        "limits": {"users": 12, "whatsappAccounts": 3, "aiRequests": 6000},
        "prices": {"monthlyPaise": 809900, "yearlyPaise": 0}, "revision": 7, "updatedBy": "ops",
        "workspaces": 41, "overrides": {"x": 1}}))
    mid = client.get("/api/v1/public/plans").json()["data"]["plans"][1]
    assert mid == {"key": "mid", "name": "Mid", "tagline": "Edited", "order": 2,
                   "features": ["leads", "whatsapp", "instagram"],
                   "limits": {"users": 12, "whatsappAccounts": 3, "aiRequests": 6000},
                   "prices": {"monthlyPaise": 809900, "yearlyPaise": None}, "implementationPaise": 320000}


def test_seed_prices_backfill_only_untouched_unpriced_plans(client, database):
    # A database where the ₹800 price list has already run, so only the backfill is exercised.
    run(database[PLAN_PRICE_UPDATES].insert_many([{"_id": marker} for marker, _key, _prices in CATALOG_PRICE_UPDATES]))
    run(database.saas_plans.insert_many([
        {"key": "basic", "name": "Basic", "revision": 0,
         "prices": {"monthlyPaise": None, "yearlyPaise": None}},
        {"key": "mid", "name": "Custom", "revision": 2,
         "prices": {"monthlyPaise": 150000, "yearlyPaise": None}},
    ]))
    run(seed_plans(database))
    run(seed_plans(database))
    basic = run(database.saas_plans.find_one({"key": "basic"}))
    assert basic["prices"]["monthlyPaise"] == 80000 and basic["revision"] == 1
    mid = run(database.saas_plans.find_one({"key": "mid"}))
    assert mid["prices"]["monthlyPaise"] == 150000 and mid["revision"] == 2
    public = client.get("/api/v1/public/plans").json()["data"]["plans"]
    assert next(plan for plan in public if plan["key"] == "mid")["prices"]["monthlyPaise"] is None


# ----------------------------------------------------------------------------------------------
# The ₹800 price list reaching an existing catalog
# ----------------------------------------------------------------------------------------------

def _existing_catalog(database, **basic):
    run(database.saas_plans.insert_many([
        {"key": "basic", "name": "Basic", "tagline": "Start here", "order": 1, "features": ["leads", "whatsapp"],
         "limits": {"users": 5, "whatsappAccounts": 1, "aiRequests": 1000},
         "prices": {"monthlyPaise": 499900, "yearlyPaise": 5699900}, "revision": 3, **basic},
        {"key": "mid", "name": "Mid", "order": 2, "features": ["leads"], "limits": {"users": 10},
         "prices": {"monthlyPaise": 999900, "yearlyPaise": 10799900}, "revision": 2},
        {"key": "max", "name": "Max", "order": 3, "features": ["leads"], "limits": {"users": 25},
         "prices": {"monthlyPaise": 320000, "yearlyPaise": 3456000}, "revision": 5},
    ]))


def test_a_populated_catalog_moves_every_plan_to_the_800_price_list_once(client, database):
    _existing_catalog(database)
    run(seed_plans(database))
    basic = run(database.saas_plans.find_one({"key": "basic"}))
    assert basic["prices"] == {"monthlyPaise": 80000, "yearlyPaise": 912000}
    assert basic["revision"] == 4
    assert basic["features"] == ["leads", "whatsapp"] and basic["limits"]["users"] == 5
    mid = run(database.saas_plans.find_one({"key": "mid"}))
    assert mid["prices"] == {"monthlyPaise": 160000, "yearlyPaise": 1728000} and mid["revision"] == 3
    assert mid["limits"] == {"users": 10}
    # Already on the new list: no extra revision and no audit row.
    max_plan = run(database.saas_plans.find_one({"key": "max"}))
    assert max_plan["revision"] == 5
    audit = run(database[PLATFORM_AUDIT].find_one({"targetId": "basic"}))
    assert audit["action"] == "plan.updated" and audit["before"]["prices"]["monthlyPaise"] == 499900
    assert audit["after"]["prices"] == {"monthlyPaise": 80000, "yearlyPaise": 912000}
    assert sorted(row["targetId"] for row in run(database[PLATFORM_AUDIT].find({}).to_list(None))) == ["basic", "mid"]

    public = client.get("/api/v1/public/plans").json()["data"]["plans"]
    assert [p["prices"] for p in public] == [
        {"monthlyPaise": 80000, "yearlyPaise": 912000},
        {"monthlyPaise": 160000, "yearlyPaise": 1728000},
        {"monthlyPaise": 320000, "yearlyPaise": 3456000},
    ]

    # Applied once: a later operator edit stands, and restarts do not touch it again.
    run(database.saas_plans.update_one({"key": "basic"}, {"$set": {"prices.monthlyPaise": 90000}}))
    run(seed_plans(database))
    run(seed_plans(database))
    assert run(database.saas_plans.find_one({"key": "basic"}))["prices"]["monthlyPaise"] == 90000
    assert run(database[PLATFORM_AUDIT].count_documents({})) == 2
    assert run(database[PLAN_PRICE_UPDATES].count_documents({})) == 3


def test_the_basic_offer_leaves_workspace_subscriptions_alone(client, database):
    _existing_catalog(database)
    org_id = ObjectId()
    run(database.organizations.insert_one({"_id": org_id, "name": "Paid", "saasPlan": "basic", "saasManaged": True,
                                           "saasSubscription": {"interval": "monthly", "amountPaise": 499900}}))
    run(seed_plans(database))
    org = run(database.organizations.find_one({"_id": org_id}))
    assert org["saasSubscription"] == {"interval": "monthly", "amountPaise": 499900}


def test_a_fresh_catalog_starts_at_800_without_an_extra_revision(client, database):
    run(seed_plans(database))
    basic = run(database.saas_plans.find_one({"key": "basic"}))
    assert basic["prices"]["monthlyPaise"] == 80000 and basic["revision"] == 0
    markers = run(database[PLAN_PRICE_UPDATES].find({}).to_list(None))
    assert len(markers) == 3 and not any(marker["changed"] for marker in markers)
    assert run(database[PLATFORM_AUDIT].count_documents({})) == 0
