"""
Keeps Meta credentials out of the logs.

Meta puts them in query strings: a Page token on every Graph call (httpx prints each URL it
requests, and the worker logs at INFO), and the sign-in code on the browser's way back to us
(uvicorn prints that one). Such a line is dropped whole rather than trimmed.
"""

from __future__ import annotations

import logging

_SECRET_MARKERS = (
    "access_token=",
    "/oauth/access_token?",
    "/meta/oauth/callback?",
    "/capi/meta/callback?",
)


class RedactMetaSecrets(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        return not any(marker in message for marker in _SECRET_MARKERS)


_installed = RedactMetaSecrets()


def install() -> None:
    """Safe to call from every module that talks to Meta: the same filter is only added once."""
    for name in ("httpx", "uvicorn.access"):
        logging.getLogger(name).addFilter(_installed)
