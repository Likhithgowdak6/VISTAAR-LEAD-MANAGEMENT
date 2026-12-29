"""Financial safety indexes shared by HTTP and worker startup. Fail closed on any error."""
from app.invoices_repository import ensure_invoice_indexes
from app.payments_repository import ensure_payment_indexes
from app.payment_links_repository import ensure_razorpay_indexes
from app.invoice_payment_chase import ensure_payment_chase_indexes
from app.recurring_invoices_repository import ensure_recurring_indexes
from app.capi_oauth import ensure_indexes as ensure_capi_oauth_indexes
from app.capi_events_repository import ensure_capi_indexes


async def ensure_billing_indexes(database=None):
    await ensure_invoice_indexes(database)
    await ensure_payment_indexes(database)
    await ensure_razorpay_indexes(database)
    await ensure_payment_chase_indexes(database)
    await ensure_recurring_indexes(database)
    # The Conversions API queue's unique (organizationId, eventId) index is the only thing
    # standing between a retried sweep and a conversion counted twice in an ad account, so it
    # fails startup alongside the financial ones rather than being created lazily.
    await ensure_capi_indexes(database)
    await ensure_capi_oauth_indexes(database)
    # AI credits. The ledger's unique (organizationId, idempotencyKey) and the actions' unique
    # (organizationId, actionKey) are what make a grant, a charge and a top-up apply exactly once,
    # so they fail startup like the financial indexes above.
    from app import ai_billing, ai_credit_topups, ai_usage
    from app.ai_billing_config import ensure_indexes as ensure_ai_config_indexes
    from app.ai_provider_keys import ensure_indexes as ensure_ai_key_indexes

    await ai_billing.ensure_indexes(database)
    await ai_usage.ensure_indexes(database)
    await ai_credit_topups.ensure_indexes(database)
    await ensure_ai_config_indexes(database)
    await ensure_ai_key_indexes(database)
