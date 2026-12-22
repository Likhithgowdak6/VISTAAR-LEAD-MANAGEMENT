"""
The welcome, the contextual follow-up, and the counting that decides when to fetch a human.

No model is called: `app.followup.complete` and `app.nodes.complete_json` are faked, so these pin
the routing, the instructions that reach the model, and what happens to what it returns.
"""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app import followup, nodes, prompts
from app.main import LeadMessageIn, _reply_transcript, app

HEADERS = {"X-Service-Key": "test-service-key"}


@pytest.fixture
def client():
    return TestClient(app, headers=HEADERS)


def _greet(client, **body):
    with patch("app.followup.complete", return_value="Hi! How can I help you today?") as fake:
        response = client.post("/v1/conversations/c1/greeting", json={"text": "Hi", **body})
    return response, fake.call_args.kwargs


# --- hello ------------------------------------------------------------------

def test_a_greeting_is_answered_in_the_workspaces_own_name(client):
    response, call = _greet(client, business_name="Lakeview Banquets", knowledge_text="Two halls in Mysuru.",
                            rules_text="Always say Namaskara.", style_examples="Short and warm.")
    assert response.json() == {"message": "Hi! How can I help you today?"}
    for expected in ("Lakeview Banquets", "Two halls in Mysuru.", "Always say Namaskara.", "Short and warm."):
        assert expected in call["system"]
    assert "They just wrote: Hi" in call["user"]


def test_the_greeting_prompt_names_no_trade(client):
    """A banquet hall must never be introduced as a studio."""
    _, call = _greet(client, business_name="Lakeview Banquets")
    lowered = call["system"].lower()
    for trade in ("photo", "wedding", "website", "studio", "shoot"):
        assert trade not in lowered


def test_a_returning_customer_is_not_welcomed_as_new(client):
    _, new = _greet(client, returning=False)
    _, back = _greet(client, returning=True, transcript=[{"role": "lead", "text": "Need a hall for 300"}])
    assert prompts.GREETING_NEW in new["system"] and prompts.GREETING_RETURNING not in new["system"]
    assert prompts.GREETING_RETURNING in back["system"] and "Need a hall for 300" in back["system"]


def test_a_greeting_needs_the_service_key():
    assert TestClient(app).post("/v1/conversations/c1/greeting", json={"text": "Hi"}).status_code == 401


# --- follow-ups --------------------------------------------------------------

def _follow_up(client, reply, **body):
    with patch("app.followup.complete", return_value=reply) as fake:
        response = client.post("/v1/conversations/c1/followup", json={"facts": {}, "transcript": [], **body})
    return response.json(), fake.call_args.kwargs["system"]


def test_a_follow_up_is_written_from_the_conversation_the_rules_and_the_date(client):
    result, system = _follow_up(
        client, "Have you finalised the venue yet?", step=1, total=3, days_silent=1,
        transcript=[{"role": "lead", "text": "Wedding photography for December 15"}],
        business_name="Vistaar", rules_text="Never offer a discount.", today="2026-12-10",
    )
    assert result == {"message": "Have you finalised the venue yet?", "skip_reason": ""}
    for expected in ("Wedding photography for December 15", "Vistaar", "Never offer a discount.", "2026-12-10"):
        assert expected in system
    assert "Do not quote a new price" in system


@pytest.mark.parametrize("reply", ["NO_FOLLOW_UP", "NO_FOLLOW_UP\n", "They said no. NO_FOLLOW_UP"])
def test_nothing_to_chase_comes_back_as_a_reason_and_never_as_text(client, reply):
    result, _ = _follow_up(client, reply)
    assert result == {"message": "", "skip_reason": "nothing_to_follow_up"}


def test_a_caller_from_before_the_new_fields_still_works(client):
    result, system = _follow_up(client, "Still there?", step=2, total=4, days_silent=5)
    assert result["message"] == "Still there?"
    assert "{" not in system.replace("{}", "")


# --- context -----------------------------------------------------------------

def test_messages_sent_together_are_not_shown_to_the_model_twice():
    rows = [{"role": "us", "text": "When is it?"}, {"role": "lead", "text": "15th December"},
            {"role": "lead", "text": "in Mysore"}]
    assert _reply_transcript(LeadMessageIn(text="15th December\nin Mysore", recent_transcript=rows)) == rows
    assert _reply_transcript(LeadMessageIn(text="in Mysore", recent_transcript=rows)) == rows
    added = _reply_transcript(LeadMessageIn(text="and 200 guests", recent_transcript=rows))
    assert added == [*rows, {"role": "lead", "text": "and 200 guests"}]


def test_the_last_thirty_messages_are_kept():
    rows = [{"role": "us" if n % 2 else "lead", "text": f"m{n}"} for n in range(40)]
    kept = _reply_transcript(LeadMessageIn(recent_transcript=rows))
    assert len(kept) == 30 and kept[-1]["text"] == "m39"


def _qualify(message, **state):
    result = {"decision": "ask", "message": message, "learned": {}, "category": ""}
    with patch("app.nodes.complete_json", return_value=result):
        return nodes.qualify({"conversation_id": "c1", "facts": {}, "required_fields": ["event_date"], **state})


def test_telling_us_a_budget_is_an_answer_and_not_a_push():
    for text in ("my budget is 50k", "Budget 1 lakh", "within December", "within 2 hours"):
        assert not nodes.is_discount_pressure(text)
    for text in ("too expensive", "any discount?", "it is out of my budget", "last price?", "thoda kam karo"):
        assert nodes.is_discount_pressure(text)


def test_drafts_the_customer_never_received_do_not_use_up_the_questions():
    dropped = [row for n in range(7) for row in ({"role": "us", "text": f"Q{n}?"}, {"role": "lead", "text": "hmm"})]
    seen = [{"role": "us", "text": "Q0?"}, {"role": "lead", "text": "hmm"}]
    assert _qualify("When is it?", transcript=dropped)["decision"] == "ready"
    assert _qualify("When is it?", transcript=dropped, recent_transcript=seen)["decision"] == "ask"


def test_a_question_they_never_saw_does_not_count_as_asked():
    attempts = {"when is it": 2}
    lead = [{"role": "lead", "text": "hello?"}]
    twice = [{"role": "us", "text": "When is it?"}, {"role": "us", "text": "When is it?"}, *lead]
    assert _qualify("When is it?", transcript=lead, recent_transcript=lead,
                    repeated_question_attempts=attempts)["decision"] == "ask"
    assert _qualify("When is it?", transcript=lead, recent_transcript=twice,
                    repeated_question_attempts=attempts)["decision"] == "escalate"


def test_the_sales_prompt_continues_an_earlier_enquiry():
    text = prompts.QUALIFY_SYSTEM
    assert "THIS MAY NOT BE THE START" in text and "the new answer replaces the old one" in " ".join(text.split())


def test_the_intent_prompt_treats_price_and_advert_openers_as_enquiries():
    assert "can I get more info on this?" in prompts.INTENT_SYSTEM
