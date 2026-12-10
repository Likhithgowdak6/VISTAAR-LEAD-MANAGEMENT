"""Submit a single operator-requested test call without running the invoice sweep."""
import argparse
import asyncio
import hashlib
import re
import secrets

from app import cache
from app.config import settings
from app.payment_call_voice import voice_ready
from app.voicelink_client import VoiceLinkClient, VoiceLinkError, supports_number


def test_ticket_keys(ticket):
    if not isinstance(ticket, str) or not re.fullmatch(r"test\.[A-Za-z0-9_-]{43}", ticket):
        return None
    key = "vistaar:voice-test:" + hashlib.sha256(ticket.encode()).hexdigest()
    return key, key + ":status"


async def run_test(to_number):
    if not supports_number(to_number):
        raise SystemExit("Enter one Indian test number in +91 format.")
    if not settings.payment_recovery_test_calls_enabled or settings.payment_recovery_calls_enabled:
        raise SystemExit("Enable test calls only. Automatic recovery must be disabled.")
    if not (settings.voicelink_api_token and settings.voicelink_payment_did
            and settings.voicelink_payment_media_url.startswith("wss://") and voice_ready()):
        raise SystemExit("VoiceLink credentials or the Claude voice setup are incomplete.")
    redis = cache.get_client()
    ticket = "test." + secrets.token_urlsafe(32)
    claim, status = test_ticket_keys(ticket)
    if not await redis.set(claim, "authorized", ex=180, nx=True):
        raise SystemExit("Could not reserve a test call.")
    client = VoiceLinkClient(token=settings.voicelink_api_token, did=settings.voicelink_payment_did,
                            media_url=settings.voicelink_payment_media_url)
    try:
        call_id = await client.place_call(to_number=to_number, media_ticket=ticket)
    except VoiceLinkError as exc:
        raise SystemExit(f"{exc} Check VoiceLink before retrying.") from None
    print(f"VoiceLink accepted a single call to the number ending in {to_number[-4:]}. Queue ID {call_id}.", flush=True)
    for _ in range(30):
        if await redis.get(status) == b"media_connected":
            print("VoiceLink connected to the CRM audio endpoint. Answer the phone to hear the test.")
            return
        await asyncio.sleep(1)
    print("Audio connection was not observed yet. Check this queue ID in VoiceLink before retrying.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--to", required=True)
    args = parser.parse_args()
    asyncio.run(run_test(args.to))


if __name__ == "__main__":
    main()

