from unittest.mock import patch

from app import commitment


def test_clear_connection_request_keeps_quote_and_exact_time():
    with patch.object(commitment, "complete_json") as model:
        for text in ("Let's connect tomorrow at 11 am", "Please call me tomorrow 11AM."):
            result = commitment.classify(text)
            assert result["action"] == "contact_lead"
            assert result["when"] == "tomorrow at 11 am"
            assert result["quote"] == text
        model.assert_not_called()


def test_conditional_or_negative_request_requires_interpretation():
    with patch.object(commitment, "complete_json", return_value={"action": "none"}) as model:
        for text in ("Don't call me tomorrow at 11 am", "Let's connect tomorrow at 11 am if approved"):
            assert commitment.classify(text)["action"] == "none"
        assert model.call_count == 2
