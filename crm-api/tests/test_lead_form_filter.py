"""The Leads "Lead form" filter, through the real routes against an in-memory database."""

from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient
import pytest
import pytest_asyncio

from app import db
from app.deps import AuthContext
from app.main import app
from app.permissions import CONVERSATIONS_READ_ALL, CONVERSATIONS_READ_ASSIGNED
from app.routers import conversations as conv_router

ORG, OTHER_ORG, STAFF, ADMIN = (ObjectId() for _ in range(4))
MYSURU, BENGALURU = ObjectId(), ObjectId()
NOW = datetime(2026, 12, 29, tzinfo=timezone.utc)
FORMS = "/api/v1/conversations/meta/lead-forms"


def sign_in(permission, user=ADMIN, org=ORG, instagram=True):
    class Auth(AuthContext):
        async def feature_decision(self):
            return {"instagram": {"enabled": instagram, "reason": "plan"}}

    app.dependency_overrides[conv_router._require_read] = lambda: Auth(
        user={"_id": user, "organizationId": org, "role": "staff"},
        organization={"_id": org, "status": "active"}, session={}, permissions=frozenset([permission]))


@pytest_asyncio.fixture
async def database(monkeypatch):
    database = AsyncMongoMockClient()["lead_forms"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    await database.leadsources.insert_many([
        {"_id": MYSURU, "organizationId": ORG, "meta": {"pageId": "1", "pageName": "Studio Mysuru", "formId": None}},
        {"_id": BENGALURU, "organizationId": ORG, "meta": {"pageId": "2", "pageName": "Studio Bengaluru", "formId": "B"}},
    ])
    sign_in(CONVERSATIONS_READ_ALL)
    yield database
    app.dependency_overrides.clear()


@pytest.fixture
def client():
    return TestClient(app)


async def lead(database, *forms, org=ORG, at=0, **fields):
    """One lead with a submission per (form ID, form name, source)."""
    cid = ObjectId()
    await database.conversations.insert_one({
        "_id": cid, "organizationId": org, "displayName": "Lead", "stage": "new", "tags": [],
        "deletedAt": None, "updatedAt": NOW - timedelta(minutes=at), "createdAt": NOW, **fields})
    for form_id, name, source in forms:
        await database.leadsubmissions.insert_one({
            "organizationId": org, "conversationId": cid, "leadSourceId": source, "externalId": str(ObjectId()),
            "formId": form_id, "formName": name, "status": "imported", "createdAt": NOW - timedelta(minutes=at)})
    return str(cid)


def rows(client, **params):
    response = client.get("/api/v1/conversations", params={"kind": "lead", "limit": 100, **params})
    assert response.status_code == 200, response.text
    return [row["id"] for row in response.json()["data"]]


def forms(client, **params):
    response = client.get(FORMS, params={"kind": "lead", **params})
    assert response.status_code == 200, response.text
    return {row["formId"]: row for row in response.json()["data"]}


A, B, C = ("A", "Wedding", MYSURU), ("B", "Wedding", BENGALURU), ("C", None, MYSURU)


@pytest.mark.asyncio
async def test_same_named_forms_stay_apart_and_an_id_only_form_has_a_label(database, client):
    a, b, c = await lead(database, A), await lead(database, B), await lead(database, C)
    old = await lead(database)
    website = await lead(database, (None, "Website enquiry", None))

    assert {k: v["label"] for k, v in forms(client).items()} == {
        "A": "Wedding (Studio Mysuru)", "B": "Wedding (Studio Bengaluru)", "C": "Form C"}
    assert (rows(client, metaFormId="A"), rows(client, metaFormId="B"), rows(client, metaFormId="C")) == ([a], [b], [c])
    # Omitted or cleared, the list is what it always was, including leads with no form recorded.
    assert set(rows(client)) == set(rows(client, metaFormId="")) == {a, b, c, old, website}
    assert rows(client, metaFormId="unknown") == []


@pytest.mark.asyncio
async def test_counts_match_the_whole_list_across_pages(database, client):
    expected = {await lead(database, A, at=i) for i in range(7)}
    await lead(database, B)
    pages = [rows(client, metaFormId="A", limit=3, skip=skip) for skip in (0, 3, 6)]
    assert [len(page) for page in pages] == [3, 3, 1]
    assert {row for page in pages for row in page} == expected
    assert forms(client)["A"]["count"] == 7


@pytest.mark.asyncio
async def test_a_lead_is_counted_once_per_form(database, client):
    both = await lead(database, A, A, B)
    assert {k: v["count"] for k, v in forms(client).items()} == {"A": 1, "B": 1}
    assert rows(client, metaFormId="A") == rows(client, metaFormId="B") == [both]


@pytest.mark.asyncio
async def test_other_filters_combine_with_the_form_and_its_counts(database, client):
    match = await lead(database, A, displayName="Priya Nair", stage="qualified")
    await lead(database, A, displayName="Priya Rao")
    await lead(database, A, stage="qualified")
    await lead(database, B, displayName="Priya", stage="qualified")
    await lead(database, A, displayName="Priya", stage="qualified", channel="instagram")
    query = {"search": "priya", "stage": "qualified", "channel": "whatsapp"}
    assert rows(client, metaFormId="A", **query) == [match]
    assert {k: v["count"] for k, v in forms(client, **query).items()} == {"A": 1, "B": 1}
    for derived in ({"enquiryClass": "needs_review"}, {"aiStatus": "needs_review"}, {"needsAttention": "true"}):
        assert forms(client, **derived).get("A", {"count": 0})["count"] == len(rows(client, metaFormId="A", **derived))


@pytest.mark.asyncio
async def test_staff_see_only_forms_behind_their_own_leads(database, client):
    mine = await lead(database, A, assignedTo=STAFF)
    await lead(database, A)
    await lead(database, B, assignedTo=ADMIN)
    await lead(database, ("S", "Secret", MYSURU))
    sign_in(CONVERSATIONS_READ_ASSIGNED, user=STAFF)
    # The other "Wedding" form is not even hinted at by a disambiguated label.
    assert forms(client) == {"A": {"formId": "A", "formName": "Wedding", "pageName": "Studio Mysuru", "label": "Wedding", "count": 1}}
    assert rows(client, metaFormId="A") == [mine]
    assert rows(client, metaFormId="S") == []


@pytest.mark.asyncio
async def test_deleted_leads_and_other_workspaces_are_left_out(database, client):
    await lead(database, A, deletedAt=NOW)
    await lead(database, A, org=OTHER_ORG)
    await lead(database, A, kind="owner_assistant")
    assert forms(client) == {} and rows(client, metaFormId="A") == []


@pytest.mark.asyncio
async def test_locked_instagram_is_hidden_from_counts_too(database, client):
    await lead(database, A, channel="instagram")
    sign_in(CONVERSATIONS_READ_ALL, instagram=False)
    assert forms(client) == {} and rows(client, metaFormId="A") == []
    assert client.get(FORMS, params={"channel": "instagram"}).status_code == 403


@pytest.mark.asyncio
async def test_a_renamed_form_shows_its_newest_name(database, client):
    await lead(database, ("A", "Old name", MYSURU), at=60)
    await lead(database, ("A", "New name", MYSURU))
    assert forms(client)["A"]["label"] == "New name" and forms(client)["A"]["count"] == 2


@pytest.mark.asyncio
async def test_a_missing_name_comes_only_from_that_forms_own_source(database, client):
    await database.leadsources.update_one({"_id": BENGALURU}, {"$set": {"meta.formName": "Portraits"}})
    await lead(database, ("B", None, BENGALURU))
    await lead(database, ("Z", None, BENGALURU))
    assert {k: v["label"] for k, v in forms(client).items()} == {"B": "Portraits", "Z": "Form Z"}


@pytest.mark.asyncio
async def test_same_name_on_the_same_page_falls_back_to_the_id(database, client):
    await lead(database, A)
    await lead(database, ("D", "wedding", MYSURU))
    assert {row["label"] for row in forms(client).values()} == {"Wedding (Studio Mysuru) · A", "wedding (Studio Mysuru) · D"}


def test_the_forms_route_needs_a_signed_in_user(client):
    app.dependency_overrides.clear()
    assert client.get(FORMS).status_code == 401
