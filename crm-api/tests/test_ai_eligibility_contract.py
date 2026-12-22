"""The gate, held to the same rows as backend/src/modules/ai-brain/ai-eligibility.test.ts."""
import json
from pathlib import Path

import pytest

from app.ai_eligibility import InboundHistory, can_ai_respond_to_inbound

CONTRACTS = Path(__file__).resolve().parents[2] / "contract-fixtures"
CASES = json.loads((CONTRACTS / "ai-eligibility-cases.json").read_text(encoding="utf-8"))["cases"]
HISTORY_FIELDS = {
    "openEnquiry": "open_enquiry", "answeringAi": "answering_ai", "answeringQuestion": "answering_question",
    "everReplied": "ever_replied", "greetedRecently": "greeted_recently",
    "unqualifiedReplies": "unqualified_replies", "messageAgeMs": "message_age_ms",
    "isTextMessage": "is_text_message",
}


@pytest.mark.asyncio
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
async def test_gate_contract(case):
    asked = []

    async def classify_intent(**kwargs):
        asked.append(kwargs)
        if case.get("model") == "error":
            raise TimeoutError
        return {"intent": case.get("model", "sales_lead")}

    verdict = await can_ai_respond_to_inbound(
        inbound_text=case["text"],
        owner_instruction=case.get("ownerInstruction"),
        lead_qualified=case.get("leadQualified", False),
        history=InboundHistory(**{HISTORY_FIELDS[key]: value for key, value in case.get("history", {}).items()}),
        classify_intent=classify_intent,
    )

    assert {
        "respond": verdict.respond, "reason": verdict.reason, "mode": verdict.mode, "modelAsked": bool(asked),
    } == case["expect"]
