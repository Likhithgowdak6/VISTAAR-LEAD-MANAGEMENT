from unittest.mock import AsyncMock

import pytest
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import capi_oauth, db

DATASET = "1234567890123"


@pytest.mark.asyncio
async def test_choose_dataset_keeps_delivery_paused(monkeypatch):
    database = AsyncMongoMockClient()["capi-oauth"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    org_id, user_id, attempt_id = ObjectId(), ObjectId(), ObjectId()
    await database.organizations.insert_one({"_id": org_id})
    attempt = {"_id": attempt_id, "organizationId": org_id, "userId": user_id,
               "expiresAt": db.utc_now() + capi_oauth.KEEP_FOR, "status": "ready",
               "datasets": [{"id": DATASET, "name": "Studio Ads"}]}
    monkeypatch.setattr(capi_oauth, "decrypt_string", lambda *_: "a" * 25)
    attempt["encryptedToken"] = {"fixture": True}
    await database[capi_oauth.COLLECTION].insert_one(attempt)

    visible = await capi_oauth.read_attempt(str(attempt_id), org_id, user_id)
    assert visible == {"status": "ready", "datasets": attempt["datasets"]}
    organization = await capi_oauth.select_dataset(str(attempt_id), org_id, user_id, DATASET)
    assert organization["capi"]["datasetName"] == "Studio Ads"
    assert organization["capi"]["credentialSource"] == "meta"
    assert not organization["capi"]["enabled"]
    assert not await database[capi_oauth.COLLECTION].find_one({"_id": attempt_id})


@pytest.mark.asyncio
async def test_discover_merges_and_deduplicates_granted_datasets(monkeypatch):
    graph = AsyncMock(side_effect=[
        {"access_token": "a" * 25}, {"client_business_id": "42"},
        {"data": [{"id": DATASET, "name": "Studio Ads"}],
         "paging": {"next": "present", "cursors": {"after": "next-page"}}},
        {"data": []},
        {"data": [{"id": DATASET, "name": "Studio Ads"}, {"id": "2345678901234", "name": "Shared"}]},
    ])
    monkeypatch.setattr(capi_oauth, "_graph", graph)
    _, business, datasets = await capi_oauth.discover("fixture-code")
    assert business == "42"
    assert [row["name"] for row in datasets] == ["Shared", "Studio Ads"]
    assert graph.await_args_list[3].kwargs["after"] == "next-page"



@pytest.mark.asyncio
async def test_authorization_returns_dataset_candidates(monkeypatch):
    from urllib.parse import parse_qs, urlsplit

    database = AsyncMongoMockClient()["capi-callback"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(capi_oauth.settings, "meta_app_id", "1234567")
    monkeypatch.setattr(capi_oauth.settings, "meta_app_secret", "test-secret")
    monkeypatch.setattr(capi_oauth.settings, "capi_meta_config_id", "9876543")
    monkeypatch.setattr(capi_oauth.settings, "capi_meta_redirect_uri",
                        "https://crm.test" + capi_oauth.CALLBACK_PATH)
    org_id, user_id = ObjectId(), ObjectId()
    candidates = [{"id": DATASET, "name": "Studio Ads"}]
    monkeypatch.setattr(capi_oauth, "discover", AsyncMock(return_value=("a" * 25, "42", candidates)))

    url, browser = await capi_oauth.start(org_id, user_id)
    query = parse_qs(urlsplit(url).query)
    assert query["config_id"] == ["9876543"]
    assert query["response_type"] == ["code"]
    attempt_id = await capi_oauth.complete_callback(query["state"][0], browser, "example")
    assert capi_oauth.return_url(attempt_id).startswith("https://crm.test/?capiConnect=")
    assert await capi_oauth.read_attempt(str(attempt_id), org_id, user_id) == {
        "status": "ready", "datasets": candidates,
    }
