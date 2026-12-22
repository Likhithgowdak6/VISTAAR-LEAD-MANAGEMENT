"""
The platform admin API and feature enforcement, exercised through real routes on mongomock.

Each test states a promise from the brief:
  - an operator is someone on the deployment allowlist; a workspace super_admin is not
  - a workspace lock reaches the API on the very next request, and no user override bypasses it
  - recording the same renewal twice yields one receipt and one payment row
  - the plan editor's impact preview is exactly what saving does, including override exceptions
  - a downgrade blocks new use without deleting a single record
  - nothing credential-shaped is ever in an admin response
"""

import asyncio
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import db
from app.config import settings
from app.errors import install_error_handlers
from app.passwords import hash_password
from app.request_context import RequestContextMiddleware
from app.routers import ai_knowledge, auth, platform_operations, recurring_invoices, saas, users
from app.routers import invoices as invoice_routes
from app.routers import razorpay as razorpay_routes

PASSWORD = "correct-horse-battery"


def body(slug, email):
    return {"organizationSlug": slug, "organizationName": slug.replace("-", " ").title(), "name": email.split("@")[0].title(),
            "email": email, "password": PASSWORD}


@pytest.fixture
def database(monkeypatch):
    database = AsyncMongoMockClient().platform_test
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(settings, "bcrypt_rounds", 4)
    monkeypatch.setattr(settings, "saas_signup_enabled", True)
    monkeypatch.setattr(settings, "saas_signup_invite_code", "")
    monkeypatch.setattr(saas.cache, "get_client", lambda: SimpleNamespace(eval=AsyncMock(return_value=1)))
    return database


@pytest.fixture
def client(database):
    app = FastAPI()
    app.add_middleware(RequestContextMiddleware)
    install_error_handlers(app)
    app.include_router(saas.public_router, prefix="/api/v1/auth")
    app.include_router(auth.router, prefix="/api/v1/auth")
    app.include_router(users.router, prefix="/api/v1/users")
    app.include_router(saas.workspace_router, prefix="/api/v1/workspace")
    app.include_router(platform_operations.router, prefix="/api/v1/platform")
    app.include_router(recurring_invoices.router, prefix="/api/v1/recurring-invoices")
    app.include_router(ai_knowledge.router, prefix="/api/v1/ai/knowledge")
    app.include_router(invoice_routes.router, prefix="/api/v1/invoices")
    app.include_router(razorpay_routes.invoice_router, prefix="/api/v1/invoices")
    return TestClient(app)


def bearer(result):
    return {"Authorization": "Bearer " + result.json()["data"]["accessToken"]}


def register(client, slug, email="owner@example.com"):
    result = client.post("/api/v1/auth/register", json=body(slug, email))
    assert result.status_code == 201, result.text
    data = result.json()["data"]
    return SimpleNamespace(headers=bearer(result), org_id=ObjectId(data["organization"]["id"]),
                           user_id=ObjectId(data["user"]["id"]), slug=slug, data=data)


def add_member(client, database, workspace, email, role="staff"):
    user_id = ObjectId()
    now = datetime.now(timezone.utc)
    asyncio.run(database.users.insert_one({
        "_id": user_id, "organizationId": workspace.org_id, "name": email.split("@")[0].title(), "email": email,
        "passwordHash": hash_password(PASSWORD, 4), "role": role, "permissionOverrides": {"allow": [], "deny": []},
        "accountAccessMode": "all", "accountAccess": [], "status": "active", "mustChangePassword": False,
        "passwordChangedAt": now, "createdAt": now, "updatedAt": now}))
    organization = asyncio.run(database.organizations.find_one({"_id": workspace.org_id}))
    user = asyncio.run(database.users.find_one({"_id": user_id}))
    created = asyncio.run(auth._create_session(organization=organization, user=user,
                                               context={"requestId": "t", "ipAddress": None, "userAgent": "test"}))
    return SimpleNamespace(headers={"Authorization": "Bearer " + created["accessToken"]}, user_id=user_id)


@pytest.fixture
def operator(client, database, monkeypatch):
    ops = register(client, "vistaar-ops", "ops@vistaar.example")
    monkeypatch.setattr(settings, "saas_operator_user_ids", str(ops.user_id))
    return ops


def set_plan(database, workspace, plan, **extra):
    asyncio.run(database.organizations.update_one({"_id": workspace.org_id}, {"$set": {"saasPlan": plan, **extra}}))


def me(client, who):
    response = client.get("/api/v1/auth/me", headers=who.headers)
    assert response.status_code == 200, response.text
    return response.json()["data"]["features"]


# ----------------------------------------------------------------------------------------------
# Who is an operator
# ----------------------------------------------------------------------------------------------

def platform_routes():
    for route in platform_operations.router.routes:
        if isinstance(route, APIRoute) and route.path not in ("/access", "/login"):
            for method in route.methods:
                yield method, route.path


def test_every_platform_route_refuses_a_workspace_super_admin(client, operator):
    owner = register(client, "studio-one")
    assert owner.data["user"]["role"] == "super_admin"
    assert client.get("/api/v1/platform/access", headers=owner.headers).json()["data"] == {"allowed": False}
    seen = 0
    for method, path in platform_routes():
        url = "/api/v1/platform" + path.replace("{workspace_id}", str(owner.org_id)).replace(
            "{user_id}", str(owner.user_id)).replace("{key}", "basic").replace("{resource}", "leads")
        response = client.request(method, url, headers=owner.headers, json={})
        assert response.status_code == 403, (method, path, response.text)
        assert response.json()["error"]["code"] == "OPERATOR_REQUIRED"
        seen += 1
    assert seen >= 15


def test_unauthenticated_platform_requests_are_401(client):
    assert client.get("/api/v1/platform/overview").status_code == 401


def test_the_allowlisted_operator_gets_in(client, operator):
    assert client.get("/api/v1/platform/access", headers=operator.headers).json()["data"] == {"allowed": True}
    response = client.get("/api/v1/platform/overview", headers=operator.headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"


def test_admin_alias_signs_in_only_as_the_configured_operator(client, database, operator, monkeypatch):
    other = register(client, "ordinary-workspace", "ordinary@vistaar.example")
    monkeypatch.setattr(auth, "check_login_rate_limit", AsyncMock(return_value={"limited": False}))
    monkeypatch.setattr(auth, "clear_login_rate_limit", AsyncMock())
    monkeypatch.setattr(settings, "saas_admin_user_id", "")
    route = "/api/v1/platform/login"
    assert client.post(route, json={"username": "ADMIN", "password": "incorrect"}).status_code == 401
    response = client.post(route, json={"username": "ADMIN", "password": PASSWORD})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["user"]["id"] == str(operator.user_id)
    assert client.get("/api/v1/platform/overview", headers=bearer(response)).status_code == 200
    monkeypatch.setattr(settings, "saas_admin_user_id", str(other.user_id))
    assert client.post(route, json={"username": "ADMIN", "password": PASSWORD}).status_code == 503


# ----------------------------------------------------------------------------------------------
# Enforcement through the real API
# ----------------------------------------------------------------------------------------------

def test_new_workspaces_start_on_basic_and_legacy_workspaces_keep_access(client, database):
    owner = register(client, "beta-studio")
    assert {"whatsapp", "team", "ai_knowledge"} <= set(owner.data["features"])
    assert not {"instagram", "conversions_api"} & set(owner.data["features"])
    set_plan(database, owner, "beta")
    assert {"instagram", "conversions_api"} <= set(me(client, owner))


def test_locking_a_feature_reaches_the_next_request_with_the_same_token(client, database):
    owner = register(client, "max-studio")
    set_plan(database, owner, "max")
    assert client.get("/api/v1/recurring-invoices", headers=owner.headers).status_code == 200
    asyncio.run(database.organizations.update_one({"_id": owner.org_id}, {"$set": {"featureOverrides": {"recurring_invoices": "lock"}}}))
    # Same access token - a stale tab - and the server still refuses.
    response = client.get("/api/v1/recurring-invoices", headers=owner.headers)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "FEATURE_LOCKED"
    assert response.json()["error"]["details"] == {"feature": "recurring_invoices", "reason": "workspace_lock"}
    assert "recurring_invoices" not in me(client, owner)


def test_unlock_for_a_basic_workspace_and_deny_one_member(client, database):
    owner = register(client, "basic-studio")
    set_plan(database, owner, "basic")
    assert "instagram" not in me(client, owner)
    asyncio.run(database.organizations.update_one({"_id": owner.org_id}, {"$set": {"featureOverrides": {"ai_knowledge": "inherit", "conversions_api": "unlock"}}}))
    member = add_member(client, database, owner, "denied@example.com", role="admin")
    other = add_member(client, database, owner, "allowed@example.com", role="admin")
    asyncio.run(database.users.update_one({"_id": member.user_id}, {"$set": {"featureOverrides": {"ai_knowledge": "deny"}}}))
    assert "ai_knowledge" not in me(client, member)
    denied = client.get("/api/v1/ai/knowledge", headers=member.headers)
    assert denied.status_code == 403 and denied.json()["error"]["details"]["reason"] == "user_deny"
    assert client.get("/api/v1/ai/knowledge", headers=other.headers).status_code == 200
    assert "conversions_api" in me(client, other)


def test_a_user_permit_does_not_survive_a_workspace_lock(client, database):
    owner = register(client, "lock-wins")
    set_plan(database, owner, "max", featureOverrides={"ai_knowledge": "lock"})
    asyncio.run(database.users.update_one({"_id": owner.user_id}, {"$set": {"featureOverrides": {"ai_knowledge": "permit"}}}))
    response = client.get("/api/v1/ai/knowledge", headers=owner.headers)
    assert response.status_code == 403 and response.json()["error"]["details"]["reason"] == "workspace_lock"


def test_entitlement_does_not_grant_permission(client, database):
    owner = register(client, "roles-hold")
    set_plan(database, owner, "max")
    staff = add_member(client, database, owner, "staff@example.com", role="staff")
    response = client.get("/api/v1/ai/knowledge", headers=staff.headers)
    # Entitled to the feature, but the staff role cannot manage knowledge: still refused, and
    # refused as a PERMISSION, not as a lock.
    assert response.status_code == 403
    assert response.json()["error"]["code"] != "FEATURE_LOCKED"


def test_individual_billing_lock_blocks_dependent_features(client, database):
    owner = register(client, "dependent-features")
    set_plan(database, owner, "max")
    assert client.get("/api/v1/recurring-invoices", headers=owner.headers).status_code == 200
    asyncio.run(database.users.update_one(
        {"_id": owner.user_id}, {"$set": {"featureOverrides": {"billing": "deny", "quotes": "permit"}}}))
    assert not {"billing", "quotes", "recurring_invoices"} & set(me(client, owner))
    denied = client.get("/api/v1/recurring-invoices", headers=owner.headers)
    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["reason"] == "dependency"


def test_billing_reconciliation_routes_stay_open_when_billing_is_locked():
    """Money already in flight must still be recordable after a downgrade."""
    def gated(router, method, path):
        for route in router.routes:
            if isinstance(route, APIRoute) and route.path == path and method in route.methods:
                return any("require_feature" in getattr(d.call, "__qualname__", "")
                           for d in route.dependant.dependencies)
        raise AssertionError(path)

    assert gated(invoice_routes.router, "POST", "") is True
    assert gated(invoice_routes.router, "GET", "/{invoiceId}/reconcile") is False
    assert gated(razorpay_routes.invoice_router, "POST", "/{invoiceId}/payment-links/{linkId}/reconcile") is False
    assert gated(razorpay_routes.invoice_router, "POST", "/{invoiceId}/payment-links") is True
    assert gated(razorpay_routes.public_router, "POST", "/webhook/{token}") is False


# ----------------------------------------------------------------------------------------------
# Renewals
# ----------------------------------------------------------------------------------------------

def payment(**over):
    return {"idempotencyKey": "attempt-000000000001", "plan": "mid", "interval": "yearly",
            "paidThrough": (date.today() + timedelta(days=365)).isoformat(), "amount": "24999",
            "mode": "bank_transfer", "reference": "UTR123", **over}


def test_recording_the_same_renewal_twice_gives_one_receipt(client, database, operator):
    owner = register(client, "renewing")
    url = f"/api/v1/platform/workspaces/{owner.org_id}/payments"
    first = client.post(url, headers=operator.headers, json=payment())
    assert first.status_code == 201, first.text
    again = client.post(url, headers=operator.headers, json=payment())
    assert again.status_code == 200 and again.json()["data"]["replayed"] is True
    # A fresh form - a new key - for the same money is still the same payment.
    fresh = client.post(url, headers=operator.headers, json=payment(idempotencyKey="attempt-000000000002"))
    assert fresh.json()["data"]["replayed"] is True
    receipt = first.json()["data"]["payment"]["receiptNumber"]
    assert again.json()["data"]["payment"]["receiptNumber"] == receipt == fresh.json()["data"]["payment"]["receiptNumber"]
    assert asyncio.run(database.saas_subscription_payments.count_documents({})) == 1
    org = asyncio.run(database.organizations.find_one({"_id": owner.org_id}))
    assert org["saasPlan"] == "mid" and org["saasManaged"] is True
    assert org["saasLimits"] == {"users": 10, "whatsappAccounts": 2, "aiRequests": 5000}
    assert asyncio.run(database.platform_audit.count_documents({"action": "subscription.payment_recorded"})) == 1


def test_a_renewal_cannot_shorten_a_paid_term(client, operator):
    owner = register(client, "no-shorten")
    url = f"/api/v1/platform/workspaces/{owner.org_id}/payments"
    assert client.post(url, headers=operator.headers, json=payment()).status_code == 201
    shorter = payment(idempotencyKey="attempt-000000000009", amount="100",
                      paidThrough=(date.today() + timedelta(days=30)).isoformat())
    response = client.post(url, headers=operator.headers, json=shorter)
    assert response.status_code == 400 and response.json()["error"]["code"] == "WOULD_SHORTEN_TERM"


def test_downgrade_keeps_records_and_blocks_new_use(client, database, operator):
    owner = register(client, "downgrading")
    set_plan(database, owner, "max")
    template_id = ObjectId()
    asyncio.run(database.recurringinvoicetemplates.insert_one({"_id": template_id, "organizationId": owner.org_id}))
    asyncio.run(database.invoices.insert_one({"organizationId": owner.org_id, "invoiceNumber": "INV-1", "deletedAt": None}))
    response = client.put(f"/api/v1/platform/workspaces/{owner.org_id}/plan", headers=operator.headers, json={"plan": "basic"})
    assert response.status_code == 200, response.text
    assert "recurring_invoices" not in response.json()["data"]["features"]
    assert client.get("/api/v1/recurring-invoices", headers=owner.headers).status_code == 403
    assert asyncio.run(database.recurringinvoicetemplates.count_documents({"_id": template_id})) == 1
    assert asyncio.run(database.invoices.count_documents({"organizationId": owner.org_id})) == 1
    audit = asyncio.run(database.platform_audit.find_one({"action": "workspace.plan_changed"}))
    assert audit["before"]["plan"] == "max" and audit["after"]["plan"] == "basic" and audit["actorId"] == operator.user_id


# ----------------------------------------------------------------------------------------------
# Plan editor
# ----------------------------------------------------------------------------------------------

def test_plan_impact_preview_matches_the_saved_result(client, database, operator):
    plain = register(client, "mid-plain", "alpha@example.com")
    kept = register(client, "mid-kept", "bravo@example.com")
    set_plan(database, plain, "mid")
    set_plan(database, kept, "mid", featureOverrides={"instagram": "unlock"})
    plans = client.get("/api/v1/platform/plans", headers=operator.headers).json()["data"]["plans"]
    mid = next(p for p in plans if p["key"] == "mid")
    proposal = {"name": mid["name"], "tagline": mid["tagline"], "limits": {**mid["limits"], "users": 12},
                "prices": mid["prices"], "expectedRevision": mid["revision"],
                "features": [k for k in mid["features"] if k != "instagram"]}
    preview = client.post("/api/v1/platform/plans/mid/preview", headers=operator.headers, json=proposal)
    assert preview.status_code == 200, preview.text
    instagram = next(f for f in preview.json()["data"]["features"] if f["key"] == "instagram")
    assert [w["name"] for w in instagram["lose"]] == ["Mid Plain"]
    assert [w["name"] for w in instagram["keptByOverride"]] == ["Mid Kept"]
    seats = next(l for l in preview.json()["data"]["limits"] if l["key"] == "users")
    assert seats["after"] == 12 and len(seats["changed"]) == 2

    saved = client.put("/api/v1/platform/plans/mid", headers=operator.headers, json=proposal)
    assert saved.status_code == 200, saved.text
    assert "instagram" not in me(client, plain)
    assert "instagram" in me(client, kept)
    assert asyncio.run(database.organizations.find_one({"_id": plain.org_id}))["saasLimits"]["users"] == 12
    stale = client.put("/api/v1/platform/plans/mid", headers=operator.headers, json=proposal)
    assert stale.status_code == 409


def _plan_proposal(client, operator, key):
    plan = next(p for p in client.get("/api/v1/platform/plans", headers=operator.headers).json()["data"]["plans"]
                if p["key"] == key)
    return {**{k: plan[k] for k in ("name", "tagline", "limits", "features")}, "expectedRevision": plan["revision"]}


def test_plan_pricing_cannot_undercut_the_basic_offer_or_the_annual_margin(client, operator):
    proposal = _plan_proposal(client, operator, "basic")
    path = "/api/v1/platform/plans/basic"
    for prices in ({"monthlyPaise": 79999}, {"yearlyPaise": 5519999}):
        proposal["prices"] = prices
        assert client.post(path + "/preview", headers=operator.headers, json=proposal).status_code == 422
        refused = client.put(path, headers=operator.headers, json=proposal)
        assert refused.status_code == 422 and refused.json()["error"]["code"] == "PLAN_MARGIN_TOO_LOW"
    proposal["prices"] = {"monthlyPaise": 80000, "yearlyPaise": 5520000}
    saved = client.put(path, headers=operator.headers, json=proposal)
    assert saved.status_code == 200, saved.text


def test_the_basic_monthly_exception_does_not_lower_the_other_plans_floors(client, operator):
    for key, monthly, yearly in (("mid", 799999, 9599999), ("max", 1499999, 17999999)):
        proposal = _plan_proposal(client, operator, key)
        for prices in ({"monthlyPaise": monthly}, {"yearlyPaise": yearly}):
            proposal["prices"] = prices
            assert client.put(f"/api/v1/platform/plans/{key}", headers=operator.headers, json=proposal).status_code == 422


# ----------------------------------------------------------------------------------------------
# Directories, overrides and data hygiene
# ----------------------------------------------------------------------------------------------

def test_override_preview_and_save_with_audit(client, database, operator):
    owner = register(client, "override-me")
    set_plan(database, owner, "max")
    url = f"/api/v1/platform/workspaces/{owner.org_id}/features"
    preview = client.post(url + "/preview", headers=operator.headers, json={"overrides": {"instagram": "lock"}})
    change = preview.json()["data"]["changes"][0]
    assert change["key"] == "instagram" and change["usersAffected"] == 1 and change["after"] is False
    assert client.put(url, headers=operator.headers, json={"overrides": {"leads": "lock"}}).status_code == 400
    saved = client.put(url, headers=operator.headers, json={"overrides": {"instagram": "lock"}})
    row = next(f for f in saved.json()["data"]["features"] if f["key"] == "instagram")
    assert row["enabled"] is False and row["workspaceReasonLabel"] == "Locked by workspace" and row["inPlan"] is True
    entry = asyncio.run(database.platform_audit.find_one({"action": "workspace.features_changed"}))
    assert entry["before"] == {} and entry["after"] == {"instagram": "lock"}


def test_user_detail_explains_each_feature(client, database, operator):
    owner = register(client, "explain")
    set_plan(database, owner, "basic", featureOverrides={"instagram": "unlock", "templates": "lock"})
    member = add_member(client, database, owner, "manager@example.com", role="manager")
    client.put(f"/api/v1/platform/users/{member.user_id}/features", headers=operator.headers,
               json={"overrides": {"ai_knowledge": "deny"}})
    rows = {r["key"]: r for r in client.get(f"/api/v1/platform/users/{member.user_id}", headers=operator.headers).json()["data"]["features"]}
    assert rows["whatsapp"]["reasonLabel"] == "Included in plan"
    assert rows["templates"]["reasonLabel"] == "Locked by workspace"
    assert rows["ai_knowledge"]["reasonLabel"] == "Hidden for this user"
    assert rows["instagram"]["reasonLabel"] == "Unlocked for workspace"
    assert rows["conversions_api"]["reasonLabel"] == "Not in plan"
    assert rows["team"]["roleAllows"] is False  # managers cannot manage users


def test_user_search_by_workspace_name_and_filters(client, database, operator):
    owner = register(client, "search-target")
    add_member(client, database, owner, "zed@example.com")
    asyncio.run(database.users.update_one({"email": "zed@example.com"}, {"$set": {"status": "disabled"}}))
    found = client.get("/api/v1/platform/users?search=Search Target", headers=operator.headers).json()["data"]
    assert found["total"] == 2
    disabled = client.get(f"/api/v1/platform/users?workspace={owner.org_id}&status=disabled", headers=operator.headers).json()["data"]
    assert [u["email"] for u in disabled["users"]] == ["zed@example.com"]


def test_no_secret_reaches_an_admin_response(client, database, operator):
    owner = register(client, "secretive")
    user = asyncio.run(database.users.find_one({"_id": owner.user_id}))
    asyncio.run(database.users.update_one({"_id": owner.user_id}, {"$set": {"googleSubject": "google-sub-123"}}))
    asyncio.run(database.whatsappaccounts.insert_one({"organizationId": owner.org_id, "name": "Main", "status": "active",
                                                      "cloudCredentials": {"accessToken": "EAAG-secret-token"}}))
    bodies = [client.get(url, headers=operator.headers).text for url in (
        f"/api/v1/platform/workspaces/{owner.org_id}", f"/api/v1/platform/users/{owner.user_id}",
        "/api/v1/platform/users", "/api/v1/platform/workspaces", "/api/v1/platform/overview")]
    for text in bodies:
        for secret in (user["passwordHash"], "passwordHash", "google-sub-123", "EAAG-secret-token", "refreshToken"):
            assert secret not in text


def test_support_view_names_the_workspace_and_logs_the_access(client, database, operator):
    owner = register(client, "support-me")
    asyncio.run(database.conversations.insert_one({"organizationId": owner.org_id, "displayName": "Asha", "deletedAt": None,
                                                   "lastMessagePreview": "Is 12 March free?", "stage": "new"}))
    url = f"/api/v1/platform/workspaces/{owner.org_id}/support/conversations"
    assert client.get(url, headers=operator.headers).status_code == 400  # a reason is required
    response = client.get(url + "?reason=Owner asked about a missing lead", headers=operator.headers)
    data = response.json()["data"]
    assert data["workspace"]["name"] == "Support Me" and data["readOnly"] is True
    assert data["items"][0]["name"] == "Asha"
    log = asyncio.run(database.platform_access_log.find_one({}))
    assert log["resource"] == "conversations" and log["actorId"] == operator.user_id
    assert log["reason"] == "Owner asked about a missing lead"


def test_overview_counts_and_filters_drill_down(client, database, operator):
    set_plan(database, operator, "beta")
    for slug, plan in (("w-basic", "basic"), ("w-mid", "mid"), ("w-max", "max")):
        set_plan(database, register(client, slug, f"{slug}@example.com"), plan)
    expired = register(client, "w-expired", "exp@example.com")
    asyncio.run(database.organizations.update_one({"_id": expired.org_id}, {"$set": {
        "saasPlan": "mid", "saasSubscription": {"interval": "monthly", "amountPaise": 99900,
                                                "paidUntil": datetime.now(timezone.utc) - timedelta(days=2)}}}))
    data = client.get("/api/v1/platform/overview", headers=operator.headers).json()["data"]
    assert data["workspaces"] == 5 and data["expired"] == 1
    mix = {row["plan"]: row["count"] for row in data["planMix"]}
    assert mix == {"basic": 1, "mid": 2, "max": 1, "legacy": 1}
    listed = client.get("/api/v1/platform/workspaces?status=expired", headers=operator.headers).json()["data"]
    assert [w["slug"] for w in listed["workspaces"]] == ["w-expired"]
    assert "expired" in listed["workspaces"][0]["attention"]


# ----------------------------------------------------------------------------------------------
# Migration
# ----------------------------------------------------------------------------------------------

def test_migration_preserves_access_and_dates_and_needs_the_reviewed_token(client, database, operator):
    growth = register(client, "old-growth", "growth@example.com")
    until = datetime(2031, 1, 1, tzinfo=timezone.utc)
    asyncio.run(database.organizations.update_one({"_id": growth.org_id}, {"$set": {
        "saasPlan": "growth", "saasManaged": True, "saasLimits": {"users": 7, "whatsappAccounts": 1, "aiRequests": 300},
        "saasSubscription": {"interval": "yearly", "amountPaise": 100, "paidUntil": until}}}))
    before = set(me(client, growth))
    preview = client.get("/api/v1/platform/migration", headers=operator.headers).json()["data"]
    entry = next(e for e in preview["entries"] if e["slug"] == "old-growth")
    assert entry["to"] == "mid" and entry["losesAccess"] == []
    assert client.post("/api/v1/platform/migration/apply", headers=operator.headers,
                       json={"token": "0" * 16}).status_code == 409
    applied = client.post("/api/v1/platform/migration/apply", headers=operator.headers, json={"token": preview["token"]})
    assert applied.status_code == 200, applied.text
    org = asyncio.run(database.organizations.find_one({"_id": growth.org_id}))
    assert org["saasPlan"] == "mid" and org["saasPlanBeforeMigration"] == "growth"
    assert org["saasSubscription"]["paidUntil"].replace(tzinfo=timezone.utc) == until
    assert org["saasLimits"]["users"] == 7
    assert set(me(client, growth)) == before
    # Applying the same token again is a no-op: the plan no longer contains these workspaces.
    assert client.post("/api/v1/platform/migration/apply", headers=operator.headers,
                       json={"token": preview["token"]}).status_code == 409


def test_the_workspace_plan_request_and_renewal_quote_basic_at_800(client, database, operator):
    owner = register(client, "basic-quote", "quote@example.com")
    plans = client.get("/api/v1/workspace", headers=owner.headers).json()["data"]["availablePlans"]
    basic = next(p for p in plans if p["key"] == "basic")
    assert basic["prices"] == {"monthlyPaise": 80000, "yearlyPaise": 5699900}
    admin_basic = next(p for p in client.get("/api/v1/platform/plans", headers=operator.headers).json()["data"]["plans"]
                       if p["key"] == "basic")
    assert admin_basic["prices"]["monthlyPaise"] == 80000
