"""Authenticated venue calendar and private-by-link customer quote pages."""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from bson import ObjectId
from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app import db, venue_bookings as bookings
from app.deps import AuthContext, require_permission, require_feature
from app.domain.money import Money
from app.permissions import CONVERSATIONS_READ_ALL, INVOICES_MANAGE, INVOICES_READ, SETTINGS_MANAGE
from app.routers.website_enquiries import public_headers, public_limit
from app.saas import error

router = APIRouter()
public_router = APIRouter()
_read = require_permission(CONVERSATIONS_READ_ALL, INVOICES_READ)
_manage = require_permission(CONVERSATIONS_READ_ALL, INVOICES_MANAGE)
_settings = require_permission(SETTINGS_MANAGE)
Id = Annotated[str, Field(pattern=r"^[0-9a-fA-F]{24}$")]
PathId = Annotated[str, Path(pattern=r"^[0-9a-fA-F]{24}$")]


class Hall(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=2, max_length=80)


class Hold(BaseModel):
    model_config = ConfigDict(extra="forbid")
    hallId: Id
    conversationId: Id
    start: datetime
    end: datetime
    holdHours: int = Field(default=24, ge=1, le=168, strict=True)
    requestId: UUID


class Quote(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    invoiceId: Id
    title: str = Field(min_length=2, max_length=120)
    details: str = Field(min_length=1, max_length=4000)
    terms: str = Field(default="", max_length=2500)
    total: str = Field(pattern=r"^[0-9]{1,9}(\.[0-9]{1,2})?$")


class QuoteToken(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


@router.get("", dependencies=[Depends(require_feature("venue_bookings"))])
async def calendar(response: Response, day: date | None = None, days: int = Query(default=7, ge=1, le=31),
                   hall: str | None = Query(default=None, pattern=r"^[0-9a-fA-F]{24}$"),
                   skip: int = Query(default=0, ge=0), auth: AuthContext = Depends(_read)):
    response.headers["Cache-Control"] = "no-store"
    zone = bookings.zone_for(auth.organization)
    today = db.utc_now().astimezone(zone).date()
    start, end = bookings.event_window(day or today, days, zone)
    database = db.get_database()
    scope = {"organizationId": auth.organization_id}
    halls = [bookings.hall_data(row) async for row in database.venue_halls.find(scope).sort("normalizedName", 1)]
    query = {**scope, "startAt": {"$lt": end}, "endAt": {"$gt": start}}
    if hall:
        query["hallId"] = ObjectId(hall)
    rows = await database.venue_bookings.find(query).sort([("startAt", 1), ("_id", 1)]).skip(skip).limit(51).to_list(length=51)
    return {"data": {"halls": halls, "bookings": [await bookings.booking_data(row) for row in rows[:50]],
                     "hasMore": len(rows) > 50, "startDate": day or today, "timeZone": str(zone),
                     "today": today}}


@router.post("/halls", status_code=201, dependencies=[Depends(require_feature("venue_bookings"))])
async def create_hall(body: Hall, auth: AuthContext = Depends(_settings)):
    return {"data": await bookings.create_hall(auth.organization_id, body.name)}


@router.post("/holds", status_code=201, dependencies=[Depends(require_feature("venue_bookings"))])
async def create_hold(body: Hold, auth: AuthContext = Depends(_manage)):
    zone = bookings.zone_for(auth.organization)
    row = await bookings.create_hold(
        auth, hall_id=ObjectId(body.hallId), conversation_id=ObjectId(body.conversationId),
        start=bookings.local_time(body.start, zone), end=bookings.local_time(body.end, zone),
        hours=body.holdHours, request_id=str(body.requestId))
    return {"data": await bookings.booking_data(row)}


@router.post("/holds/{booking_id}/quote", status_code=201, dependencies=[Depends(require_feature("venue_bookings")), Depends(require_feature("quotes"))])
async def publish_quote(booking_id: PathId, body: Quote, auth: AuthContext = Depends(_manage)):
    row = await bookings.issue_quote(
        auth, ObjectId(booking_id), invoice_id=ObjectId(body.invoiceId), title=body.title,
        details=body.details, terms=body.terms, total=Money.from_rupees(body.total).paise)
    return {"data": await bookings.booking_data(row)}


@router.get("/holds/{booking_id}/deposit-invoices", dependencies=[Depends(require_feature("venue_bookings")), Depends(require_feature("quotes"))])
async def deposit_invoices(booking_id: PathId, auth: AuthContext = Depends(_manage)):
    database = db.get_database()
    scope = {"organizationId": auth.organization_id}
    booking = await database.venue_bookings.find_one({**scope, "_id": ObjectId(booking_id)})
    if not booking:
        raise error(404, "BOOKING_NOT_FOUND", "Booking not found.")
    rows = await database.invoices.find(
        {**scope, "conversationId": booking["conversationId"], "contactId": booking["contactId"],
         "status": {"$in": list(bookings.ISSUED)}, "deletedAt": None, "recurringTemplateId": None},
        {"invoiceNumber": 1, "totalPaise": 1, "status": 1},
    ).sort([("createdAt", -1), ("_id", -1)]).limit(100).to_list(length=100)
    used = await database.venue_bookings.distinct(
        "quote.invoiceId", {**scope, "quote.invoiceId": {"$in": [row["_id"] for row in rows]}})
    return {"data": [{**{key: row.get(key) for key in ("invoiceNumber", "totalPaise", "status")},
                      "id": str(row["_id"])} for row in rows if row["_id"] not in used]}


@router.post("/holds/{booking_id}/{action}", dependencies=[Depends(require_feature("venue_bookings"))])
async def change_hold(booking_id: PathId, action: Literal["confirm", "release"],
                      auth: AuthContext = Depends(_manage)):
    row = await bookings.change_booking(auth, ObjectId(booking_id), action)
    return {"data": await bookings.booking_data(row)}


@public_router.post("/{action}")
async def use_quote(action: Literal["view", "accept", "checkout"], body: QuoteToken,
                    request: Request, response: Response):
    public_headers(response)
    await public_limit(request, "quote-" + action, maximum=120 if action == "view" else 30, ttl=60)
    return {"data": await bookings.customer_action(body.token, action)}
