"""
Catches the model writing ABOUT its reply instead of writing the reply.

Whatever comes back as a message is sent to the customer word for word. A model answering another
business's auto-reply will sometimes decide, correctly, that there is nothing to say - and then say
that: "(No reply - automated repeat detected.)". The decision is right and the message must not go.

Two answers, because they need different handling:
  - "quiet": it chose not to reply. Send nothing.
  - "note":  some other stage direction - "[escalate to owner]", "[insert price]". The customer may
             well be waiting for a real answer, so a person should look.

Only ever about the WHOLE message. A bracket inside a real reply is ordinary writing.
"""

import re
from typing import Literal

# What the prompt asks for when an automatic message needs no answer. See QUALIFY_SYSTEM.
NO_REPLY = "NO_REPLY"

_BRACKETS = {"(": ")", "[": "]", "{": "}", "<": ">", "（": "）", "【": "】"}
_DECORATION = " \t\r\n*_~`\"'“”‘’"

_SILENCE = re.compile(
    r"\bno[\s_-]+(?:further |more |new )?(?:reply|replies|response|message|answer|action)\b"
    r"|\bnot (?:replying|responding|sending|answering)\b"
    r"|\b(?:do not|don'?t|won'?t|will not) (?:reply|respond|send)\b"
    r"|\b(?:stay|staying|remain|remaining|keep|keeping) (?:silent|quiet)\b"
    r"|\bnothing (?:to|needs to be) (?:send|say|reply|sent|said)\b"
    r"|\b(?:skip|skipping|skipped|silence|ignoring|ignored)\b"
    r"|\bauto(?:mated|matic|[\s-]?reply)\b",
    re.IGNORECASE,
)

# Without brackets it has to be nothing but the note: "No reply needed." or "No reply - automated
# repeat detected." "No response from the venue yet, shall I check again?" is a real message.
_BARE_SILENCE = re.compile(
    r"no[\s_-]+(?:further )?(?:reply|response)"
    r"(?: (?:is |was )?(?:needed|required|necessary|sent|given))?"
    r"(?:\s*[-–—:,;.(]+\s*[^\n]*\b(?:automated|automatic|auto-?reply|bot|chatbot|repeat|repeated"
    r"|detected|needed|required|loop|spam)\b[^\n]*)?[\s.!)]*",
    re.IGNORECASE,
)


def _is_wrapped(text: str) -> bool:
    """One bracket opens the message and the same one closes it: "(a) and (b)" is not wrapped."""
    close = _BRACKETS.get(text[:1])
    if not close:
        return False
    depth = 0
    for index, char in enumerate(text):
        if char == text[0]:
            depth += 1
        elif char == close:
            depth -= 1
            if depth == 0:
                return not text[index + 1:].strip(_DECORATION + ".!")
    return False


def internal_note(message: object) -> Literal["quiet", "note"] | None:
    """What kind of note this is, or None for a message a customer can be sent."""
    text = str(message or "").strip(_DECORATION)
    if not text:
        return None
    # The marker is never meant for a customer, so it counts wherever it appears.
    if NO_REPLY in text:
        return "quiet"
    if _is_wrapped(text) and any(char.isalpha() for char in text):
        return "quiet" if _SILENCE.search(text) else "note"
    return "quiet" if _BARE_SILENCE.fullmatch(text) else None
