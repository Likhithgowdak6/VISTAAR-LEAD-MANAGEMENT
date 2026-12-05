"""
The free AI credits pilot: 100 free credits per new workspace, customer-owned keys, token
analytics - and credit purchases switched OFF.

Covers the pilot's release rules on top of test_ai_billing.py / test_ai_credit_routes.py:
  - purchases stay off on the server whatever Razorpay keys exist, and nothing on the customer's
    summary offers to buy;
  - a request refused BEFORE a provider call (no credits, no key, a rejected key, a brain that
    cannot route customer keys) uses neither credits nor a monthly AI request; one that reaches
    the provider is counted once, as before;
  - a plan refusal releases the held credits;
  - queued work resolves mode, key and feature locks when it runs;
  - the admin overview keeps customer-key traffic out of Vistaar's cost and lists grants and
    balances per workspace;
  - nothing secret or conversational reaches the usage ledger or the dashboards.

Every provider and brain here is a mock transport. No real provider, payment or message is involved.
"""
from __future__ import annotations

from datetime import timedelta

import pytest
from bson import ObjectId

from app import ai_billing, ai_brain, db
from app.ai_usage import EVENTS
from app.config import settings
from app.saas_subscription import AI_USAGE
from tests.test_ai_credit_routes import (  # noqa: F401 - the shared HTTP fixture and helpers
    ADMIN,
    SECRET_KEY,
    _as,
    _balance,
    _operator,
    _proxy,
    _run,
    _workspace,
    env,
)

PLAN_REQUESTS = 5


def _on_plan(env, org, *, used: int = 0, limit: int = PLAN_REQUESTS) -> None:
    """Give the workspace a paid plan with a monthly AI request allowance, `used` of it spent."""
    now = db.utc_now()

    async def update():
        await env["db"].organizations.update_one({"_id": org}, {"$set": {
            "saasSubscription": {"interval": "monthly", "amountPaise": 99900, "paidUntil": now + timedelta(days=20)},
            "saasLimits": {"users": 5, "whatsappAccounts": 1, "aiRequests": limit},
        }})
        if used:
            await env["db"][AI_USAGE].insert_one({"_id": f"{org}:{now:%Y-%m}", "requests": used})

    _run(update())


def _requests_used(env, org) -> int:
    row = _run(env["db"][AI_USAGE].find_one({"_id": f"{org}:{db.utc_now():%Y-%m}"}))
    return int((row or {}).get("requests") or 0)


def _brain_posts(env) -> list:
    return [request for request in env["brain"].requests if request.method == "POST"]


def _summary_call(org):
    return ai_brain._post(f"/v1/conversations/{org}/summary", {"facts": {}, "transcript": []}, organization_id=org)


def _conversation(env, org) -> ObjectId:
    conversation = ObjectId()
    _run(env["db"].conversations.insert_one({"_id": conversation, "organizationId": org}))
    return conversation


@pytest.fixture
def pilot(env, monkeypatch):
    """The pilot configuration: purchases OFF (the default), even with Razorpay keys present."""
    monkeypatch.setattr(settings, "ai_credit_purchases_enabled", False)
    return env


# ---------------------------------------------------------------------------------------------
# Release boundary: purchases off
# ---------------------------------------------------------------------------------------------

def test_purchases_are_off_by_default():
    from app.config import Settings

    assert Settings.model_fields["ai_credit_purchases_enabled"].default is False


def test_no_order_can_be_created_while_purchases_are_off_even_with_razorpay_keys(pilot, monkeypatch):
    org = _workspace(pilot)
    # A pack on sale from before, and live-looking Razorpay settings: still nothing can be bought.
    monkeypatch.setattr(settings, "ai_credit_purchases_enabled", True)
    _operator(pilot, monkeypatch, org)
    current = pilot["client"].get("/api/v1/platform/ai/config").json()["data"]
    assert pilot["client"].put("/api/v1/platform/ai/config", json={
        "expectedRevision": current["revision"],
        "packs": [{"id": "starter", "label": "Starter", "credits": 500, "pricePaise": 49900}]}).status_code == 200
    monkeypatch.setattr(settings, "ai_credit_purchases_enabled", False)

    _as(org, ADMIN)
    response = pilot["client"].post("/api/v1/ai/credits/orders", json={"packId": "starter"})
    assert response.status_code == 403 and response.json()["error"]["code"] == "AI_TOPUP_DISABLED"
    assert _run(pilot["db"]["ai_credit_orders"].count_documents({})) == 0
    assert pilot["razorpay"].created == 0  # Razorpay was never called

    summary = pilot["client"].get("/api/v1/ai/credits").json()["data"]
    assert summary["purchasesEnabled"] is False and summary["topupsAvailable"] is False
    assert summary["packs"] == []


def test_operators_cannot_change_packs_while_purchases_are_off(pilot, monkeypatch):
    org = _workspace(pilot)
    _operator(pilot, monkeypatch, org)
    config = pilot["client"].get("/api/v1/platform/ai/config").json()["data"]
    assert config["purchasesEnabled"] is False
    refused = pilot["client"].put("/api/v1/platform/ai/config", json={
        "expectedRevision": config["revision"],
        "packs": [{"id": "starter", "label": "Starter", "credits": 500, "pricePaise": 49900}]})
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "AI_PURCHASES_DISABLED"
    # The rate card itself can still be saved.
    rates = pilot["client"].put("/api/v1/platform/ai/config", json={
        "expectedRevision": config["revision"], "rates": {"reply_suggestion": 1}})
    assert rates.status_code == 200, rates.text


def test_out_of_credits_points_to_an_own_key_not_to_buying(pilot):
    org = _workspace(pilot, credits=0)
    _as(org, ADMIN)
    conversation = _conversation(pilot, org)
    response = _proxy(pilot, org, conversation)
    assert response.status_code == 402
    message = response.json()["error"]["message"]
    assert "Connect your own API key" in message and "Buy" not in message


def test_a_new_workspace_gets_exactly_100_free_credits_once(pilot):
    org = _workspace(pilot)
    assert _balance(pilot, org) == 100
    grants = _run(pilot["db"][ai_billing.LEDGER].count_documents({"organizationId": org, "type": "welcome_grant"}))
    assert grants == 1
    with pytest.raises(Exception):  # a replayed signup cannot grant again
        _run(ai_billing.create_account_with_welcome_grant(org, database=pilot["db"]))
    assert _balance(pilot, org) == 100


# ---------------------------------------------------------------------------------------------
# Refused before a provider call: no credits, no monthly AI request
# ---------------------------------------------------------------------------------------------

def test_out_of_credits_uses_no_monthly_ai_request(pilot):
    org = _workspace(pilot, credits=0)
    _on_plan(pilot, org)
    with pytest.raises(ai_billing.PausedError) as paused:
        _run(_summary_call(org))
    assert paused.value.code == "AI_CREDITS_EXHAUSTED"
    assert _requests_used(pilot, org) == 0 and not _brain_posts(pilot)


def test_own_key_mode_without_a_key_uses_no_monthly_ai_request(pilot):
    org = _workspace(pilot, credits=40)
    _on_plan(pilot, org)
    _run(ai_billing.set_mode(org, ai_billing.BYOK, database=pilot["db"]))
    with pytest.raises(ai_billing.PausedError) as paused:
        _run(_summary_call(org))
    assert paused.value.code == "AI_KEY_MISSING"
    assert _requests_used(pilot, org) == 0 and not _brain_posts(pilot)
    assert _balance(pilot, org) == 40  # and no credits: there is no fallback to Vistaar's key


def test_rejected_key_on_queued_work_pauses_without_a_provider_call(pilot):
    org = _workspace(pilot, credits=40)
    _on_plan(pilot, org)
    _as(org, ADMIN)
    assert pilot["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200
    # The provider rejected the key after the work was queued.
    _run(pilot["db"]["ai_provider_keys"].update_one({"_id": org}, {"$set": {"status": "invalid"}}))
    with pytest.raises(ai_billing.PausedError) as paused:
        _run(_summary_call(org))
    assert paused.value.code == "AI_KEY_INVALID"
    assert _requests_used(pilot, org) == 0 and not _brain_posts(pilot)
    assert _balance(pilot, org) == 40


def test_brain_that_cannot_route_customer_keys_uses_no_monthly_ai_request(pilot, monkeypatch):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    _as(org, ADMIN)
    assert pilot["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200

    async def no_byok(_base):
        return False

    monkeypatch.setattr(ai_brain, "_brain_supports_byok", no_byok)
    with pytest.raises(ai_billing.PausedError) as paused:
        _run(_summary_call(org))
    assert paused.value.code == "AI_BYOK_UNAVAILABLE"
    assert _requests_used(pilot, org) == 0 and not _brain_posts(pilot)


def test_a_request_that_reaches_the_provider_is_counted_once_and_charged(pilot):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    _run(_summary_call(org))
    assert _requests_used(pilot, org) == 1 and len(_brain_posts(pilot)) == 1
    assert _balance(pilot, org) == 99
    event = _run(pilot["db"][EVENTS].find_one({"organizationId": org}))
    assert event["billingMode"] == "managed" and event["totalTokens"] == 150


def test_plan_allowance_used_up_releases_the_held_credits(pilot):
    org = _workspace(pilot)
    _on_plan(pilot, org, used=PLAN_REQUESTS)
    with pytest.raises(Exception) as refused:
        _run(_summary_call(org))
    assert refused.value.detail["error"]["code"] == "WORKSPACE_AI_LIMIT_REACHED"
    assert _balance(pilot, org) == 100 and not _brain_posts(pilot)
    action = _run(pilot["db"][ai_billing.ACTIONS].find_one({"organizationId": org}))
    assert action["status"] == ai_billing.RELEASED


def test_node_proxy_counts_the_request_only_when_node_asks_and_only_after_billing(pilot):
    org = _workspace(pilot, credits=0)
    _on_plan(pilot, org)
    conversation = _conversation(pilot, org)

    def proxied(count: bool):
        headers = {"X-Service-Key": "synthetic-service-key", "X-AI-Organization": str(org),
                   "X-AI-Action-Key": f"inbound:{ObjectId()}", "X-AI-Trigger": "automation"}
        if count:
            headers["X-AI-Count-Request"] = "1"
        return pilot["client"].post(f"/internal/v1/ai-brain/v1/conversations/{conversation}/lead-message",
                                    json={"text": "Hi"}, headers=headers)

    # Out of credits: refused, nothing counted.
    assert proxied(count=True).status_code == 402
    assert _requests_used(pilot, org) == 0
    # With credits, a Node that leaves counting to crm-api is counted once...
    _run(pilot["db"][ai_billing.ACCOUNTS].update_one({"_id": org}, {"$set": {"free": 10}}))
    assert proxied(count=True).status_code == 200
    assert _requests_used(pilot, org) == 1
    # ...and an older Node that already counted it is not counted a second time.
    assert proxied(count=False).status_code == 200
    assert _requests_used(pilot, org) == 1


def test_draft_a_reply_refused_for_credits_uses_no_monthly_ai_request(pilot, monkeypatch):
    org = _workspace(pilot, credits=0)
    _on_plan(pilot, org)
    conversation = _conversation(pilot, org)
    _run(pilot["db"].conversations.update_one({"_id": conversation}, {"$set": {"status": "open"}}))
    monkeypatch.setattr(settings, "ai_enabled", True, raising=False)
    from app import ai_draft

    async def context(**_kwargs):
        return {"systemPrompt": "Facts", "threadText": "Hi", "contextMessageCount": 1}

    async def visible(**_kwargs):
        return {"_id": conversation, "organizationId": org}

    async def not_limited(**_kwargs):
        return {"limited": False}

    monkeypatch.setattr(ai_draft, "build_reply_draft_context", context)
    monkeypatch.setattr(ai_draft.conversation_access, "load_visible_conversation_for_actor", visible)
    monkeypatch.setattr(ai_draft, "check_ai_draft_rate_limit", not_limited, raising=False)
    with pytest.raises(ai_billing.PausedError) as paused:
        _run(ai_draft.generate_reply_draft_for_actor(organization_id=org, conversation_id=conversation,
                                                     actor={"_id": ObjectId()}, permissions=ADMIN))
    assert paused.value.code == "AI_CREDITS_EXHAUSTED"
    assert _requests_used(pilot, org) == 0


# ---------------------------------------------------------------------------------------------
# Queued work resolves the mode, key and feature locks when it runs
# ---------------------------------------------------------------------------------------------

def test_queued_work_after_a_switch_to_own_key_runs_on_the_key_and_keeps_the_credits(pilot):
    org = _workspace(pilot)
    _as(org, ADMIN)
    assert pilot["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    # Queued under managed credits, switched before it ran.
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200
    _run(_summary_call(org))
    posted = _brain_posts(pilot)[-1]
    assert posted.headers["x-llm-mode"] == "byok" and posted.headers["x-llm-provider"] == "openai"
    assert _balance(pilot, org) == 100  # the free credits are kept
    event = _run(pilot["db"][EVENTS].find_one({"organizationId": org, "feature": "summary"}))
    assert event["billingMode"] == "byok" and event["totalTokens"] == 150  # still counted in analytics


def test_switching_back_to_vistaar_credits_needs_an_explicit_choice(pilot):
    """A rejected own key pauses AI; it never moves the workspace back onto Vistaar's credits."""
    org = _workspace(pilot)
    _as(org, ADMIN)
    assert pilot["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200
    _run(pilot["db"]["ai_provider_keys"].update_one({"_id": org}, {"$set": {"status": "invalid"}}))
    with pytest.raises(ai_billing.PausedError):
        _run(_summary_call(org))
    account = _run(ai_billing.get_account(org, database=pilot["db"]))
    assert account["mode"] == ai_billing.BYOK and _balance(pilot, org) == 100
    # The key cannot be removed while it is the active mode: the switch back is a separate, deliberate step.
    removed = pilot["client"].delete("/api/v1/ai/provider-key")
    assert removed.status_code == 409 and removed.json()["error"]["code"] == "AI_KEY_IN_USE"
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "managed"}).status_code == 200
    _run(pilot["db"]["ai_provider_keys"].update_one({"_id": org}, {"$set": {"status": "active"}}))
    assert pilot["client"].delete("/api/v1/ai/provider-key").status_code == 200


def test_locked_ai_follow_ups_skip_queued_work_before_any_billing(pilot, monkeypatch):
    """A follow-up queued before AI follow-ups were locked does not run, bill or count afterwards."""
    from app import nurture_sweep

    org = _workspace(pilot)
    _on_plan(pilot, org)
    conversation = {"_id": ObjectId(), "organizationId": org}
    followups = []

    async def locked(_org, _key, **_kwargs):
        return False

    class Repo:
        async def find_nurturable_conversations(self, **kwargs):
            return [conversation] if kwargs.get("after_id") is None else []

    async def get_followup(*args, **kwargs):
        followups.append(args)
        return {"message": "hello"}

    monkeypatch.setattr(nurture_sweep, "workspace_feature_enabled", locked)
    service = nurture_sweep.NurtureSweepService(conversation_repo=Repo(), get_followup_fn=get_followup)
    result = _run(service.sweep_once())
    assert result["skipped"] == 1 and followups == []
    assert _requests_used(pilot, org) == 0 and _balance(pilot, org) == 100
    assert _run(pilot["db"][ai_billing.ACTIONS].count_documents({"organizationId": org})) == 0


# ---------------------------------------------------------------------------------------------
# Analytics: customer and operator
# ---------------------------------------------------------------------------------------------

def test_customer_analytics_show_lifetime_month_input_output_credits_and_breakdowns(pilot):
    org = _workspace(pilot)
    _run(_summary_call(org))
    _as(org, ADMIN)
    data = pilot["client"].get("/api/v1/ai/usage?preset=last_7_days").json()["data"]
    assert data["lifetime"]["totalTokens"] == 150 and data["thisMonth"]["totalTokens"] == 150
    totals = data["range"]["totals"]
    assert totals["inputTokens"] == 120 and totals["outputTokens"] == 30 and totals["credits"] == 1
    assert data["range"]["byFeature"][0]["feature"] == "summary"
    assert data["range"]["byProvider"][0]["provider"] == "anthropic"
    assert data["range"]["byModel"][0]["model"] == "claude-haiku"


def test_admin_overview_lists_grants_balances_and_keeps_customer_key_cost_apart(pilot, monkeypatch):
    managed, own_key, idle = _workspace(pilot), _workspace(pilot), _workspace(pilot)
    _run(_summary_call(managed))
    _as(own_key, ADMIN)
    assert pilot["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200
    _run(_summary_call(own_key))
    _operator(pilot, monkeypatch, managed)
    pilot["client"].post("/api/v1/platform/ai/provider-rates", json={
        "provider": "anthropic", "model": "claude-haiku", "currency": "USD", "effectiveFrom": "2020-01-01",
        "inputPerMTok": 1.0, "outputPerMTok": 5.0})
    data = pilot["client"].get("/api/v1/platform/ai/overview").json()["data"]
    rows = {row["organizationId"]: row for row in data["byWorkspace"]}
    assert set(rows) >= {str(managed), str(own_key), str(idle)}  # the idle pilot workspace is listed too
    assert rows[str(managed)]["freeGranted"] == 100 and rows[str(managed)]["balance"] == 99
    assert rows[str(managed)]["managed"]["totalTokens"] == 150 and rows[str(managed)]["customerKey"]["totalTokens"] == 0
    assert rows[str(managed)]["managedCost"]["estimated"] == [{"currency": "USD", "amount": 0.00027}]
    # 150 for the summary plus 11 for the free key test, both on the customer's own key.
    assert rows[str(own_key)]["customerKey"]["totalTokens"] == 161 and rows[str(own_key)]["managed"]["totalTokens"] == 0
    assert rows[str(own_key)]["managedCost"]["estimated"] == [] and rows[str(own_key)]["balance"] == 100
    assert rows[str(idle)]["totalTokens"] == 0 and rows[str(idle)]["balance"] == 100
    # Vistaar's total cost counts only managed traffic.
    assert data["managedCost"]["estimated"] == [{"currency": "USD", "amount": 0.00027}]


def test_admin_ai_screens_are_operator_only(pilot, monkeypatch):
    org = _workspace(pilot)
    _as(org, ADMIN)  # a workspace admin, not a platform operator
    for path in ("/api/v1/platform/ai/overview", "/api/v1/platform/ai/config", f"/api/v1/platform/ai/workspaces/{org}"):
        response = pilot["client"].get(path)
        assert response.status_code == 403 and response.json()["error"]["code"] == "OPERATOR_REQUIRED", path


def test_missing_provider_usage_is_reported_as_unavailable_not_zero(pilot, monkeypatch):
    org = _workspace(pilot)

    def no_usage(request):
        pilot["brain"].requests.append(request)
        import httpx

        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "capabilities": ["byok", "usage"]})
        return httpx.Response(200, json={"headline": "ok"})  # no X-LLM-Usage header at all

    monkeypatch.setattr(pilot["brain"], "handle", no_usage)
    _run(_summary_call(org))
    event = _run(pilot["db"][EVENTS].find_one({"organizationId": org}))
    assert event["usageReported"] is False and event["errorCode"] == "USAGE_MISSING"
    _as(org, ADMIN)
    totals = pilot["client"].get("/api/v1/ai/usage?preset=last_7_days").json()["data"]["range"]["totals"]
    assert totals["usageMissing"] == 1 and totals["totalTokens"] == 0 and totals["requests"] == 1


def test_no_key_prompt_or_reply_reaches_the_ledger_events_or_dashboards(pilot, monkeypatch):
    org = _workspace(pilot)
    _as(org, ADMIN)
    assert pilot["client"].put("/api/v1/ai/provider-key", json={"provider": "openai", "apiKey": SECRET_KEY}).status_code == 200
    _run(_summary_call(org))  # managed; the brain answers "Synthetic reply"
    assert pilot["client"].put("/api/v1/ai/credits/mode", json={"mode": "byok"}).status_code == 200
    _run(ai_brain._post(f"/v1/conversations/{org}/summary",
                        {"facts": {"secret_fact": "PROMPT-CANARY"}, "transcript": ["PROMPT-CANARY"]},
                        organization_id=org))
    stored = repr([
        *_run(pilot["db"][EVENTS].find({}).to_list(None)),
        *_run(pilot["db"][ai_billing.LEDGER].find({}).to_list(None)),
        *_run(pilot["db"][ai_billing.ACTIONS].find({}).to_list(None)),
    ])
    customer = pilot["client"].get("/api/v1/ai/usage?preset=last_7_days").text
    ledger = pilot["client"].get("/api/v1/ai/credits/ledger").text
    summary = pilot["client"].get("/api/v1/ai/credits").text
    _operator(pilot, monkeypatch, org)
    operator = pilot["client"].get("/api/v1/platform/ai/overview").text + \
        pilot["client"].get(f"/api/v1/platform/ai/workspaces/{org}").text
    for blob in (stored, customer, ledger, summary, operator):
        assert SECRET_KEY not in blob and "PROMPT-CANARY" not in blob and "Synthetic reply" not in blob
