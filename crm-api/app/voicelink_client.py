"""Outbound VoiceLink calls with an authenticated media callback."""

import json
import re

import httpx


def supports_number(number: str) -> bool:
    return re.fullmatch(r"\+91[1-9][0-9]{9}", number) is not None


def _reason(response) -> str:
    """VoiceLink's own explanation, e.g. a balance or DID problem. Never echoes request data."""
    try:
        body = response.json()
    except ValueError:
        return ""
    message = body.get("message") or body.get("error") if isinstance(body, dict) else None
    if not isinstance(message, str):
        return ""
    message = re.sub(r"[^\w .,:;'()/%-]", "", message).strip()[:160]
    return f" VoiceLink says: {message}" if message else ""


class VoiceLinkError(RuntimeError):
    """Provider error with a message safe to log."""


class VoiceLinkClient:
    def __init__(self, *, token, did, media_url, transport=None):
        self.token = token
        self.did = did
        self.media_url = media_url
        self.transport = transport

    async def place_call(self, *, to_number: str, media_ticket: str) -> str:
        if not supports_number(to_number):
            raise VoiceLinkError("The destination must be an Indian phone number.")
        try:
            async with httpx.AsyncClient(timeout=15, transport=self.transport) as client:
                response = await client.post(
                    "https://app.voicelink.co.in/api/v1/add_lead",
                    headers={"Authorization": f"Bearer {self.token}"},
                    json={
                        "did_number": self.did,
                        "customer_number": to_number[3:],
                        "country_code": "91",
                        "websocket_url": self.media_url,
                        "custom_parameters": json.dumps({"vistaar_ticket": media_ticket}),
                    },
                )
            if not response.is_success:
                raise VoiceLinkError(f"VoiceLink returned HTTP {response.status_code}.{_reason(response)}")
            body = response.json()
        except (httpx.RequestError, ValueError):
            raise VoiceLinkError("VoiceLink submission could not be confirmed.") from None
        payload = body.get("data", body) if isinstance(body, dict) and body.get("status") is not False else None
        queue_id = payload.get("outbound_queue_id") if isinstance(payload, dict) else None
        if not str(queue_id).isascii() or not str(queue_id).isdigit():
            raise VoiceLinkError("VoiceLink did not return an outbound queue ID.")
        return str(queue_id)
