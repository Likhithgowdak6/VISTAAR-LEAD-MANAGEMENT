"""
The ai-brain service's HTTP API.

This is the whole surface wam-crm-ai talks to. Nothing else about this
service is public. See README.md for the full contract with request/response
examples.

Endpoints:
  GET  /health
  POST /v1/conversations/{id}/lead-message   - a lead said something; advance
  POST /v1/conversations/{id}/owner-decision - a human approved/edited/skipped
  GET  /v1/conversations/{id}/pending        - what (if anything) is waiting on a human
  POST /v1/conversations/{id}/outcome        - AI opinion on won/lost/needs-attention
  POST /v1/conversations/{id}/followup       - draft a "still there?" follow-up, or keep a promise
  POST /v1/conversations/{id}/greeting       - welcome somebody who has only said hello
  POST /v1/rejection                         - has this customer decided not to go ahead?
  POST /v1/conversations/{id}/summary        - the owner's catch-up read of the whole thread
  POST /v1/intent                            - is this inbound a prospective customer at all?
  POST /v1/assistant/plan                    - owner's WhatsApp message -> what to look up
  POST /v1/assistant/answer                  - looked-up data -> the reply he gets
  POST /v1/knowledge/optimize                - owner's rough note -> a clear instruction
  POST /v1/templates/price                   - owner's raw prices -> 4 sendable quote messages
  POST /v1/proposals/generate                - facts -> proposal JSON
  POST /v1/proposals/revise                  - proposal JSON + instruction -> updated JSON
  POST /v1/proposals/render                  - proposal JSON + template -> docx/pdf
"""

import base64
import hmac
import json
import logging
import time
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from langgraph.types import Command
from pydantic import BaseModel, Field

from app import assistant, assistant_agent, commitment, followup, intent, knowledge, llm, outcome, proposals, rejection, summary, templates
from app.config import settings
from app.graph import compiled, pending_interrupt, thread_config

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s :: %(message)s")
log = logging.getLogger(__name__)

app = FastAPI(title="Aiware Os AI Brain", version="0.1.0")

# What this brain can do beyond the original contract. crm-api reads it from /health before it
# sends a workspace's own key: a brain without "byok" would ignore the X-LLM-* headers and answer
# on Vistaar's key, so crm-api refuses rather than let that happen silently.
CAPABILITIES = ("byok", "usage")
USAGE_HEADER = "X-LLM-Usage"
MAX_REPORTED_ATTEMPTS = 64


def _usage_header(attempts: list[dict]) -> str:
    return base64.b64encode(json.dumps(attempts[:MAX_REPORTED_ATTEMPTS]).encode("utf-8")).decode("ascii")


@app.middleware("http")
async def llm_route(request: Request, call_next):
    """
    Whose provider this request uses, and a report of every provider attempt it made.

    crm-api sends X-LLM-Mode (managed | byok) and, for byok, the provider, the server-chosen model
    and the workspace's key. The key lives only in this request's context - never logged, never
    stored, never in a checkpoint. The usage report goes back in X-LLM-Usage on every response,
    including failures, because a failed request can still have been billed by the provider.
    """
    mode = (request.headers.get("x-llm-mode") or "").strip().lower()
    route = None
    if mode == "byok":
        provider = (request.headers.get("x-llm-provider") or "").strip().lower()
        model = (request.headers.get("x-llm-model") or "").strip()
        key = request.headers.get("x-llm-api-key") or ""
        if provider not in llm.BYOK_PROVIDERS or not model or not key:
            return JSONResponse(status_code=400, content={"detail": "Incomplete customer-key route."},
                                headers={USAGE_HEADER: _usage_header([])})
        route = llm.Route(mode="byok", provider=provider, model=model, api_key=key,
                          feature=request.headers.get("x-llm-feature"))
    elif mode not in ("", "managed"):
        return JSONResponse(status_code=400, content={"detail": "Unknown X-LLM-Mode."},
                            headers={USAGE_HEADER: _usage_header([])})

    attempts: list[dict] = []
    with llm.request_route(route, attempts):
        try:
            response = await call_next(request)
        except Exception as exc:  # noqa: BLE001 - answered as JSON so the caller can still read usage
            log.error("request failed path=%s error=%s", request.url.path, type(exc).__name__)
            response = JSONResponse(status_code=500, content={"detail": "The AI brain failed on this request."})
    # Always sent, even empty: an empty list means "no provider was called", which crm-api must be
    # able to tell apart from a brain that does not report usage at all.
    response.headers[USAGE_HEADER] = _usage_header(attempts)
    return response


@app.exception_handler(llm.ProviderCallError)
async def provider_call_failed(_request: Request, exc: llm.ProviderCallError):
    # The workspace's own provider refused or failed. A stable code, never the provider's text.
    return JSONResponse(status_code=502, content={"detail": str(exc), "code": exc.code})


def require_service_key(x_service_key: str | None = Header(default=None)) -> None:
    if not settings.service_api_key:
        raise HTTPException(503, "Service authentication is not configured")
    # Constant-time: a plain `!=` returns at the first differing byte, which leaks the key's prefix
    # through response timing to anyone who can reach the brain.
    if not hmac.compare_digest((x_service_key or "").encode(), settings.service_api_key.encode()):
        raise HTTPException(401, "bad or missing X-Service-Key")


@app.get("/health")
def health():
    return {"ok": True, "capabilities": list(CAPABILITIES)}


@app.get("/health/llm", dependencies=[Depends(require_service_key)])
def health_llm() -> dict:
    """
    Does the configured model key actually work?

    /health above answers "is the process up", which is a different question and the one that
    misleads: the service starts perfectly happily with a wrong key, an empty key, or a model id
    the provider has retired, and the first thing to notice is a real lead getting no reply.

    This makes ONE tiny real call, so it costs a fraction of a cent and is not free - which is
    why it is deliberately not part of /health and not called on a timer. Run it after changing
    provider, key or model.
    """
    started = time.monotonic()
    try:
        reply = llm.ping()
    except Exception as exc:
        # The provider's own message is the useful part here (bad key, unknown model, no credit),
        # so it is passed through rather than swallowed. Nothing secret is in it; the key itself
        # is never echoed by any provider.
        log.warning("llm health check failed: %s: %s", type(exc).__name__, exc)
        return {
            "ok": False,
            "provider": settings.llm_provider,
            "model": settings.llm_model,
            "error": f"{type(exc).__name__}: {exc}"[:500],
            "latency_ms": int((time.monotonic() - started) * 1000),
        }

    return {
        "ok": True,
        "provider": settings.llm_provider,
        "model": settings.llm_model,
        "reply": reply[:100],
        "latency_ms": int((time.monotonic() - started) * 1000),
    }


# --------------------------------------------------------------------------
class LeadMessageIn(BaseModel):
    text: str | None = Field(None, description="What the lead just said. Omit to just re-run with current facts.")
    category: str = "unknown"
    recent_transcript: list[dict[str, str]] | None = None
    lead_name: str = Field(
        "",
        description="What to call the lead, from WhatsApp. Without it an owner rule like 'greet them by name' cannot be followed.",
    )
    facts: dict[str, Any] = Field(default_factory=dict)
    required_fields: list[str] = Field(default_factory=list)
    catalog_text: str = "(no plans configured - do not quote any price)"
    knowledge_text: str = "(no knowledge base yet - do not state facts you were not given)"
    rules_text: str = "(none supplied - promise nothing at all)"
    service_brief: str = "(nothing specific - treat it generally)"
    style_examples: str = "(none saved - use your own judgement)"
    today: str = Field(
        "",
        description="Today in the business's timezone, YYYY-MM-DD. The anchor for resolving 'next month' or 'this Saturday' into a real date. Blank means the model must not guess one.",
    )
    owner_instruction: str = Field(
        "", description="A live, one-turn-only directive from the owner for this reply. Cleared after use."
    )
    category_options: list[str] = Field(
        default_factory=list,
        description="Every category the caller has a playbook for. The qualifier may classify this conversation into one of these and nothing else.",
    )


class BrainResult(BaseModel):
    status: Literal["asked", "awaiting_approval", "escalated", "sent", "skipped"]
    message: str = ""
    facts: dict[str, Any] = Field(default_factory=dict)
    escalation_reason: str = ""
    # What this enquiry was classified as, '' while still unknown. The caller stores it; this
    # service holds no business data of its own.
    category: str = ""


def _result_to_response(conversation_id: str, result: dict, fallback_facts: dict) -> BrainResult:
    # Reported on every status, not only "asked": a lead who names the occasion and immediately
    # pushes for a discount escalates on turn one, and that classification is still worth storing.
    category = str(result.get("category") or "")

    pending = pending_interrupt(conversation_id)
    if pending:
        return BrainResult(
            status="awaiting_approval",
            message=pending.get("draft", ""),
            facts=pending.get("facts", fallback_facts),
            category=category,
        )
    if result.get("escalation_reason"):
        return BrainResult(
            status="escalated",
            facts=result.get("facts", fallback_facts),
            escalation_reason=result["escalation_reason"],
            category=category,
        )
    if result.get("decision") == "quiet":
        return BrainResult(status="skipped", facts=result.get("facts", fallback_facts), category=category)
    return BrainResult(
        status="asked",
        message=result.get("draft", ""),
        facts=result.get("facts", fallback_facts),
        category=category,
    )


# Enough to hold a whole enquiry: what they asked, what we quoted, and what is still open.
REPLY_TRANSCRIPT_TURNS = 30


def _reply_transcript(body: LeadMessageIn) -> list[dict[str, str]] | None:
    if body.recent_transcript is None:
        return None
    recent = body.recent_transcript[-REPLY_TRANSCRIPT_TURNS:]
    if body.text and not _ends_with(recent, body.text):
        recent = [*recent, {"role": "lead", "text": body.text}]
    return recent[-REPLY_TRANSCRIPT_TURNS:]


def _ends_with(transcript: list[dict[str, str]], text: str) -> bool:
    """
    Whether the thread already ends with this turn, so it is not shown to the model twice.

    Several messages sent together arrive as one text but as separate rows in the transcript, so
    the closing run of lead rows is compared as a whole and not just the last one.
    """
    wanted = " ".join(text.split())
    said: list[str] = []
    for row in reversed(transcript):
        if row.get("role") != "lead":
            break
        said.insert(0, " ".join(str(row.get("text", "")).split()))
        joined = " ".join(part for part in said if part)
        if joined == wanted:
            return True
        if len(joined) > len(wanted):
            break
    return False


@app.post("/v1/conversations/{conversation_id}/lead-message", dependencies=[Depends(require_service_key)])
def lead_message(conversation_id: str, body: LeadMessageIn) -> BrainResult:
    seed: dict[str, Any] = {
        "conversation_id": conversation_id,
        "category": body.category,
        "recent_transcript": _reply_transcript(body),
        "lead_name": body.lead_name,
        "facts": body.facts,
        "required_fields": body.required_fields,
        "catalog_text": body.catalog_text,
        "knowledge_text": body.knowledge_text,
        "rules_text": body.rules_text,
        "service_brief": body.service_brief,
        "style_examples": body.style_examples,
        "today": body.today,
        "owner_instruction": body.owner_instruction,
        "category_options": body.category_options,
    }
    if body.text:
        seed["transcript"] = [{"role": "lead", "text": body.text}]

    result = compiled().invoke(seed, config=thread_config(conversation_id))
    return _result_to_response(conversation_id, result, body.facts)


# --------------------------------------------------------------------------
class OwnerDecisionIn(BaseModel):
    verdict: Literal["approve", "edit", "skip"]
    instruction: str = ""


@app.post("/v1/conversations/{conversation_id}/owner-decision", dependencies=[Depends(require_service_key)])
def owner_decision(conversation_id: str, body: OwnerDecisionIn) -> BrainResult:
    result = compiled().invoke(
        Command(resume={"verdict": body.verdict, "instruction": body.instruction}),
        config=thread_config(conversation_id),
    )

    pending = pending_interrupt(conversation_id)
    if pending:
        return BrainResult(status="awaiting_approval", message=pending.get("draft", ""), facts=pending.get("facts", {}))
    if body.verdict == "skip":
        return BrainResult(status="skipped", facts=result.get("facts", {}))
    return BrainResult(status="sent", message=result.get("draft", ""), facts=result.get("facts", {}))


@app.get("/v1/conversations/{conversation_id}/pending", dependencies=[Depends(require_service_key)])
def get_pending(conversation_id: str) -> dict:
    return {"pending": pending_interrupt(conversation_id)}


# --------------------------------------------------------------------------
class OutcomeIn(BaseModel):
    facts: dict[str, Any] = Field(default_factory=dict)
    transcript: list[dict[str, str]] = Field(default_factory=list)
    knowledge_text: str = ""
    style_examples: str = ""
    days_silent: int = 0
    who_spoke_last: str = "unknown"


@app.post("/v1/conversations/{conversation_id}/outcome", dependencies=[Depends(require_service_key)])
def conversation_outcome(conversation_id: str, body: OutcomeIn) -> dict:
    return outcome.classify(
        facts=body.facts,
        transcript=body.transcript,
        knowledge_text=body.knowledge_text,
        style_examples=body.style_examples,
        days_silent=body.days_silent,
        who_spoke_last=body.who_spoke_last,
    )


# --------------------------------------------------------------------------
class FollowupIn(BaseModel):
    facts: dict[str, Any] = Field(default_factory=dict)
    transcript: list[dict[str, str]] = Field(default_factory=list)
    step: int = 1
    total: int = 4
    days_silent: int = 0
    knowledge_text: str = ""
    style_examples: str = ""
    # Set only when this follow-up is keeping a promise rather than chasing silence: a
    # one-line description of what was promised and by whom. Its presence switches prompts
    # entirely - see draft_promise_followup. Defaulting to "" keeps every existing nurture
    # caller byte-identical, including ones that never send the field.
    promise_context: str = ""
    # All optional, so a caller from before they existed still works.
    business_name: str = ""
    rules_text: str = ""
    today: str = ""


class FollowupOut(BaseModel):
    message: str
    # Set when the model read the thread and chose not to write. An empty message without it is a
    # failure the caller should try again.
    skip_reason: str = ""


@app.post("/v1/conversations/{conversation_id}/followup", dependencies=[Depends(require_service_key)])
def conversation_followup(conversation_id: str, body: FollowupIn) -> FollowupOut:
    # TWO DIFFERENT MESSAGES SHARE THIS ROUTE because they share every input except the
    # framing: a nurture nudge ("still there?") and a promise being kept ("as promised").
    # Branching here rather than at a second endpoint keeps the service key, the request
    # shape and the caller's retry handling in one place.
    if body.promise_context.strip():
        message = followup.draft_promise_followup(
            facts=body.facts,
            transcript=body.transcript,
            promise=body.promise_context,
            knowledge_text=body.knowledge_text,
            style_examples=body.style_examples,
            business_name=body.business_name,
            rules_text=body.rules_text,
            today=body.today,
        )
    else:
        message = followup.draft_followup(
            facts=body.facts,
            transcript=body.transcript,
            step=body.step,
            total=body.total,
            days_silent=body.days_silent,
            knowledge_text=body.knowledge_text,
            style_examples=body.style_examples,
            business_name=body.business_name,
            rules_text=body.rules_text,
            today=body.today,
        )
        if not message:
            return FollowupOut(message="", skip_reason="nothing_to_follow_up")
    return FollowupOut(message=message)


# --------------------------------------------------------------------------
class GreetingIn(BaseModel):
    text: str
    transcript: list[dict[str, str]] = Field(default_factory=list)
    returning: bool = False
    lead_name: str = ""
    business_name: str = ""
    knowledge_text: str = ""
    rules_text: str = ""
    style_examples: str = ""
    today: str = ""


class GreetingOut(BaseModel):
    message: str


@app.post("/v1/conversations/{conversation_id}/greeting", dependencies=[Depends(require_service_key)])
def conversation_greeting(conversation_id: str, body: GreetingIn) -> GreetingOut:
    # No graph thread: a hello has no facts to learn and must not count towards the qualifying
    # questions this lead gets once they say what they want.
    return GreetingOut(message=followup.draft_greeting(**body.model_dump()))


# --------------------------------------------------------------------------
class SummaryIn(BaseModel):
    facts: dict[str, Any] = Field(default_factory=dict)
    transcript: list[dict[str, str]] = Field(default_factory=list)
    category: str = "unknown"
    knowledge_text: str = ""


class SummaryOut(BaseModel):
    headline: str = ""
    what_they_asked_for: str = ""
    where_it_stands: str = ""
    open_questions: list[str] = Field(default_factory=list)
    suggested_next_step: str = ""


@app.post("/v1/conversations/{conversation_id}/summary", dependencies=[Depends(require_service_key)])
def conversation_summary(conversation_id: str, body: SummaryIn) -> SummaryOut:
    return SummaryOut(
        **summary.summarize(
            facts=body.facts,
            transcript=body.transcript,
            category=body.category,
            knowledge_text=body.knowledge_text,
        )
    )


# --------------------------------------------------------------------------
# The intent gate. Runs before the graph, never inside it: a message that is
# not from a customer must not reach a node that knows how to sell.
# --------------------------------------------------------------------------
class IntentTurn(BaseModel):
    role: str = Field("", description='"lead"/"them" for them; anything else reads as us.')
    text: str = ""


class IntentIn(BaseModel):
    message: str = Field(description="The inbound message to classify.")
    transcript: list[IntentTurn] = Field(
        default_factory=list,
        description="Bounded recent context, oldest first. The last few turns only.",
    )
    conversation_id: str = Field("", description="Log correlation only; nothing is read from it.")


class IntentOut(BaseModel):
    intent: Literal["sales_lead", "non_lead", "unclear"]
    confidence: float
    reason: str


@app.post("/v1/intent", dependencies=[Depends(require_service_key)])
def intent_gate(body: IntentIn) -> IntentOut:
    """
    Whether this conversation is a prospective customer. Classification only -
    nothing this endpoint returns can reach the lead.

    Deliberately not under /v1/conversations/{id}: there is no graph thread and
    no checkpoint involved, and creating one for a message we may be about to
    ignore is exactly the cost this gate exists to avoid.
    """
    try:
        with llm.llm_context("intent", conversation_id=body.conversation_id or None):
            return IntentOut(
                **intent.classify(
                    message=body.message,
                    transcript=[turn.model_dump() for turn in body.transcript],
                )
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------------------
# Reminder extraction. Runs on inbound lead messages independently of the sales
# gate, so a conversation the owner has taken over by hand still produces
# reminders. Nothing this endpoint returns can reach the lead.
# --------------------------------------------------------------------------
class CommitmentIn(BaseModel):
    message: str = Field(description="The inbound lead message to read.")
    transcript: list[IntentTurn] = Field(
        default_factory=list,
        description="Bounded recent context, oldest first.",
    )
    conversation_id: str = Field("", description="Log correlation only.")


class CommitmentOut(BaseModel):
    action: Literal["contact_lead", "await_lead", "none"]
    # A PHRASE, never a timestamp: resolving it needs the business timezone and
    # the real clock, which the caller has and the model does not.
    when: str
    task: str
    quote: str
    confidence: float


@app.post("/v1/commitment", dependencies=[Depends(require_service_key)])
def commitment_gate(body: CommitmentIn) -> CommitmentOut:
    """
    Whether this message is a follow-up commitment worth reminding the owner about.

    Extraction only. The caller resolves `when` against its own clock and
    timezone and validates the result before anything is stored, so a
    hallucinated time cannot become a reminder.
    """
    try:
        with llm.llm_context("commitment", conversation_id=body.conversation_id or None):
            return CommitmentOut(
                **commitment.classify(
                    message=body.message,
                    transcript=[turn.model_dump() for turn in body.transcript],
                )
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------------------
# Has this customer decided not to go ahead? One yes/no question, asked on
# every inbound message, so it is narrow and very hard to say yes to.
#
# NOT the opt-out path. "Stop messaging me" is matched deterministically in
# the backend with no model involved, because an explicit instruction from a
# customer must never depend on a guess. This only judges the SERVICE.
#
# Nothing this endpoint returns can reach the lead.
# --------------------------------------------------------------------------
class RejectionIn(BaseModel):
    message: str = Field(description="The inbound lead message to read.")
    transcript: list[IntentTurn] = Field(
        default_factory=list,
        description="Bounded recent context, oldest first.",
    )
    conversation_id: str = Field("", description="Log correlation only.")


class RejectionOut(BaseModel):
    verdict: Literal["firm_rejection", "none"]
    quote: str
    confidence: float


@app.post("/v1/rejection", dependencies=[Depends(require_service_key)])
def rejection_gate(body: RejectionIn) -> RejectionOut:
    """
    Whether this message is a decision not to go ahead.

    Classification only. The caller applies its own confidence floor on top of
    whatever comes back, and a "none" verdict always carries confidence 0.0 so
    "sure that nothing happened" can never be misread as "sure it was a
    rejection".
    """
    try:
        with llm.llm_context("rejection", conversation_id=body.conversation_id or None):
            return RejectionOut(
                **rejection.classify(
                    message=body.message,
                    transcript=[turn.model_dump() for turn in body.transcript],
                )
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------------------
class AssistantPlanIn(BaseModel):
    question: str
    stages: list[str] = Field(default_factory=list)
    categories: list[str] = Field(default_factory=list)
    score_bands: list[str] = Field(default_factory=list)
    parked_lead_name: str = Field(
        "",
        description="A lead the AI has parked with the owner. Empty means an instruction has nowhere to go, so that action is not offered.",
    )


class AssistantPlanOut(BaseModel):
    action: Literal["count", "list", "breakdown", "lead_instruction", "chat"]
    restated: str = ""
    group_by: str = ""
    filters: dict[str, Any] = Field(default_factory=dict)


@app.post("/v1/assistant/plan", dependencies=[Depends(require_service_key)])
def assistant_plan(body: AssistantPlanIn) -> AssistantPlanOut:
    """
    Decides what the owner's message means and what to look up. Answers nothing.

    Filters come back validated against the lists the caller sent, so a stage or
    category the model invented cannot turn a real question into a silent zero.
    """
    try:
        with llm.llm_context("assistant_plan"):
            return AssistantPlanOut(
                **assistant.plan(
                    question=body.question,
                    stages=body.stages,
                    categories=body.categories,
                    score_bands=body.score_bands,
                    parked_lead_name=body.parked_lead_name,
                )
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class AssistantAnswerIn(BaseModel):
    question: str
    restated: str = ""
    data: str = Field("", description="Already fetched by the caller. The only thing statable.")


@app.post("/v1/assistant/answer", dependencies=[Depends(require_service_key)])
def assistant_answer(body: AssistantAnswerIn) -> dict:
    with llm.llm_context("assistant_answer"):
        return {
            "message": assistant.answer(
                question=body.question,
                restated=body.restated,
                data=body.data,
            )
        }


class AssistantAgentTurnIn(BaseModel):
    """
    One step of the multi-step assistant.

    `messages` and `tools` both come from `crm-api`, which owns the conversation and the tool
    registry. This service holds no assistant state between calls — see `assistant_agent` for
    why the loop cannot live here.
    """

    messages: list[dict[str, Any]] = Field(
        description="Anthropic-format running conversation, including prior tool_result blocks."
    )
    tools: list[dict[str, Any]] = Field(
        description="Tool definitions. The caller is the only thing that can execute them."
    )
    conversation_id: str = ""
    max_tokens: int = Field(default=2000, ge=256, le=8000)


@app.post("/v1/assistant/agent-turn", dependencies=[Depends(require_service_key)])
def assistant_agent_turn(body: AssistantAgentTurnIn) -> dict:
    """
    Returns either the tools to call next, or the final answer.

    422 rather than 500 on an empty `messages` or a non-Anthropic provider: both are the
    caller's problem to see clearly, not an unexplained failure in the middle of a question.
    """
    try:
        with llm.llm_context("assistant_agent_turn", body.conversation_id or None):
            return assistant_agent.run_turn(
                messages=body.messages,
                tools=body.tools,
                max_tokens=body.max_tokens,
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------------------
class PriceTemplatesIn(BaseModel):
    raw_details: str
    rejected: list[str] = Field(
        default_factory=list,
        description="Bodies the owner already turned down, so a regenerate returns genuinely different ones.",
    )


class PriceTemplate(BaseModel):
    title: str
    body: str


class PriceTemplatesOut(BaseModel):
    templates: list[PriceTemplate]


@app.post("/v1/templates/price", dependencies=[Depends(require_service_key)])
def price_templates(body: PriceTemplatesIn) -> PriceTemplatesOut:
    """
    Four ways of presenting the owner's prices. Saves nothing and sends nothing.

    The figures come back exactly as he typed them - four presentations of one
    offer, never four different offers.
    """
    try:
        with llm.llm_context("price_templates"):
            return PriceTemplatesOut(
                templates=[
                    PriceTemplate(**item)
                    for item in templates.generate(
                        raw_details=body.raw_details,
                        rejected=body.rejected,
                    )
                ]
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------------------
class KnowledgeOptimizeIn(BaseModel):
    raw_text: str
    category_options: list[str] = Field(default_factory=list)


class KnowledgeOptimizeOut(BaseModel):
    label: str
    content: str
    category: str
    notes: str = ""


@app.post("/v1/knowledge/optimize", dependencies=[Depends(require_service_key)])
def knowledge_optimize(body: KnowledgeOptimizeIn) -> KnowledgeOptimizeOut:
    """
    Rewrites the owner's rough note into an instruction the agent will follow.

    Nothing is saved here and nothing is applied - the result goes back for the
    owner to approve, because its output ends up in every future conversation.
    """
    try:
        with llm.llm_context("knowledge_optimize"):
            return KnowledgeOptimizeOut(
                **knowledge.optimize(
                    raw_text=body.raw_text,
                    category_options=body.category_options,
                )
            )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# --------------------------------------------------------------------------
class ProposalGenerateIn(BaseModel):
    category: str = "unknown"
    facts: dict[str, Any] = Field(default_factory=dict)
    transcript: list[dict[str, str]] = Field(default_factory=list)
    pricing_json: str = "[]"
    client_name: str = ""


@app.post("/v1/proposals/generate", dependencies=[Depends(require_service_key)])
def proposal_generate(body: ProposalGenerateIn) -> dict:
    return proposals.generate(
        category=body.category,
        facts=body.facts,
        transcript=body.transcript,
        pricing_json=body.pricing_json,
        client_name=body.client_name,
    )


class ProposalReviseIn(BaseModel):
    content: dict[str, Any]
    instruction: str


@app.post("/v1/proposals/revise", dependencies=[Depends(require_service_key)])
def proposal_revise(body: ProposalReviseIn) -> dict:
    return proposals.revise(body.content, body.instruction)


class ProposalRenderIn(BaseModel):
    content: dict[str, Any]
    template_base64: str
    version: int = 1


class ProposalRenderOut(BaseModel):
    docx_base64: str
    pdf_base64: str | None = None


@app.post("/v1/proposals/render", dependencies=[Depends(require_service_key)])
def proposal_render(body: ProposalRenderIn) -> ProposalRenderOut:
    template_bytes = base64.b64decode(body.template_base64)
    out = proposals.render(body.content, template_bytes, version=body.version)
    return ProposalRenderOut(
        docx_base64=base64.b64encode(out["docx"]).decode(),
        pdf_base64=base64.b64encode(out["pdf"]).decode() if out["pdf"] else None,
    )
