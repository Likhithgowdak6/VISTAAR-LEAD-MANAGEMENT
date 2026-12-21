"""VoiceLink media endpoint for outbound payment calls."""

import asyncio
import hashlib
import json
import logging
import re

from bson import ObjectId
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError
from redis.exceptions import RedisError

from app import cache, db
from app.config import settings
from app.payment_recovery_calls import contact_call_number, media_destination_hash, payment_call_context

from app.payment_call_test import test_ticket_keys
from app.payment_call_voice import run_call, voice_ready

router = APIRouter()
logger = logging.getLogger(__name__)


async def _consume_ticket(ticket, *, database, workspace_id, now):
    if not isinstance(ticket, str) or not re.fullmatch(r"[0-9a-f]{24}\.[A-Za-z0-9_-]{43}", ticket):
        return None
    invoice_id, token = ticket.split(".")
    return await database.invoices.find_one_and_update({
        "_id": ObjectId(invoice_id), "organizationId": workspace_id,
        "paymentCall.mediaTokenHash": hashlib.sha256(token.encode()).hexdigest(),
        "paymentCall.mediaExpiresAt": {"$gt": now},
    }, {"$unset": {"paymentCall.mediaTokenHash": "", "paymentCall.mediaDestinationHash": ""}},
        return_document=ReturnDocument.BEFORE)


def _media_format(start):
    media = start.get("media_format") or {}
    if not isinstance(media, dict) or str(media.get("sample_rate")) != "8000":
        return None
    return {"alaw": "audio/pcma", "pcma": "audio/pcma", "ulaw": "audio/pcmu", "mulaw": "audio/pcmu",
            "pcmu": "audio/pcmu"}.get(str(media.get("encoding", "")).lower().removeprefix("audio/"))


@router.websocket("/media")
async def payment_recovery_media(phone: WebSocket):
    recovery_enabled = settings.payment_recovery_calls_enabled and ObjectId.is_valid(settings.payment_recovery_workspace_id)
    if not ((recovery_enabled or settings.payment_recovery_test_calls_enabled) and voice_ready()):
        await phone.close(code=1008)
        return
    await phone.accept()
    try:
        async with asyncio.timeout(5):
            frame = await phone.receive_json()
            if isinstance(frame, dict) and frame.get("event") == "connected":
                frame = await phone.receive_json()
        start = frame.get("start") if isinstance(frame, dict) and frame.get("event") == "start" else None
        if not isinstance(start, dict):
            await phone.close(code=1008)
            return
        parameters = start.get("custom_parameters") or {}
        if isinstance(parameters, str):
            parameters = json.loads(parameters)
        stream_id = frame.get("stream_sid") or start.get("stream_sid") or start.get("streamSid")
        audio_format = _media_format(start)
        if not (isinstance(parameters, dict) and isinstance(stream_id, str) and stream_id and audio_format):
            await phone.close(code=1008)
            return
        ticket = parameters.get("vistaar_ticket")
        test_keys = test_ticket_keys(ticket)
        if test_keys:
            if not settings.payment_recovery_test_calls_enabled:
                await phone.close(code=1008)
                return
            claim, status = test_keys
            redis = cache.get_client()
            if not await redis.getdel(claim):
                await phone.close(code=1008)
                return
            await redis.set(status, "media_connected", ex=300)
            async with asyncio.timeout(65):
                await run_call(phone, stream_id=stream_id, audio_format=audio_format, business="Aiware Os", test=True)
            await phone.close()
            return
        if not recovery_enabled:
            await phone.close(code=1008)
            return
        database = db.get_database()
        now = db.utc_now()
        workspace_id = ObjectId(settings.payment_recovery_workspace_id)
        invoice = await _consume_ticket(ticket, database=database,
                                        workspace_id=workspace_id, now=now)
        context = await payment_call_context(database, invoice, now) if invoice else None
        if not context:
            await phone.close(code=1008)
            return
        workspace, contact = context
        number = contact_call_number(contact)
        if not number or media_destination_hash(ticket.split(".")[1], number) != invoice["paymentCall"].get("mediaDestinationHash"):
            await phone.close(code=1008)
            return

        async def opt_out():
            result = await database.contacts.update_one({"_id": contact["_id"], "organizationId": workspace_id},
                {"$set": {"paymentRecoveryCallsOptedOutAt": db.utc_now()}})
            return bool(result.matched_count)

        async with asyncio.timeout(65):
            await run_call(phone, stream_id=stream_id, audio_format=audio_format,
                           business=str(workspace.get("name") or "your service provider")[:100], opt_out=opt_out)
    except WebSocketDisconnect:
        return
    except (TimeoutError, OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError, PyMongoError, RedisError) as exc:
        logger.info("Payment recovery media ended (%s)", type(exc).__name__)
    await phone.close()
