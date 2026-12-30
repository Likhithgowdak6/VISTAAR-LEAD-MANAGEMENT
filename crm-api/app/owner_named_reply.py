"""Matching a name the owner typed. Same rules as backend/src/modules/ai-brain/owner-named-reply.ts."""

from __future__ import annotations

import unicodedata
from typing import Any, Callable


def _normalize(name: Any) -> str:
    kept = (ch if unicodedata.category(ch)[0] in "LMN" else " " for ch in str(name or "").lower())
    return " ".join("".join(kept).split())


def match_by_name(typed: Any, items: list[Any], name_of: Callable[[Any], Any]) -> list[Any]:
    """The full name wins. Otherwise the start of it is enough: "Shiva" for "Shiva Prakash"."""
    wanted = _normalize(typed)
    if not wanted:
        return []
    exact = [item for item in items if _normalize(name_of(item)) == wanted]
    return exact or [item for item in items if _normalize(name_of(item)).startswith(f"{wanted} ")]
