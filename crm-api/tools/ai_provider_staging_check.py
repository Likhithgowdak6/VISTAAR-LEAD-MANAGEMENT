"""
Staging check of crm-api's direct provider path (llm_providers.complete_text / test_connection)
against the REAL Anthropic, OpenAI and OpenRouter APIs.

    python tools/ai_provider_staging_check.py            # real providers, keys from STAGING_* only
    python tools/ai_provider_staging_check.py --mock     # self-test against the preview mock on :5029

SAFETY
  - Keys are read only from STAGING_ANTHROPIC_API_KEY, STAGING_OPENAI_API_KEY and
    STAGING_OPENROUTER_API_KEY (plus optional STAGING_REVOKED_<P>_API_KEY and
    STAGING_EMPTY_<P>_API_KEY for a revoked key and a key with no provider credit). Never the
    production ANTHROPIC_API_KEY. A provider without a key is reported "not run", never "passed".
  - No key, prefix or provider error text is ever printed; results carry stable codes only.
  - Refuses to run with NODE_ENV=production. Sends one synthetic sentence; no customer data, no
    database, no WhatsApp, no email.
  - Cost: a handful of tiny completions per provider (max_tokens 16-64), on the staging accounts.
  - Rate limits are NOT provoked (that would mean hammering a real account); the 429 mapping is
    covered by the mocked tests. Malformed or missing usage cannot be produced by a real provider
    on demand; also covered by mocked tests (test_ai_billing.py::test_missing_usage_is_not_zero).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys

PROVIDERS = ("anthropic", "openai", "openrouter")
MOCK = "http://127.0.0.1:5029"


def _configure(mock: bool) -> None:
    if os.environ.get("NODE_ENV", "").strip().lower() == "production":
        sys.exit("Refusing to run with NODE_ENV=production.")
    os.environ.setdefault("NODE_ENV", "development")
    if mock:
        os.environ["AI_ANTHROPIC_BASE_URL"] = f"{MOCK}/anthropic/v1"
        os.environ["AI_OPENAI_BASE_URL"] = f"{MOCK}/openai/v1"
        os.environ["AI_OPENROUTER_BASE_URL"] = f"{MOCK}/openrouter/v1"
    else:
        for name in ("AI_ANTHROPIC_BASE_URL", "AI_OPENAI_BASE_URL", "AI_OPENROUTER_BASE_URL"):
            os.environ.pop(name, None)  # the real https endpoints from config defaults


def _key(provider: str, kind: str, mock: bool) -> str | None:
    if mock:
        return {"good": f"sk-mock-{provider}-good", "revoked": f"sk-mock-{provider}-bad", "empty": f"sk-mock-{provider}-broke"}[kind]
    name = {"good": f"STAGING_{provider.upper()}_API_KEY", "revoked": f"STAGING_REVOKED_{provider.upper()}_API_KEY",
            "empty": f"STAGING_EMPTY_{provider.upper()}_API_KEY"}[kind]
    value = os.environ.get(name, "").strip()
    return value or None


async def _check(name: str, coro, expect_code: str | tuple[str, ...] | None, results: list[dict]) -> object:
    from app.llm_providers import ProviderError

    entry: dict = {"check": name}
    try:
        completion = await coro
    except ProviderError as error:
        expected = (expect_code,) if isinstance(expect_code, str) else expect_code
        entry.update(outcome="error", code=error.code, attempts=len(error.attempts),
                     passed=bool(expected) and error.code in expected)
        results.append(entry)
        return None
    usage = completion.usage
    sane = (usage.get("usageReported") and (usage.get("inputTokens") or 0) > 0 and (usage.get("outputTokens") or 0) > 0
            and usage.get("totalTokens") == usage["inputTokens"] + usage["outputTokens"])
    entry.update(outcome="ok", model=completion.model, attempts=len(completion.attempts), usage=usage,
                 textChars=len(completion.text), passed=expect_code is None and bool(completion.text) and bool(sane))
    results.append(entry)
    return completion


async def run(mock: bool) -> dict:
    from app.llm_providers import complete_text, default_model, test_connection

    report: dict = {"mode": "mock" if mock else "real", "providers": {}}
    for provider in PROVIDERS:
        good = _key(provider, "good", mock)
        if not good:
            report["providers"][provider] = {"status": "not run", "reason": f"STAGING_{provider.upper()}_API_KEY is not set"}
            continue
        results: list[dict] = []
        model = default_model(provider)
        prompt = dict(system="You are a helpful assistant for an event venue. Reply in one short sentence.",
                      user="A guest asks whether the hall is free on a Saturday in March.")
        # 1-2. Success, as the managed path and as a customer key: the same function, key argument only.
        await _check("success", complete_text(provider=provider, api_key=good, model=model, max_tokens=64, **prompt), None, results)
        await _check("key test (connection_test)", test_connection(provider=provider, api_key=good), None, results)
        # 3. Invalid key: a well-formed but wrong key.
        await _check("invalid key", test_connection(provider=provider, api_key=good[:-4] + "bad0"), "PROVIDER_AUTH_FAILED", results)
        # 4. Revoked key and 7. no provider credit: only with keys provisioned for it.
        for kind, code in (("revoked", "PROVIDER_AUTH_FAILED"), ("empty", "PROVIDER_NO_CREDIT")):
            special = _key(provider, kind, mock)
            if special:
                await _check(f"{kind} key", test_connection(provider=provider, api_key=special), code, results)
            else:
                results.append({"check": f"{kind} key", "outcome": "not run", "passed": None})
        if mock:
            # The loopback mock answers in microseconds and accepts any model name, so these two
            # cannot fail there; they only mean something against a real provider.
            for check in ("timeout with 2 retries", "model unavailable"):
                results.append({"check": check, "outcome": "real providers only", "passed": None})
            ran = [row for row in results if row.get("passed") is not None]
            report["providers"][provider] = {"status": "passed" if all(row["passed"] for row in ran) else "failed",
                                             "model": model, "checks": results}
            continue
        # 5 + 9. Timeout, with retries: every attempt must be reported.
        await _check("timeout with 2 retries", complete_text(provider=provider, api_key=good, model=model, max_tokens=16,
                                                             timeout_seconds=0.001, max_retries=2, **prompt),
                     ("PROVIDER_TIMEOUT", "PROVIDER_NETWORK"), results)
        timeout_row = results[-1]
        timeout_row["passed"] = bool(timeout_row.get("passed")) and timeout_row.get("attempts") == 3
        # 10. Model unavailable.
        await _check("model unavailable", complete_text(provider=provider, api_key=good, model="vistaar-no-such-model",
                                                        max_tokens=16, **prompt),
                     ("PROVIDER_MODEL_UNAVAILABLE", "PROVIDER_BAD_REQUEST"), results)
        ran = [row for row in results if row.get("passed") is not None]
        report["providers"][provider] = {"status": "passed" if all(row["passed"] for row in ran) else "failed",
                                         "model": model, "checks": results}
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mock", action="store_true", help="self-test against the local preview mock on 127.0.0.1:5029")
    args = parser.parse_args()
    _configure(args.mock)
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    report = asyncio.run(run(args.mock))
    print(json.dumps(report, indent=2, default=str))
    statuses = [entry["status"] for entry in report["providers"].values()]
    sys.exit(1 if "failed" in statuses else 0)


if __name__ == "__main__":
    main()
