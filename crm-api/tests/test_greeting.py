"""The greeting recogniser, on the same rows backend/.../automation/greeting.test.ts runs."""

import json
from pathlib import Path

import pytest

from app.greeting import classify_greeting, has_readable_text, opens_with_greeting

CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "contract-fixtures/greeting-cases.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("text", CASES["greetings"])
def test_a_greeting_and_nothing_else(text):
    assert classify_greeting(text) == (True, False)


@pytest.mark.parametrize("text", CASES["ambiguousGreetings"])
def test_folded_hands_are_a_greeting_only_from_someone_new(text):
    assert classify_greeting(text) == (True, True)


@pytest.mark.parametrize("text", CASES["notGreetings"])
def test_not_a_greeting(text):
    assert classify_greeting(text).is_greeting is False


@pytest.mark.parametrize("text", CASES["opensWithGreeting"])
def test_an_enquiry_that_opens_politely(text):
    assert classify_greeting(text).is_greeting is False
    assert opens_with_greeting(text) is True


@pytest.mark.parametrize("text", CASES["readable"])
def test_every_script_is_readable(text):
    assert has_readable_text(text) is True


@pytest.mark.parametrize("text", CASES["unreadable"])
def test_nothing_to_read(text):
    assert has_readable_text(text) is False


@pytest.mark.parametrize("value", [None, 42, {}])
def test_survives_anything(value):
    assert classify_greeting(value).is_greeting is False
    assert opens_with_greeting(value) is False
    assert has_readable_text(value) is False
