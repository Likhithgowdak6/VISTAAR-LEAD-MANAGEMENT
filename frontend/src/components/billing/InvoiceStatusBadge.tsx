import { Pill, type Tone } from '../../crm/ui/primitives';
import { type Invoice } from '../../types';

/**
 * An invoice's state, as one badge.
 *
 * OVERDUE IS NOT A STATUS and is shown as its own badge beside the real one. The backend derives
 * it from the due date and the balance rather than storing it, precisely so the two can never
 * disagree - collapsing them here into a single "overdue" chip would hide whether the invoice
 * was issued or merely sent, which is what decides what to do about it.
 */
const TONE: Record<string, Tone> = {
  draft: 'neutral',
  issued: 'notice',
  sent: 'brand',
  paid: 'positive',
  cancelled: 'neutral',
};

const LABEL: Record<string, string> = {
  draft: 'Draft',
  issued: 'Issued',
  sent: 'Sent',
  paid: 'Paid',
  cancelled: 'Cancelled',
};

const InvoiceStatusBadge = ({ invoice }: { invoice: Invoice }) => {
  const status = invoice.status;

  return (
    <>
      <Pill tone={TONE[status] ?? TONE.draft} className={status === 'cancelled' ? 'line-through' : undefined}>
        {LABEL[status] ?? status}
      </Pill>

      {invoice.isOverdue ? <Pill tone="negative">Overdue</Pill> : null}

      {/* Partly paid is derived from the figures too, for the same reason. */}
      {invoice.amountPaidPaise > 0 && invoice.balancePaise > 0 ? <Pill tone="caution">Part paid</Pill> : null}
    </>
  );
};

export default InvoiceStatusBadge;
