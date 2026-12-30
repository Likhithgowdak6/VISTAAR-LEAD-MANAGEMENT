"""
A note about the reply must never be sent as the reply. The model is faked throughout.
"""

from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import followup, outcome
from app.internal_note import internal_note
from app.main import app

client = TestClient(app, headers={"X-Service-Key": "test-service-key"})

QUIET = [
    "(No reply — automated repeat detected.)",
    "**(No reply — automated repeat detected.)**",
    "[No response needed]",
    "[Automated message, skipping]",
    "(Staying silent)",
    "No reply needed.",
    "No reply - automated repeat detected",
    "NO_REPLY",
    "NO_REPLY: this is a broadcast",
]
NOTES = ["[escalate to owner]", "[insert price here]", "(waiting for the owner to confirm)"]
REAL = [
    "Hi! Which date is the wedding?",
    "No response from the venue yet, shall I check again?",
    "No reply from you since Monday, so checking in - did you settle on a date?",
    "Got it (15 December). How many guests?",
    "(1) Photos only or (2) photos and film?",
    "(Sorry for the delay) Which city is it in?",
    "No problem! Take your time 😊",
    "Yes, the film is delivered automatically by email.",
    "😊", "", None,
]


@pytest.mark.parametrize("text", QUIET)
def test_choosing_silence_is_recognised(text):
    assert internal_note(text) == "quiet"


@pytest.mark.parametrize("text", NOTES)
def test_other_stage_directions_are_recognised(text):
    assert internal_note(text) == "note"


@pytest.mark.parametrize("text", REAL)
def test_a_real_message_is_left_alone(text):
    assert internal_note(text) is None


def _turn(message, conversation=None, **body):
    says = {"decision": "ask", "message": message, "learned": {}, "category": "", "escalation_reason": ""}
    with patch("app.nodes.complete_json", return_value=says):
        return client.post(f"/v1/conversations/{conversation or uuid4()}/lead-message",
                           json={"text": "Thank you for your reply!", **body}).json()


@pytest.mark.parametrize("text", QUIET)
def test_nothing_is_sent_when_the_model_chose_silence(text):
    result = _turn(text)
    assert (result["status"], result["message"], result["escalation_reason"]) == ("skipped", "", "")


def test_the_next_real_message_is_answered_as_usual():
    conversation = str(uuid4())
    assert _turn("(No reply)", conversation)["status"] == "skipped"
    result = _turn("Which date is it?", conversation, text="I need a photographer")
    assert (result["status"], result["message"]) == ("asked", "Which date is it?")


@pytest.mark.parametrize("text", NOTES)
def test_any_other_note_goes_to_a_person(text):
    result = _turn(text)
    assert result["status"] == "escalated" and result["message"] == "" and result["escalation_reason"]


def test_silence_does_not_answer_an_owners_instruction():
    assert _turn("(No reply)", owner_instruction="Ask for the date")["status"] == "escalated"


def test_a_note_never_becomes_a_draft_for_approval():
    says = {"decision": "ready", "message": "", "learned": {}, "category": "", "escalation_reason": ""}
    with patch("app.nodes.complete_json", return_value=says), patch("app.nodes.complete", return_value="(No reply)"):
        result = client.post(f"/v1/conversations/{uuid4()}/lead-message", json={"text": "ok"}).json()
    assert result["status"] == "escalated" and result["message"] == ""


def test_a_failed_revision_keeps_the_draft_the_owner_saw():
    conversation = uuid4()
    says = {"decision": "ready", "message": "", "learned": {}, "category": "", "escalation_reason": ""}
    with patch("app.nodes.complete_json", return_value=says), patch("app.nodes.complete", return_value="Two options for you."):
        client.post(f"/v1/conversations/{conversation}/lead-message", json={"text": "ok"})
    with patch("app.nodes.complete", return_value="[no response]"):
        result = client.post(f"/v1/conversations/{conversation}/owner-decision",
                             json={"verdict": "edit", "instruction": "shorter"}).json()
    assert (result["status"], result["message"]) == ("awaiting_approval", "Two options for you.")


def test_follow_ups_and_greetings_drop_a_note():
    with patch("app.followup.complete", return_value="(No reply needed)"):
        assert followup.draft_followup(facts={}, transcript=[], step=1, total=3, days_silent=1) == ""
        assert followup.draft_greeting(text="Hi", transcript=[], returning=False) == ""
        assert followup.draft_promise_followup(facts={}, transcript=[], promise="a quote") == ""


def test_an_outcome_reply_that_is_a_note_becomes_a_wait():
    says = {"decision": "answer", "message": "(No reply needed)", "reasoning": "Nothing pending."}
    with patch("app.outcome.complete_json", return_value=says):
        result = outcome.classify(facts={}, transcript=[])
    assert (result["decision"], result["message"]) == ("wait", "")
