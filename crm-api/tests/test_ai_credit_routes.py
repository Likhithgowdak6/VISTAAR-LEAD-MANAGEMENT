"""
AI credits over HTTP: permissions, operator access, tenant isolation, key redaction, top-ups
(verification, duplicates, refunds, chargebacks) and Node's billing proxy to the brain.

Every provider here is a mock transport. No real payment, provider or brain is contacted.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
from datetime import datetime, timezone

import httpx
import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import ai_billing, db
from app.ai_usage import EVENTS
from app.config import settings
from app.deps import AuthContext, require_password_changed
from app.main import app
from app.permissions import AI_GENERATE, CONVERSATIONS_READ_ALL, CONVERSATIONS_READ_ASSIGNED, SETTINGS_MANAGE

SECRET_KEY = "sk-test-SYNTHETIC-route-key-77Zq"
WEBHOOK_SECRET = "synthetic-webhook-secret"
SERVICE_KEY = "synthetic-service-key"
ADMIN = [SETTINGS_MANAGE, AI_GENERATE, CONVERSATIONS_READ_ALL]


class FakeRazorpay:
    """Payment links, payments, refunds and disputes - just enough of Razorpay's shape."""

    def __init__(self):
        self.links: dict[str, dict] = {}
        self.payments: dict[str, dict] = {}
        self.refunds: dict[str, list] = {}
        self.disputes: dict[str, dict] = {}
        self.created = 0

    def pay(self, link_id: str, *, amount: int | None = None, notes: dict | None = None) -> str:
        link = self.links[link_id]
        payment_id = f"pay_{len(self.payments) + 1:06d}"
        self.payments[payment_id] = {"id": payment_id, "status": "captured", "amount": amount or link["amount"],
                                     "currency": "INR", "method": "upi", "notes": notes if notes is not None else link["notes"]}
        link["status"] = "paid"
        link["payments"] = [{"payment_id": payment_id, "status": "captured", "amount": amount or link["amount"]}]
        return payment_id

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/v1/")
        if request.method == "POST" and path == "payment_links":
            body = json.loads(request.content)
            self.created += 1
            link_id = f"plink_{self.created:06d}"
            self.links[link_id] = {"id": link_id, "reference_id": body["reference_id"], "amount": body["amount"],
                                   "status": "created", "short_url": f"https://rzp.mock/{link_id}",
                                   "expire_by": body.get("expire_by"), "notes": body.get("notes"), "payments": [],
                                   "callback_url": body.get("callback_url")}
            return httpx.Response(200, json=self.links[link_id])
        if request.method == "GET" and path == "payment_links":
            ref = request.url.params.get("reference_id")
            return httpx.Response(200, json={"payment_links": [link for link in self.links.values()
                                                               if link["reference_id"] == ref]})
        if path.startswith("payment_links/"):
            return httpx.Response(200, json=self.links[path.split("/")[1]])
        if path.startswith("payments/") and path.endswith("/refunds"):
            return httpx.Response(200, json={"items": self.refunds.get(path.split("/")[1], [])})
        if path.startswith("payments/"):
            return httpx.Response(200, json=self.payments[path.split("/")[1]])
        if path.startswith("disputes/"):
            return httpx.Response(200, json=self.disputes[path.split("/")[1]])
        return httpx.Response(404, json={"error": {"code": "BAD_REQUEST_ERROR"}})


class FakeBrain:
    def __init__(self):
        self.requests: list[httpx.Request] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "capabilities": ["byok", "usage"]})
        report = [{"status": "ok", "provider": "anthropic", "model": "claude-haiku", "attempt": 1,
                   "usageReported": True, "inputTokens": 120, "outputTokens": 30}]
        header = base64.b64encode(json.dumps(report).encode()).decode()
        return httpx.Response(200, json={"status": "asked", "message": "Synthetic reply"},
                              headers={"X-LLM-Usage": header})


@pytest.fixture
def env(monkeypatch):
    database = AsyncMongoMockClient().ai_routes_test
    monkeypatch.setattr(db, "get_database", lambda: database)
    razorpay, brain = FakeRazorpay(), FakeBrain()

    def route(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        if host == "127.0.0.1" and request.url.port == 59999:  # the Razorpay mock
            return razorpay.handle(request)
        if host == "brain.mock":
            return brain.handle(request)
        if host == "api.openai.com":
            return httpx.Response(200, json={"choices": [{"message": {"content": "connected"}, "finish_reason": "stop"}],
                                             "usage": {"prompt_tokens": 9, "completion_tokens": 2}})
        return httpx.Response(599)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(route),
                                                                           **{k: v for k, v in kwargs.items() if k != "transport"}))
    for name, value in {
        "vistaar_razorpay_key_id": "rzp_test_synthetic", "vistaar_razorpay_key_secret": "synthetic-secret",
        "vistaar_razorpay_webhook_secret": WEBHOOK_SECRET, "vistaar_razorpay_api_base_url": "http://127.0.0.1:59999/v1",
        "ai_credits_return_url": "http://localhost:5173/settings/ai", "ai_brain_enabled": True,
        "ai_brain_service_url": "http://brain.mock", "whatsapp_gateway_service_key": SERVICE_KEY,
        "ai_welcome_credits": 100,
        # The top-up tests below exercise the dormant purchase path; the pilot tests switch it off.
        "ai_credit_purchases_enabled": True,
    }.items():
        monkeypatch.setattr(settings, name, value)
    import app.ai_brain as ai_brain_module

    ai_brain_module._capabilities.update({"checkedAt": 0.0, "byok": False})
    app.dependency_overrides.clear()
    yield {"db": database, "razorpay": razorpay, "brain": brain, "client": TestClient(app)}
    app.dependency_overrides.clear()


def _as(org: ObjectId, permissions: list[str], user: ObjectId | None = None):
    user_id = user or ObjectId()
    auth = AuthContext(user={"_id": user_id, "name": "Synthetic Admin", "email": "admin@example.test",
                             "organizationId": org},
                       organization={"_id": org, "name": "Synthetic", "status": "active"}, session={},
                       permissions=list(permissions))
    app.dependency_overrides[require_password_changed] = lambda: auth
    return auth


def _run(coro):
    import asyncio

    return asyncio.run(coro)


def _workspace(env, credits: int = 100) -> ObjectId:
    org = ObjectId()

    async def make():
        await env["db"].organizations.insert_one({"_id": org, "name": f"Studio {str(org)[-4:]}", "status": "active",
                                                  "createdAt": datetime.now(timezone.utc)})
        await ai_billing.ensure_indexes(env["db"])
        await ai_billing.create_account_with_welcome_grant(org, database=env["db"])
        if credits != 100:
            await env["db"][ai_billing.ACCOUNTS].update_one({"_id": org}, {"$set": {"free": credits}})

    _run(make())
    return org


def _balance(env, org) -> int:
    return ai_billing.available(_run(ai_billing.get_account(org, database=env["db"])))


def _operator(env, monkeypatch, org: ObjectId):
    operator = ObjectId()
    monkeypatch.setattr(settings, "saas_operator_user_ids", str(operator))
    _as(org, ADMIN, user=operator)
    return operator


def _set_packs(env, monkeypatch, org):
    _operator(env, monkeypatch, org)
    current = env["client"].get("/api/v1/platform/ai/config").json()["data"]
    response = env["client"].put("/api/v1/platform/ai/config", json={
        "expectedRevision": current["revision"],
        "packs": [{"id": "starter", "label": "Starter", "credits": 500, "pricePaise": 49900}]})
    assert response.status_code == 200, response.text


# ---------------------------------------------------------------------------------------------
# Permissions and operator access
# ---------------------------------------------------------------------------------------------

def test_balance_is_visible_to_ai_users_but_settings_need_settings_manage(env):
    org = _workspace(env)
    _as(org, [AI_GENERATE])
    summary = env["client"].get("/api/v1/ai/credits")
    assert summary.status_code == 200
    data = summary.json()["data"]
    assert data["balance"]["total"] == 100 and data["mode"] == "managed"
    assert any(rate["feature"] == "reply_suggestion" and rate["credits"] == 1 for rate in data["rates"])
    assert data["onboarding"]["show"] is True
    assert env["client"].put("/api/v1/ai/credits/mode", json={"mode": "managed"}).status_code == 403
    assert env["client"].put("/api/v1/ai/credits/automation-limit", json={"limit": 5}).status_code == 403
    assert env["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 403
    assert env["client"].post("/api/v1/ai/credits/orders", json={"packId": "starter"}).status_code == 403
    _as(org, [CONVERSATIONS_READ_ASSIGNED])
    assert env["client"].get("/api/v1/ai/credits").status_code == 403
    assert env["client"].get("/api/v1/ai/usage").status_code == 403


def test_platform_routes_require_an_operator(env, monkeypatch):
    org = _workspace(env)
    monkeypatch.setattr(settings, "saas_operator_user_ids", str(ObjectId()))
    _as(org, ADMIN)
    for path in ("/api/v1/platform/ai/overview", f"/api/v1/platform/ai/workspaces/{org}", "/api/v1/platform/ai/config",
                 "/api/v1/platform/ai/provider-rates", "/api/v1/platform/ai/migration", "/api/v1/platform/ai/unresolved"):
        response = env["client"].get(path)
        assert response.status_code == 403, path
        assert response.json()["error"]["code"] == "OPERATOR_REQUIRED"
    grant = env["client"].post(f"/api/v1/platform/ai/workspaces/{org}/grant",
                               json={"credits": 50, "reason": "nope", "idempotencyKey": "grant-abcdef01"})
    assert grant.status_code == 403
    assert _balance(env, org) == 100


def test_operator_grant_is_audited_and_idempotent(env, monkeypatch):
    org = _workspace(env)
    _operator(env, monkeypatch, org)
    body = {"credits": 50, "reason": "Pilot customer", "idempotencyKey": "grant-abcdef01"}
    first = env["client"].post(f"/api/v1/platform/ai/workspaces/{org}/grant", json=body)
    second = env["client"].post(f"/api/v1/platform/ai/workspaces/{org}/grant", json=body)
    assert first.status_code == second.status_code == 200
    assert second.json()["data"]["replayed"] is True
    assert _balance(env, org) == 150
    from app.platform_admin import PLATFORM_AUDIT

    assert _run(env["db"][PLATFORM_AUDIT].count_documents({"action": "ai_credits.grant"})) == 1


def test_unresolved_report_names_the_workspace_and_action(env, monkeypatch):
    org = _workspace(env)
    _operator(env, monkeypatch, org)
    past = datetime(2026, 1, 1, tzinfo=timezone.utc)

    async def make():
        await env["db"][ai_billing.ACTIONS].insert_one({
            "_id": ObjectId(), "organizationId": org, "feature": "reply_suggestion", "status": ai_billing.OPEN,
            "createdAt": past, "expiresAt": past, "calls": 0, "okCalls": 0, "reserved": {"free": 1, "purchased": 0}})
        await env["db"][EVENTS].insert_one({"_id": ObjectId(), "organizationId": org, "usageReported": False,
                                            "errorCode": "PROVIDER_UNAVAILABLE", "createdAt": past})

    _run(make())
    data = env["client"].get("/api/v1/platform/ai/unresolved").json()["data"]
    name = f"Studio {str(org)[-4:]}"
    assert data["staleReservations"][0]["workspaceName"] == name
    assert data["staleReservations"][0]["featureLabel"] == "Suggested reply"
    assert data["missingUsage"][0]["workspaceName"] == name


def test_migration_lists_existing_workspaces_without_changing_them(env, monkeypatch):
    new = _workspace(env)
    legacy = ObjectId()
    _run(env["db"].organizations.insert_one({"_id": legacy, "name": "Existing Venue", "status": "active",
                                             "createdAt": datetime(2025, 1, 1, tzinfo=timezone.utc)}))
    _operator(env, monkeypatch, new)
    listed = env["client"].get("/api/v1/platform/ai/migration").json()["data"]["workspaces"]
    assert [row["organizationId"] for row in listed] == [str(legacy)]
    assert _run(env["db"][ai_billing.ACCOUNTS].find_one({"_id": legacy})) is None


# ---------------------------------------------------------------------------------------------
# Keys
# ---------------------------------------------------------------------------------------------

def test_key_is_never_returned_and_hidden_from_operators(env, monkeypatch):
    org = _workspace(env)
    _as(org, ADMIN)
    saved = env["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY})
    assert saved.status_code == 200, saved.text
    assert SECRET_KEY not in saved.text and saved.json()["data"]["last4"] == "77Zq"
    switched = env["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"})
    assert switched.status_code == 200 and switched.json()["data"]["mode"] == "byok"
    summary = env["client"].get("/api/v1/ai/credits")
    assert SECRET_KEY not in summary.text
    assert env["client"].delete("/api/v1/ai/provider-key").json()["error"]["code"] == "AI_KEY_IN_USE"
    _operator(env, monkeypatch, org)
    detail = env["client"].get(f"/api/v1/platform/ai/workspaces/{org}")
    assert detail.status_code == 200
    assert SECRET_KEY not in detail.text and "77Zq" not in detail.text
    assert detail.json()["data"]["key"]["provider"] == "openai"


def test_switching_to_own_key_needs_a_tested_key(env):
    org = _workspace(env)
    _as(org, ADMIN)
    response = env["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"})
    assert response.status_code == 409 and response.json()["error"]["code"] == "AI_KEY_MISSING"


# ---------------------------------------------------------------------------------------------
# Top-ups
# ---------------------------------------------------------------------------------------------

def _signed(payload: dict) -> tuple[bytes, str]:
    raw = json.dumps(payload).encode()
    return raw, hmac.new(WEBHOOK_SECRET.encode(), raw, hashlib.sha256).hexdigest()


def _order(env, monkeypatch, org, request_id: str = "req-0000001") -> dict:
    _set_packs(env, monkeypatch, org)
    _as(org, ADMIN)
    response = env["client"].post("/api/v1/ai/credits/orders", json={"packId": "starter", "requestId": request_id})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_top_up_applies_once_after_verified_payment(env, monkeypatch):
    org = _workspace(env)
    order = _order(env, monkeypatch, org)
    assert order["status"] == "pending" and order["paymentUrl"].startswith("https://rzp.mock/")
    link = next(iter(env["razorpay"].links.values()))
    assert link["amount"] == 49900 and link["callback_url"].endswith(f"topup={order['id']}")
    # The same click retried returns the same order and the same link.
    again = env["client"].post("/api/v1/ai/credits/orders", json={"packId": "starter", "requestId": "req-0000001"})
    assert again.json()["data"]["id"] == order["id"] and env["razorpay"].created == 1

    # Back from Razorpay before paying: nothing applies.
    assert env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync").json()["data"]["status"] == "pending"
    assert _balance(env, org) == 100

    payment_id = env["razorpay"].pay(link["id"])
    for _ in range(3):  # the redirect, a refresh, the reconciler
        synced = env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync")
        assert synced.json()["data"]["status"] == "paid"
    raw, signature = _signed({"event": "payment_link.paid", "payload": {
        "payment_link": {"entity": {"id": link["id"], "reference_id": link["reference_id"]}},
        "payment": {"entity": {"id": payment_id, "notes": link["notes"]}}}})
    for event_id in ("evt_1", "evt_1", "evt_2"):  # a redelivery, then a second event for the same payment
        response = env["client"].post("/api/v1/ai/credits/razorpay-webhook", content=raw,
                                      headers={"x-razorpay-signature": signature, "x-razorpay-event-id": event_id})
        assert response.status_code == 200
    assert _balance(env, org) == 600
    assert _run(env["db"][ai_billing.LEDGER].count_documents({"organizationId": org, "type": "topup"})) == 1


def test_payment_that_does_not_match_the_order_is_not_credited(env, monkeypatch):
    org = _workspace(env)
    order = _order(env, monkeypatch, org)
    link = next(iter(env["razorpay"].links.values()))
    env["razorpay"].pay(link["id"], amount=100)  # not the pack price
    assert env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync").json()["data"]["status"] == "pending"
    assert _balance(env, org) == 100


def test_webhook_signature_is_required(env):
    raw, _ = _signed({"event": "payment_link.paid", "payload": {}})
    bad = env["client"].post("/api/v1/ai/credits/razorpay-webhook", content=raw,
                             headers={"x-razorpay-signature": "0" * 64})
    assert bad.status_code == 401
    assert env["client"].post("/api/v1/ai/credits/razorpay-webhook", content=raw).status_code == 401


def test_refunds_take_back_credits_in_proportion(env, monkeypatch):
    org = _workspace(env)
    order = _order(env, monkeypatch, org)
    link = next(iter(env["razorpay"].links.values()))
    payment_id = env["razorpay"].pay(link["id"])
    env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync")
    assert _balance(env, org) == 600
    env["razorpay"].refunds[payment_id] = [{"id": "rfnd_1", "amount": 24950, "status": "processed", "created_at": 1}]
    env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync")
    env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync")
    assert _balance(env, org) == 350  # half the pack
    env["razorpay"].refunds[payment_id].append({"id": "rfnd_2", "amount": 24950, "status": "processed", "created_at": 2})
    synced = env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync").json()["data"]
    assert _balance(env, org) == 100 and synced["creditsReversed"] == 500 and synced["refundedPaise"] == 49900


def test_chargeback_takes_credits_back_and_a_won_dispute_returns_them(env, monkeypatch):
    org = _workspace(env)
    order = _order(env, monkeypatch, org)
    link = next(iter(env["razorpay"].links.values()))
    payment_id = env["razorpay"].pay(link["id"])
    env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync")
    env["razorpay"].disputes["disp_1"] = {"id": "disp_1", "payment_id": payment_id, "amount": 49900, "status": "open"}
    raw, signature = _signed({"event": "payment.dispute.created", "payload": {
        "payment": {"entity": {"id": payment_id}}, "dispute": {"entity": {"id": "disp_1", "payment_id": payment_id}}}})
    env["client"].post("/api/v1/ai/credits/razorpay-webhook", content=raw,
                       headers={"x-razorpay-signature": signature, "x-razorpay-event-id": "evt_d1"})
    assert _balance(env, org) == 100
    env["razorpay"].disputes["disp_1"]["status"] = "won"
    raw, signature = _signed({"event": "payment.dispute.won", "payload": {
        "payment": {"entity": {"id": payment_id}}, "dispute": {"entity": {"id": "disp_1", "payment_id": payment_id}}}})
    env["client"].post("/api/v1/ai/credits/razorpay-webhook", content=raw,
                       headers={"x-razorpay-signature": signature, "x-razorpay-event-id": "evt_d2"})
    assert _balance(env, org) == 600


def test_another_workspace_cannot_see_or_sync_an_order(env, monkeypatch):
    org = _workspace(env)
    order = _order(env, monkeypatch, org)
    other = _workspace(env)
    _as(other, ADMIN)
    assert env["client"].post(f"/api/v1/ai/credits/orders/{order['id']}/sync").status_code == 404
    assert env["client"].get("/api/v1/ai/credits/orders").json()["data"] == []


# ---------------------------------------------------------------------------------------------
# Usage analytics
# ---------------------------------------------------------------------------------------------

def test_usage_is_scoped_to_the_workspace_and_counts_tokens_requests_and_credits_separately(env):
    org, other = _workspace(env), _workspace(env)

    async def spend(workspace, input_tokens):
        from app.ai_usage import normalize_usage

        async with ai_billing.ai_action(workspace, "reply_suggestion") as action:
            await action.before_call()
            usage = normalize_usage("openai", {"prompt_tokens": input_tokens, "completion_tokens": 10})
            await action.record([{"status": "error", "usage": normalize_usage("openai", None), "provider": "openai",
                                  "model": "gpt", "attempt": 1, "errorCode": "PROVIDER_UNAVAILABLE"},
                                 {"status": "ok", "usage": usage, "provider": "openai", "model": "gpt", "attempt": 2}],
                                source="test")

    _run(spend(org, 100))
    _run(spend(other, 5000))
    _as(org, ADMIN)
    data = env["client"].get("/api/v1/ai/usage?preset=last_7_days").json()["data"]
    totals = data["range"]["totals"]
    assert totals["inputTokens"] == 100 and totals["outputTokens"] == 10 and totals["totalTokens"] == 110
    assert totals["requests"] == 2 and totals["usageMissing"] == 1 and totals["failedRequests"] == 1
    assert totals["actions"] == 1 and totals["credits"] == 1
    assert data["range"]["outcomes"]["draftsGenerated"] == 1
    assert data["lifetime"]["totalTokens"] == 110 and data["trackingStartedAt"]
    assert data["range"]["byProvider"][0]["provider"] == "openai"


def test_platform_overview_filters_and_cost_labels(env, monkeypatch):
    org = _workspace(env)

    async def spend():
        from app.ai_usage import normalize_usage

        async with ai_billing.ai_action(org, "summary") as action:
            await action.before_call()
            await action.record([{"status": "ok", "usage": normalize_usage("openai", {"prompt_tokens": 1_000_000,
                                                                                    "completion_tokens": 0}),
                                  "provider": "openai", "model": "gpt-4.1-mini", "attempt": 1}], source="test")

    _run(spend())
    _operator(env, monkeypatch, org)
    before = env["client"].get("/api/v1/platform/ai/overview").json()["data"]
    assert before["managedCost"]["estimated"] == [] and before["managedCost"]["unavailableRequests"] == 1
    rate = env["client"].post("/api/v1/platform/ai/provider-rates", json={
        "provider": "openai", "model": "gpt-4.1-mini", "currency": "USD", "effectiveFrom": "2020-01-01",
        "inputPerMTok": 0.4, "outputPerMTok": 1.6})
    assert rate.status_code == 200, rate.text
    after = env["client"].get(f"/api/v1/platform/ai/overview?workspaceId={org}&mode=managed&feature=summary").json()["data"]
    assert after["managedCost"]["estimated"] == [{"currency": "USD", "amount": 0.4}]
    assert after["totals"]["credits"] == 1 and after["byWorkspace"][0]["organizationId"] == str(org)
    empty = env["client"].get("/api/v1/platform/ai/overview?mode=byok").json()["data"]
    assert empty["totals"]["requests"] == 0


# ---------------------------------------------------------------------------------------------
# Node's proxy to the brain
# ---------------------------------------------------------------------------------------------

def _proxy(env, org, conversation, key="inbound:c:m1", service_key=SERVICE_KEY):
    return env["client"].post(
        f"/internal/v1/ai-brain/v1/conversations/{conversation}/lead-message", json={"text": "Hi"},
        headers={"X-Service-Key": service_key, "X-AI-Organization": str(org), "X-AI-Action-Key": key,
                 "X-AI-Trigger": "automation"})


def test_proxy_bills_node_requests_once_per_action_key(env):
    org = _workspace(env)
    conversation = ObjectId()
    _run(env["db"].conversations.insert_one({"_id": conversation, "organizationId": org}))
    assert _proxy(env, org, conversation, service_key="wrong").status_code == 401
    first = _proxy(env, org, conversation)
    assert first.status_code == 200 and first.json() == {"status": "asked", "message": "Synthetic reply"}
    assert _proxy(env, org, conversation).status_code == 200  # a redelivered message
    assert _balance(env, org) == 99
    event = _run(env["db"][EVENTS].find_one({"organizationId": org}))
    assert event["totalTokens"] == 150 and event["feature"] == "lead_reply" and event["billingMode"] == "managed"
    forwarded = [r for r in env["brain"].requests if r.method == "POST"]
    assert forwarded[0].headers["x-llm-mode"] == "managed" and "x-llm-api-key" not in forwarded[0].headers


def test_proxy_refuses_a_conversation_from_another_workspace(env):
    org, other = _workspace(env), _workspace(env)
    conversation = ObjectId()
    _run(env["db"].conversations.insert_one({"_id": conversation, "organizationId": other}))
    response = _proxy(env, org, conversation)
    assert response.status_code == 403 and response.json()["error"]["code"] == "AI_PROXY_TENANT_MISMATCH"


def test_proxy_pauses_with_a_clear_code_when_credits_run_out(env):
    org = _workspace(env, credits=0)
    conversation = ObjectId()
    _run(env["db"].conversations.insert_one({"_id": conversation, "organizationId": org}))
    response = _proxy(env, org, conversation)
    assert response.status_code == 402 and response.json()["error"]["code"] == "AI_CREDITS_EXHAUSTED"
    assert not [r for r in env["brain"].requests if r.method == "POST"]  # nothing reached a provider


def test_proxy_sends_the_customer_key_only_to_a_brain_that_routes_it(env):
    org = _workspace(env)
    conversation = ObjectId()
    _run(env["db"].conversations.insert_one({"_id": conversation, "organizationId": org}))
    _as(org, ADMIN)
    assert env["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    assert env["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200
    response = _proxy(env, org, conversation)
    assert response.status_code == 200
    posted = [r for r in env["brain"].requests if r.method == "POST"][-1]
    assert posted.headers["x-llm-mode"] == "byok" and posted.headers["x-llm-provider"] == "openai"
    assert posted.headers["x-llm-api-key"] == SECRET_KEY
    assert _balance(env, org) == 100  # the customer's key: no credits


@pytest.mark.parametrize("base_url, node_env", [
    ("https://api.example.com/v1", "development"),   # not loopback
    ("http://127.0.0.1:59999/v1", "production"),     # loopback, but production
])
def test_razorpay_address_override_is_for_a_local_mock_only(env, monkeypatch, base_url, node_env):
    from app import ai_credit_topups

    monkeypatch.setattr(settings, "vistaar_razorpay_api_base_url", base_url)
    monkeypatch.setattr(settings, "node_env", node_env)
    assert ai_credit_topups.configured() is False
    org = _workspace(env)
    _as(org, ADMIN)
    assert env["client"].get("/api/v1/ai/credits").json()["data"]["topupsAvailable"] is False


def test_return_url_defaults_to_the_frontend_settings_page(monkeypatch):
    from bson import ObjectId

    from app import ai_credit_topups
    from app.config import settings

    order = ObjectId()
    monkeypatch.setattr(settings, "ai_credits_return_url", "")
    monkeypatch.setattr(settings, "frontend_origin", "https://crm.example.test/, http://localhost:5173")
    assert ai_credit_topups._return_url(order) == f"https://crm.example.test/settings?topup={order}"
    monkeypatch.setattr(settings, "frontend_origin", "")
    assert ai_credit_topups._return_url(order) is None
    monkeypatch.setattr(settings, "ai_credits_return_url", "https://crm.example.test/settings?tab=ai")
    assert ai_credit_topups._return_url(order) == f"https://crm.example.test/settings?tab=ai&topup={order}"
