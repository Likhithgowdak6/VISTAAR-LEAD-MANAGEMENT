"""
The feature-access decision: plan defaults, workspace overrides, dependencies, user overrides.

The rule every test here circles: A WORKSPACE LOCK ALWAYS WINS. No user override, dependency or
legacy fallback may hand a person a feature their workspace does not have.
"""

import asyncio

import pytest
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import db
from app.features import (
    CATALOG,
    CORE_FEATURES,
    DEFAULT_PLANS,
    FEATURE_KEYS,
    FEATURES_BY_KEY,
    REASON_DEPENDENCY,
    REASON_LEGACY,
    REASON_NOT_IN_PLAN,
    REASON_PLAN,
    REASON_USER_DENY,
    REASON_USER_PERMIT,
    REASON_WORKSPACE_LOCK,
    REASON_WORKSPACE_UNLOCK,
    default_plan_documents,
    enabled_keys,
    resolve_user,
    resolve_workspace,
    workspace_feature_enabled,
)

PLANS = {plan["key"]: plan for plan in default_plan_documents()}


def org(plan="basic", **overrides):
    return {"_id": ObjectId(), "saasPlan": plan, "featureOverrides": overrides}


class TestCatalog:
    def test_keys_are_unique_and_stable_snake_case(self):
        assert len(FEATURE_KEYS) == len(set(FEATURE_KEYS))
        assert all(key.replace("_", "").isalpha() and key == key.lower() for key in FEATURE_KEYS)

    def test_every_dependency_is_a_known_feature(self):
        for feature in CATALOG["features"]:
            assert set(feature["requires"]) <= set(FEATURE_KEYS), feature["key"]

    def test_plans_nest_basic_inside_mid_inside_max(self):
        basic, mid, max_ = (set(PLANS[k]["features"]) for k in ("basic", "mid", "max"))
        assert basic < mid < max_
        assert max_ == set(FEATURE_KEYS), "Max is every customer feature"

    def test_each_plan_contains_the_parents_of_its_features(self):
        # A default plan that listed Quotes without Billing would advertise a feature its own
        # customers could never use.
        for plan in DEFAULT_PLANS:
            included = set(plan["features"])
            for key in included:
                assert set(FEATURES_BY_KEY[key]["requires"]) <= included, (plan["key"], key)

    def test_brief_assignments(self):
        assert set(PLANS["basic"]["features"]) == {"leads", "whatsapp", "team", "ai_knowledge", "templates", "reminders"}
        assert {"instagram", "ai_followups", "website_enquiries", "venue_bookings", "quotes", "sales_reports"} <= set(PLANS["mid"]["features"])
        assert {"conversions_api", "recurring_invoices", "full_reporting"}.isdisjoint(PLANS["mid"]["features"])

    def test_limits_grow_with_the_plan(self):
        for limit in ("users", "whatsappAccounts", "aiRequests"):
            assert PLANS["basic"]["limits"][limit] < PLANS["mid"]["limits"][limit] < PLANS["max"]["limits"][limit]


class TestWorkspaceDecision:
    def test_plan_defaults(self):
        decision = resolve_workspace(org("basic"), PLANS["basic"])
        assert decision["whatsapp"] == {"enabled": True, "reason": REASON_PLAN, "inherited": True, "override": "inherit"}
        assert decision["instagram"]["enabled"] is False
        assert decision["instagram"]["reason"] == REASON_NOT_IN_PLAN

    @pytest.mark.parametrize("plan", [None, "beta", "legacy", "starter", "growth", "scale", "enterprise"])
    def test_off_catalog_plans_keep_everything_until_migrated(self, plan):
        decision = resolve_workspace({"_id": ObjectId(), "saasPlan": plan}, None)
        assert enabled_keys(decision) == list(FEATURE_KEYS)
        assert decision["conversions_api"]["reason"] == REASON_LEGACY

    def test_overrides_still_apply_to_legacy_workspaces(self):
        decision = resolve_workspace({"saasPlan": "beta", "featureOverrides": {"instagram": "lock"}}, None)
        assert decision["instagram"]["enabled"] is False

    def test_unlock_grants_a_feature_outside_the_plan(self):
        decision = resolve_workspace(org("basic", instagram="unlock"), PLANS["basic"])
        assert decision["instagram"]["enabled"] is True
        assert decision["instagram"]["reason"] == REASON_WORKSPACE_UNLOCK
        assert decision["instagram"]["inherited"] is False

    def test_lock_removes_a_feature_the_plan_includes(self):
        decision = resolve_workspace(org("max", instagram="lock"), PLANS["max"])
        assert decision["instagram"]["enabled"] is False
        assert decision["instagram"]["reason"] == REASON_WORKSPACE_LOCK
        assert decision["instagram"]["inherited"] is True

    def test_locking_a_parent_switches_off_its_dependents(self):
        decision = resolve_workspace(org("max", billing="lock"), PLANS["max"])
        assert decision["quotes"]["enabled"] is False
        assert decision["quotes"]["reason"] == REASON_DEPENDENCY
        assert decision["quotes"]["parent"] == "billing"
        assert decision["recurring_invoices"]["reason"] == REASON_DEPENDENCY
        # A sibling that does not need billing is untouched.
        assert decision["venue_bookings"]["enabled"] is True

    def test_unlocking_a_child_does_not_smuggle_in_its_parent(self):
        decision = resolve_workspace(org("basic", quotes="unlock"), PLANS["basic"])
        assert decision["quotes"]["enabled"] is False
        assert decision["billing"]["enabled"] is False

    def test_dependency_chains_resolve_to_a_fixed_point(self):
        decision = resolve_workspace(org("max", sales_reports="lock"), PLANS["max"])
        assert decision["full_reporting"]["enabled"] is False

    def test_core_features_cannot_be_locked(self):
        decision = resolve_workspace(org("basic", leads="lock"), PLANS["basic"])
        assert decision["leads"]["enabled"] is True
        assert "leads" in CORE_FEATURES

    @pytest.mark.parametrize("bad", [{"nope": "unlock"}, {"instagram": "grant"}, {"instagram": 1}, "lock", None])
    def test_malformed_overrides_never_widen_access(self, bad):
        decision = resolve_workspace({"saasPlan": "basic", "featureOverrides": bad}, PLANS["basic"])
        assert decision["instagram"]["enabled"] is False


class TestUserDecision:
    def test_inherit_follows_the_workspace(self):
        workspace = resolve_workspace(org("mid"), PLANS["mid"])
        assert resolve_user(workspace, {})["instagram"]["enabled"] is True

    def test_deny_hides_a_feature_for_one_person(self):
        workspace = resolve_workspace(org("mid"), PLANS["mid"])
        row = resolve_user(workspace, {"featureOverrides": {"ai_knowledge": "deny"}})["ai_knowledge"]
        assert row["enabled"] is False and row["reason"] == REASON_USER_DENY
        assert row["workspaceEnabled"] is True

    def test_permit_cannot_bypass_a_workspace_lock(self):
        workspace = resolve_workspace(org("max", instagram="lock"), PLANS["max"])
        row = resolve_user(workspace, {"featureOverrides": {"instagram": "permit"}})["instagram"]
        assert row["enabled"] is False
        assert row["reason"] == REASON_WORKSPACE_LOCK

    def test_permit_cannot_grant_a_feature_outside_the_plan(self):
        workspace = resolve_workspace(org("basic"), PLANS["basic"])
        assert resolve_user(workspace, {"featureOverrides": {"conversions_api": "permit"}})["conversions_api"]["enabled"] is False

    def test_permit_is_recorded_as_the_reason_when_entitled(self):
        workspace = resolve_workspace(org("mid"), PLANS["mid"])
        assert resolve_user(workspace, {"featureOverrides": {"instagram": "permit"}})["instagram"]["reason"] == REASON_USER_PERMIT

    def test_a_user_cannot_be_denied_a_core_feature(self):
        workspace = resolve_workspace(org("basic"), PLANS["basic"])
        assert resolve_user(workspace, {"featureOverrides": {"leads": "deny"}})["leads"]["enabled"] is True


class TestBackgroundCheck:
    """What a job asks at execution time - re-reading the workspace, never trusting a queue."""

    @pytest.fixture
    def database(self, monkeypatch):
        database = AsyncMongoMockClient().features_test
        monkeypatch.setattr(db, "get_database", lambda: database)
        return database

    def test_a_lock_applied_after_queueing_is_seen_by_the_job(self, database):
        org_id = ObjectId()
        asyncio.run(database.organizations.insert_one({"_id": org_id, "saasPlan": "max"}))
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram")) is True
        asyncio.run(database.organizations.update_one({"_id": org_id}, {"$set": {"featureOverrides": {"instagram": "lock"}}}))
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram")) is False

    def test_an_edited_plan_is_read_from_storage(self, database):
        org_id = ObjectId()
        asyncio.run(database.organizations.insert_one({"_id": org_id, "saasPlan": "mid"}))
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram")) is True
        mid = {**PLANS["mid"], "features": [k for k in PLANS["mid"]["features"] if k != "instagram"]}
        asyncio.run(database.saas_plans.insert_one(mid))
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram")) is False

    def test_a_user_deny_is_honoured_when_the_job_acts_for_that_user(self, database):
        org_id, user_id = ObjectId(), ObjectId()
        asyncio.run(database.organizations.insert_one({"_id": org_id, "saasPlan": "max"}))
        asyncio.run(database.users.insert_one({"_id": user_id, "featureOverrides": {"instagram": "deny"}}))
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram", user_id=user_id)) is False
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram")) is True

    @pytest.mark.parametrize("org_id", [None, "not-an-id", ObjectId()])
    def test_an_unknown_workspace_is_treated_as_locked(self, database, org_id):
        assert asyncio.run(workspace_feature_enabled(org_id, "instagram")) is False
