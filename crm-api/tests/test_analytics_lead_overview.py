"""
The four lead cards (`leadOverview`) and the all_time / yesterday / this_week presets.

Every expected instant is written out by hand, never derived from `app.date_range`. Where a count
could be right by accident, each group is seeded with a different power of two, so the total says
exactly which groups were counted.

mongomock has no `$lookup` with a sub-pipeline, so the routes that need one run against
`stubbed_lookups`: their range, scope and assembly are real, only those rows are canned.
"""

from datetime import datetime, timedelta, timezone
from itertools import product

import pytest
import pytest_asyncio
from bson import ObjectId
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import db, sales_report
from app.assistant_tools import _resolve_analytics_window
from app.config import settings
from app.date_range import enumerate_local_days, resolve_date_range, workspace_time_zone
from app.main import API_PREFIX
from app.owner_conversation import OWNER_ASSISTANT_KIND
from app.permissions import CONVERSATIONS_READ_ALL
from app.routers import ai_credits
from app.routers import analytics as analytics_router
from tests.test_analytics_routes import ORG, OTHER_ORG, USER, build_app, headers, seed_auth

KOLKATA, NEW_YORK = "Asia/Kolkata", "America/New_York"
COLLEAGUE = ObjectId()
MS = timedelta(milliseconds=1)
NEW_PRESETS = ("all_time", "yesterday", "this_week")
CARDS = ("leads", "qualified", "converted", "openPipeline")
ANALYTICS_PATHS = (
    "/overview", "/trends", "/ai-performance", "/breakdowns", "/reminders", "/attention",
    "/attention.csv",
)


def utc(value: str) -> datetime:
    return datetime.fromisoformat(value).replace(tzinfo=timezone.utc)


def iso(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


# Tuesday 29 December 2026, 11:30 in Kolkata.
NOW = utc("2026-12-29T06:00")

# zone, preset, now, from, to, days
RANGES = [
    (KOLKATA, "today", "2026-12-29T06:00", "2026-12-28T18:30", "2026-12-29T18:30", 1),
    (KOLKATA, "yesterday", "2026-12-29T06:00", "2026-12-27T18:30", "2026-12-28T18:30", 1),
    (KOLKATA, "this_week", "2026-12-29T06:00", "2026-12-27T18:30", "2026-12-29T18:30", 2),
    (KOLKATA, "all_time", "2026-12-29T06:00", "1999-12-31T18:30", "2026-12-29T18:30", 9860),
    # A Monday is a one-day week; a Sunday closes the week that began six days earlier.
    (KOLKATA, "this_week", "2026-12-28T06:00", "2026-12-27T18:30", "2026-12-28T18:30", 1),
    (KOLKATA, "this_week", "2027-01-03T06:00", "2026-12-27T18:30", "2027-01-03T18:30", 7),
    # Tuesday evening in UTC, already 00:30 on Wednesday in Kolkata.
    (KOLKATA, "today", "2026-12-29T19:00", "2026-12-29T18:30", "2026-12-30T18:30", 1),
    (KOLKATA, "yesterday", "2026-12-29T19:00", "2026-12-28T18:30", "2026-12-29T18:30", 1),
    # Sunday evening in UTC, already Monday in Kolkata: a new week.
    (KOLKATA, "this_week", "2026-12-27T19:00", "2026-12-27T18:30", "2026-12-28T18:30", 1),
    # `now` on the stroke of a Kolkata Monday, and 1 ms before it.
    (KOLKATA, "today", "2026-12-27T18:30", "2026-12-27T18:30", "2026-12-28T18:30", 1),
    (KOLKATA, "this_week", "2026-12-27T18:30", "2026-12-27T18:30", "2026-12-28T18:30", 1),
    (KOLKATA, "today", "2026-12-27T18:29:59.999", "2026-12-26T18:30", "2026-12-27T18:30", 1),
    (KOLKATA, "this_week", "2026-12-27T18:29:59.999", "2026-12-20T18:30", "2026-12-27T18:30", 7),
    # Tuesday in UTC, still Monday 22:00 in New York.
    (NEW_YORK, "today", "2026-12-29T03:00", "2026-12-28T05:00", "2026-12-29T05:00", 1),
    (NEW_YORK, "yesterday", "2026-12-29T03:00", "2026-12-27T05:00", "2026-12-28T05:00", 1),
    (NEW_YORK, "this_week", "2026-12-29T03:00", "2026-12-28T05:00", "2026-12-29T05:00", 1),
    # Clocks go back on Sunday 1 November 2026: a 25-hour day.
    (NEW_YORK, "today", "2026-11-01T17:00", "2026-11-01T04:00", "2026-11-02T05:00", 1),
    (NEW_YORK, "this_week", "2026-11-01T17:00", "2026-10-26T04:00", "2026-11-02T05:00", 7),
    (NEW_YORK, "yesterday", "2026-11-02T17:00", "2026-11-01T04:00", "2026-11-02T05:00", 1),
    # Clocks go forward on Sunday 8 March 2026: a 23-hour day.
    (NEW_YORK, "this_week", "2026-03-08T16:00", "2026-03-02T05:00", "2026-03-09T04:00", 7),
    (NEW_YORK, "yesterday", "2026-03-09T12:00", "2026-03-08T05:00", "2026-03-09T04:00", 1),
]


@pytest.fixture
def database(monkeypatch):
    mock = AsyncMongoMockClient()["vistaar_test"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    return mock


@pytest.fixture
def client():
    application = build_app()
    application.include_router(ai_credits.router, prefix=f"{API_PREFIX}/ai")
    return TestClient(application)


@pytest.fixture
def freeze(monkeypatch):
    def at(moment: datetime) -> None:
        monkeypatch.setattr(analytics_router, "_now", lambda: moment)

    at(NOW)
    return at


@pytest_asyncio.fixture
async def admin(database, freeze):
    await seed_auth(database)


@pytest.fixture
def stubbed_lookups(monkeypatch):
    """Canned rows for the pipelines mongomock cannot run. Records (collection, pipeline)."""
    rows: dict[str, list] = {}
    calls: list[tuple] = []

    async def aggregate(collection, pipeline):
        calls.append((collection, pipeline))
        return rows.get(collection, [])

    async def groups(collection, pipeline):
        calls.append((collection.name, pipeline))
        return []

    monkeypatch.setattr(analytics_router, "_aggregate", aggregate)
    monkeypatch.setattr(sales_report, "_groups", groups)
    aggregate.rows, aggregate.calls = rows, calls
    return aggregate


async def seed(database, count: int = 1, **over) -> None:
    lead = {
        "organizationId": ORG, "contactId": ObjectId(), "stage": "new", "status": "open",
        "deletedAt": None, "assignedTo": None, "createdAt": NOW, **over,
    }
    await database.conversations.insert_many([{**lead, "_id": ObjectId()} for _ in range(count)])


async def set_zone(database, zone) -> None:
    await database.organizations.update_one(
        {"_id": ORG}, {"$set": {"businessProfile": {"timezone": zone}}}
    )


def fetch(client, path: str = "/overview", **params) -> dict:
    response = client.get(f"{API_PREFIX}/analytics{path}", params=params, headers=headers())
    assert response.status_code == 200, response.text
    return response.json()["data"]


def cards(client, **params) -> tuple:
    overview = fetch(client, **params)["leadOverview"]
    return tuple(overview[card]["value"] for card in CARDS)


class TestRanges:
    @pytest.mark.parametrize("zone,preset,now,start,end,days", RANGES)
    def test_the_window(self, zone, preset, now, start, end, days):
        got = resolve_date_range(preset=preset, time_zone=zone, now=utc(now))

        assert (got.from_, got.to, got.days) == (utc(start), utc(end), days)
        assert len(enumerate_local_days(got)) == days

    @pytest.mark.parametrize("zone,preset,now,start,end,days", RANGES)
    @pytest.mark.asyncio
    async def test_THE_EDGES_ARE_HALF_OPEN_THROUGH_THE_ROUTE(
        self, client, database, admin, freeze, zone, preset, now, start, end, days
    ):
        freeze(utc(now))
        await set_zone(database, zone)
        edges = (utc(start) - MS, utc(start), utc(end) - MS, utc(end))
        for (power, moment), stage in product(enumerate(edges), ("qualified", "won")):
            await seed(database, 2**power, createdAt=moment, stage=stage)

        data = fetch(client, preset=preset)

        assert data["range"] == {
            "preset": preset, "from": iso(utc(start)), "to": iso(utc(end)), "timeZone": zone,
            "days": days,
        }
        # 2 (first instant) + 4 (last instant); 1 or 8 in the sum means an edge leaked.
        assert [data["leadOverview"][card]["value"] for card in CARDS] == [12, 6, 6, 15]

    @pytest.mark.parametrize(
        "zone",
        [KOLKATA, NEW_YORK, "UTC", "Europe/London", "Australia/Lord_Howe", "Pacific/Apia",
         "America/Santiago", "America/Havana"],
    )
    def test_agrees_with_the_assistant_and_neighbouring_days_tile(self, zone):
        # Every 5 hours over the weeks around each clock change, so every hour and weekday is hit.
        for first in ("2026-03-01", "2026-03-25", "2026-09-01", "2026-10-20", "2026-12-20"):
            for step in range(100):
                now = utc(first) + timedelta(hours=5 * step)
                got = {
                    preset: resolve_date_range(preset=preset, time_zone=zone, now=now)
                    for preset in ("today", "yesterday", "this_week")
                }
                for preset, window in got.items():
                    assert (window.from_, window.to, preset) == _resolve_analytics_window(
                        preset, time_zone=zone, now=now
                    ), now
                assert got["yesterday"].to == got["today"].from_, now
                assert got["this_week"].to == got["today"].to, now


class TestWorkspaceTimeZone:
    # 19:00 UTC on 29 December: the 29th in New York, the 30th in Kolkata and Tokyo. The three
    # leads below fall in "today" for New York only, then Tokyo too, then all three zones.
    @pytest.mark.parametrize(
        "profile,zone,leads",
        [
            ({"timezone": NEW_YORK}, NEW_YORK, 3),
            ({"timezone": KOLKATA}, KOLKATA, 1),
            ("absent", "Asia/Tokyo", 2),
            (None, "Asia/Tokyo", 2),
            ({}, "Asia/Tokyo", 2),
            ({"timezone": ""}, "Asia/Tokyo", 2),
            ({"timezone": None}, "Asia/Tokyo", 2),
            ({"timezone": "Mars/Olympus"}, "Asia/Tokyo", 2),
            ({"timezone": "../etc/passwd"}, "Asia/Tokyo", 2),
            ({"timezone": "America"}, "Asia/Tokyo", 2),
            ({"timezone": 5}, "Asia/Tokyo", 2),
        ],
        ids=str,
    )
    @pytest.mark.asyncio
    async def test_THE_WORKSPACE_ZONE_DECIDES_WHICH_LEADS_COUNT(
        self, client, database, admin, freeze, monkeypatch, profile, zone, leads
    ):
        # Not Kolkata, so falling back to the setting cannot be confused with a hard-coded zone.
        monkeypatch.setattr(settings, "whatsapp_business_timezone", "Asia/Tokyo")
        freeze(utc("2026-12-29T19:00"))
        if profile != "absent":
            await database.organizations.update_one(
                {"_id": ORG}, {"$set": {"businessProfile": profile}}
            )
        for created in ("2026-12-29T06:00", "2026-12-29T16:00", "2026-12-29T18:45"):
            await seed(database, createdAt=utc(created))

        data = fetch(client, preset="today")

        assert data["range"]["timeZone"] == zone
        assert data["leadOverview"]["leads"]["value"] == leads
        assert data["leadOverview"]["openPipeline"]["value"] == 3

    def test_no_organization_falls_back(self):
        assert workspace_time_zone(None) == settings.whatsapp_business_timezone


class TestCards:
    @pytest.mark.parametrize("preset", [None, *NEW_PRESETS])
    @pytest.mark.asyncio
    async def test_AN_EMPTY_WORKSPACE_IS_ZERO_NOT_MISSING(self, client, admin, preset):
        overview = fetch(client, **({"preset": preset} if preset else {}))["leadOverview"]

        assert set(overview) == {"asOf", *CARDS}
        assert overview["asOf"] == iso(NOW)
        for card in CARDS:
            assert set(overview[card]) == {"value", "definition"}
            assert overview[card]["value"] == 0 and type(overview[card]["value"]) is int
            assert overview[card]["definition"].strip()

    @pytest.mark.parametrize(
        "lead,expected",
        [
            ({"stage": "new"}, (1, 0, 0, 1)),
            ({"stage": "qualified"}, (1, 1, 0, 1)),
            ({"stage": "proposal"}, (1, 0, 0, 1)),
            ({"stage": "site-visit"}, (1, 0, 0, 1)),  # a workspace's own stage
            ({"stage": None}, (1, 0, 0, 1)),
            ({"stage": "MISSING"}, (1, 0, 0, 1)),
            ({"stage": "won"}, (1, 0, 1, 0)),
            ({"stage": "lost"}, (1, 0, 0, 0)),
            ({"stage": "closed"}, (1, 0, 0, 0)),
            ({"stage": "new", "status": "closed"}, (1, 0, 0, 0)),
            ({"stage": "qualified", "status": "closed"}, (1, 1, 0, 0)),
            ({"stage": "new", "status": "MISSING"}, (1, 0, 0, 1)),
        ],
        ids=str,
    )
    @pytest.mark.asyncio
    async def test_what_each_stage_counts_as(self, client, database, admin, lead, expected):
        await seed(database, **lead)
        missing = {field: "" for field, value in lead.items() if value == "MISSING"}
        if missing:
            await database.conversations.update_many({}, {"$unset": missing})

        assert cards(client, preset="today") == expected

        # Out of the range, only Open pipeline still sees it.
        await database.conversations.update_many({}, {"$set": {"createdAt": utc("2019-05-01")}})
        assert cards(client, preset="today") == (0, 0, 0, expected[3])
        assert cards(client, preset="all_time") == expected


class TestScope:
    @pytest_asyncio.fixture
    async def leads(self, database, freeze):
        """Mine 1, a colleague's 2, unassigned 4; the hidden ones, all assigned to me, 8 to 32."""
        groups = [
            {"assignedTo": USER}, {"assignedTo": COLLEAGUE}, {"assignedTo": None},
            {"assignedTo": USER, "organizationId": OTHER_ORG},
            {"assignedTo": USER, "deletedAt": NOW},
            {"assignedTo": USER, "kind": OWNER_ASSISTANT_KIND},
        ]
        for (power, group), stage in product(enumerate(groups), ("qualified", "won")):
            await seed(database, 2**power, stage=stage, **group)

    @pytest.mark.parametrize("preset", ["today", "all_time"])
    @pytest.mark.parametrize(
        "user,assigned_to,visible",
        [
            ({"role": "admin"}, None, 7),
            ({"role": "admin"}, USER, 1),
            ({"role": "admin"}, COLLEAGUE, 2),
            ({"role": "staff"}, None, 1),
            ({"role": "staff"}, USER, 1),
            ({"role": "staff", "permissionOverrides": {"allow": [CONVERSATIONS_READ_ALL]}}, None, 7),
        ],
        ids=["admin", "admin-self", "admin-colleague", "staff", "staff-self", "staff-read-all"],
    )
    @pytest.mark.asyncio
    async def test_ALL_FOUR_NUMBERS_ARE_SCOPED(
        self, client, database, leads, user, assigned_to, visible, preset
    ):
        await seed_auth(database, **user)
        params = {"assignedTo": str(assigned_to)} if assigned_to else {}

        assert cards(client, preset=preset, **params) == (2 * visible, visible, visible, visible)

    @pytest.mark.asyncio
    async def test_staff_with_nothing_assigned_see_zeroes(self, client, database, freeze):
        await seed_auth(database, role="staff")
        await seed(database, 3)
        await seed(database, 2, assignedTo=COLLEAGUE)

        assert cards(client, preset="all_time") == (0, 0, 0, 0)

    @pytest.mark.parametrize("path", ANALYTICS_PATHS)
    @pytest.mark.asyncio
    async def test_staff_asking_for_a_colleague_is_403(self, client, database, leads, path):
        await seed_auth(database, role="staff")

        response = client.get(
            f"{API_PREFIX}/analytics{path}",
            params={"assignedTo": str(COLLEAGUE), "preset": "all_time"},
            headers=headers(),
        )

        assert response.status_code == 403
        assert response.json()["error"]["code"] == "ANALYTICS_SCOPE_DENIED"


class TestTrends:
    @pytest.mark.parametrize(
        "preset,conversation_days,message_days,first,length",
        [
            ("all_time", ["2026-12-20", "2026-12-28"], ["2026-12-25"], "2026-12-20", 10),
            ("all_time", ["2026-12-25"], ["2026-12-20"], "2026-12-20", 10),
            ("all_time", ["2026-12-20"], [], "2026-12-20", 10),
            ("all_time", [], ["2026-12-20"], "2026-12-20", 10),
            ("all_time", ["2026-12-29"], [], "2026-12-29", 1),
            ("all_time", [], [], "2026-12-29", 1),
            # Only "all time" is trimmed: a quiet start to any other range is still drawn.
            ("yesterday", [], [], "2026-12-28", 1),
            ("this_week", ["2026-12-29"], [], "2026-12-28", 2),
            ("last_7_days", ["2026-12-29"], [], "2026-12-23", 7),
        ],
    )
    @pytest.mark.asyncio
    async def test_where_the_chart_starts(
        self, client, admin, stubbed_lookups, preset, conversation_days, message_days, first, length
    ):
        stubbed_lookups.rows["conversations"] = [
            {"day": day, "conversationsCreated": 3, "enquiriesConfirmed": 1}
            for day in conversation_days
        ]
        stubbed_lookups.rows["messages"] = [
            {"day": day, "inboundMessages": 5, "outboundMessagesDelivered": 2}
            for day in message_days
        ]

        points = fetch(client, "/trends", preset=preset)["points"]

        start = datetime.fromisoformat(first)
        assert [point["day"] for point in points] == [
            (start + timedelta(days=offset)).strftime("%Y-%m-%d") for offset in range(length)
        ]
        # Zeroes in between, and nothing lost by trimming.
        assert sum(point["conversationsCreated"] for point in points) == 3 * len(conversation_days)
        assert sum(point["inboundMessages"] for point in points) == 5 * len(message_days)


    @pytest.mark.asyncio
    async def test_days_are_cut_in_the_workspace_zone(
        self, client, database, admin, freeze, stubbed_lookups
    ):
        freeze(utc("2026-12-29T03:00"))  # still the 28th in New York
        await set_zone(database, NEW_YORK)

        assert [point["day"] for point in fetch(client, "/trends", preset="all_time")["points"]] == [
            "2026-12-28"
        ]
        assert len(stubbed_lookups.calls) == 2
        for _, pipeline in stubbed_lookups.calls:
            assert f"'timezone': '{NEW_YORK}'" in str(pipeline)


class TestEveryRouteTakesTheNewPresets:
    # /overview takes them against the in-memory database, in TestRanges.
    @pytest.mark.parametrize("preset,start,end", [(row[1], *row[3:5]) for row in RANGES[1:4]])
    @pytest.mark.parametrize("path", [*ANALYTICS_PATHS[1:], "/sales"])
    @pytest.mark.asyncio
    async def test_the_window_reaches_the_query(
        self, client, admin, stubbed_lookups, path, preset, start, end
    ):
        response = client.get(
            f"{API_PREFIX}/analytics{path}", params={"preset": preset}, headers=headers()
        )

        assert response.status_code == 200, response.text
        if path not in ("/sales", "/attention.csv"):
            assert response.json()["data"]["range"]["preset"] == preset
        if path != "/reminders":  # reminders are about now, whatever the range
            first_matches = [pipeline[0]["$match"] for _, pipeline in stubbed_lookups.calls]
            assert {"$gte": utc(start), "$lt": utc(end)} in [
                match.get("createdAt") for match in first_matches
            ]

    @pytest.mark.parametrize("zone,preset,now,start,end,days", RANGES)
    @pytest.mark.asyncio
    async def test_ai_usage_counts_the_workspace_window(
        self, client, database, admin, monkeypatch, zone, preset, now, start, end, days
    ):
        monkeypatch.setattr(db, "utc_now", lambda: utc(now))
        await set_zone(database, zone)
        edges = (utc(start) - MS, utc(start), utc(end) - MS, utc(end))
        await database.ai_usage_events.insert_many([
            {"organizationId": ORG, "createdAt": moment, "status": "ok", "usageReported": True,
             "feature": "summary", "provider": "openai", "model": "m", "inputTokens": 10**power, "totalTokens": 10**power}
            for power, moment in enumerate(edges)
        ])

        response = client.get(
            f"{API_PREFIX}/ai/usage", params={"preset": preset}, headers=headers()
        )

        assert response.status_code == 200, response.text
        window = response.json()["data"]["range"]
        assert (window["from"], window["to"]) == (iso(utc(start)), iso(utc(end)))
        assert window["totals"]["totalTokens"] == 110

    @pytest.mark.parametrize("path", ["/analytics/overview", "/ai/usage"])
    @pytest.mark.asyncio
    async def test_an_unknown_preset_is_still_400(self, client, admin, path):
        response = client.get(
            f"{API_PREFIX}{path}", params={"preset": "last_fortnight"}, headers=headers()
        )

        assert response.status_code == 400


def test_ai_usage_this_month_starts_in_the_same_timezone_as_the_range():
    from app.ai_usage_analytics import month_start

    now = datetime(2026, 12, 29, 9, tzinfo=timezone.utc)
    assert month_start(now, "America/New_York") == datetime(2026, 12, 1, 5, tzinfo=timezone.utc)
    assert month_start(now, "Asia/Kolkata") == datetime(2026, 11, 30, 18, 30, tzinfo=timezone.utc)
