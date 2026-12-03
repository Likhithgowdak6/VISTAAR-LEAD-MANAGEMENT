import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { listConversations } from '../../api/endpoints';
import { addHall, type Booking, BOOKING_STATUS, calendar, changeHold, depositInvoices, type DepositInvoice, formatEventTime, formatPaise, type Hall, holdSlot, publishQuote, shareUrl } from '../../api/venue';
import { useAuth } from '../../auth/AuthContext';
import { useFeature } from '../../lib/features';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { type Conversation } from '../../types';
import InvoiceFormDialog from '../billing/InvoiceFormDialog';
import { errorMessage } from '../types';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import {
  Button, EmptyState, ErrorState, Field, IconButton, Input, Pill, Select, Skeleton, Textarea, type Tone,
} from '../../crm/ui/primitives';
import { PAD, SELECT_TOUCH, StatusLine, TOUCH } from '../../crm/settings/parts';

interface ChangeResult {
  message: string;
  day?: string;
}

/** Status is never colour alone: each tone sits beside the status word. */
const STATUS_TONE: Record<Booking['status'], Tone> = {
  held: 'caution',
  awaiting_review: 'notice',
  confirmed: 'positive',
  expired: 'negative',
  released: 'neutral',
};

function dateAfter(date: string, days: number) {
  const value = new Date(date + 'T12:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function HoldForm({ halls, hall, today, onSaved }: { halls: Hall[]; hall: string; today: string; onSaved: (result: ChangeResult) => void }) {
  const { authedRequest } = useAuth();
  const [search, setSearch] = useState('');
  const [leads, setLeads] = useState<Conversation[]>([]);
  const [lookedUp, setLookedUp] = useState(false);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef({ body: '', id: '' });
  const ids = { search: useId(), lead: useId(), hall: useId(), start: useId(), end: useId(), hours: useId() };

  async function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearching(true);
    setError('');
    try {
      const response = await authedRequest((token) => listConversations({ token, kind: 'lead', search, limit: 25 }));
      const results = (response.data ?? []).filter((lead) => lead.contactId);
      setLeads(results);
      setSelected(results.length === 1 ? results[0].id : '');
      setLookedUp(true);
    } catch (err) {
      setError(errorMessage(err, 'Could not find leads.'));
    } finally {
      setSearching(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const body = {
      hallId: String(values.get('hallId')),
      conversationId: selected,
      start: String(values.get('start')),
      end: String(values.get('end')),
      holdHours: Number(values.get('holdHours')),
    };
    const key = JSON.stringify(body);
    if (attempt.current.body !== key) attempt.current = { body: key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await authedRequest((token) => holdSlot(token, { ...body, requestId: attempt.current.id }));
      onSaved({ message: 'Hall placed on hold.', day: body.start.slice(0, 10) });
    } catch (err) {
      setError(errorMessage(err, 'Could not hold this slot.'));
    } finally {
      setBusy(false);
    }
  }

  return <div className={cx('space-y-4 border-b border-line bg-surface-sunken/50 py-4', PAD)}>
    <form onSubmit={find} className="flex flex-wrap items-end gap-2">
      <div className="min-w-44 flex-1">
        <Field label="Find a lead" htmlFor={ids.search}>
          <Input id={ids.search} icon="search" value={search} onChange={(event) => setSearch(event.target.value)}
            maxLength={100} placeholder="Lead name or ID" className="max-sm:[&_input]:h-10" />
        </Field>
      </div>
      <Button type="submit" loading={searching} disabled={busy} className={TOUCH}>{searching ? 'Finding…' : 'Find leads'}</Button>
    </form>
    {lookedUp && !leads.length && <p className="text-dense text-fg-muted">No leads found. Create a lead in the CRM before placing a hold.</p>}
    <form className="space-y-4" onSubmit={submit}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Lead" htmlFor={ids.lead}>
          <Select id={ids.lead} value={selected} required className={SELECT_TOUCH}
            onChange={(event) => setSelected(event.target.value)}>
            <option value="">Choose a lead</option>
            {leads.map((lead) => <option key={lead.id} value={lead.id}>{lead.displayName || lead.leadId || 'Unnamed lead'}
              {lead.displayName && lead.leadId ? ' · ' + lead.leadId : ''}</option>)}
          </Select>
        </Field>
        <Field label="Hall" htmlFor={ids.hall}>
          <Select id={ids.hall} name="hallId" defaultValue={hall || halls[0]?.id} required className={SELECT_TOUCH}>
            {halls.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </Select>
        </Field>
        <Field label="Event starts" htmlFor={ids.start}>
          <Input id={ids.start} name="start" type="datetime-local" min={today + 'T00:00'} required className={cx('tnum', TOUCH)} />
        </Field>
        <Field label="Event ends" htmlFor={ids.end}>
          <Input id={ids.end} name="end" type="datetime-local" min={today + 'T00:00'} required className={cx('tnum', TOUCH)} />
        </Field>
        <Field label="Hold for (hours)" htmlFor={ids.hours}>
          <Input id={ids.hours} name="holdHours" type="number" min={1} max={168} defaultValue={24} required className={cx('tnum', TOUCH)} />
        </Field>
      </div>
      {error && <StatusLine tone="negative" role="alert">{error}</StatusLine>}
      <Button type="submit" variant="primary" icon="lock" loading={busy} disabled={searching || !selected} className={TOUCH}>
        {busy ? 'Saving…' : 'Place hold'}
      </Button>
    </form>
  </div>;
}

function QuoteForm({ booking, onSaved }: { booking: Booking; onSaved: (result: ChangeResult) => void }) {
  const { authedRequest } = useAuth();
  const [eligible, setEligible] = useState<DepositInvoice[]>([]);
  const [invoiceId, setInvoiceId] = useState('');
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const ids = { invoice: useId(), title: useId(), details: useId(), terms: useId(), total: useId() };

  useEffect(() => {
    let active = true;
    void authedRequest((token) => depositInvoices(token, booking.id)).then((response) => {
      if (active) setEligible(response.data ?? []);
    }).catch((err: unknown) => {
      if (active) setError(errorMessage(err, 'Could not load this lead’s invoices.'));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [authedRequest, booking.id, revision]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await authedRequest((token) => publishQuote(token, booking.id, {
        invoiceId: String(values.get('invoiceId')), title: String(values.get('title')),
        details: String(values.get('details')), terms: String(values.get('terms')), total: String(values.get('total')),
      }));
      onSaved({ message: 'Quote published. Copy the private link to share it.' });
    } catch (err) {
      setError(errorMessage(err, 'Could not publish this quote.'));
    } finally {
      setBusy(false);
    }
  }

  return <><form onSubmit={submit} className="mt-1 space-y-4 rounded-card border border-line bg-surface-sunken/50 p-3 sm:p-4">
    <p className="text-dense text-fg-muted">Use an issued invoice in Billing for the deposit only. The invoice must be linked to this lead.</p>
    <div className="grid gap-2">
      <Field label="Deposit invoice" htmlFor={ids.invoice}>
        <Select id={ids.invoice} name="invoiceId" required disabled={loading} value={invoiceId} className={SELECT_TOUCH}
          onChange={(event) => setInvoiceId(event.target.value)}>
          <option value="">{loading ? 'Loading invoices…' : 'Choose an invoice'}</option>
          {eligible.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.invoiceNumber} · {formatPaise(invoice.totalPaise)} · {invoice.status}</option>)}
        </Select>
      </Field>
      <div className="flex flex-wrap items-start gap-2">
        <Button size="sm" icon="receipt" onClick={() => setCreatingInvoice(true)} className={TOUCH}>Create deposit invoice</Button>
        <Button size="sm" variant="ghost" icon="refresh" onClick={() => { setLoading(true); setError(''); setRevision(revision + 1); }} className={TOUCH}>Refresh invoices</Button>
      </div>
    </div>
    <Field label="Quote title" htmlFor={ids.title}>
      <Input id={ids.title} name="title" minLength={2} maxLength={120} required className={TOUCH} />
    </Field>
    <Field label="Services and inclusions" htmlFor={ids.details}>
      <Textarea id={ids.details} name="details" rows={3} maxLength={4000} required />
    </Field>
    <Field label="Terms (optional)" htmlFor={ids.terms}>
      <Textarea id={ids.terms} name="terms" rows={2} maxLength={2500} />
    </Field>
    <Field label="Total quote (₹)" htmlFor={ids.total}>
      <Input id={ids.total} name="total" type="number" step="0.01" min="0.01" max="999999999.99" required className={cx('tnum max-w-56', TOUCH)} />
    </Field>
    {error && <StatusLine tone="negative" role="alert">{error}</StatusLine>}
    <Button type="submit" variant="primary" icon="send" loading={busy} disabled={loading || !invoiceId} className={TOUCH}>
      {busy ? 'Publishing…' : 'Publish private quote'}
    </Button>
  </form>
    {creatingInvoice && <InvoiceFormDialog
      venueLead={{ id: booking.conversationId, contactId: booking.contactId, name: booking.leadName ?? 'Lead' }}
      onClose={() => setCreatingInvoice(false)} onSaved={(invoice) => {
        setCreatingInvoice(false);
        if (invoice.status === 'draft') {
          setError('The deposit invoice was saved as a draft. Issue it in Billing, then refresh the list.');
        } else {
          setEligible((current) => [invoice, ...current]);
          setInvoiceId(invoice.id);
          setError('');
        }
      }} />}
  </>;
}

function BookingRow({ booking, zone, canManage, quotesAllowed = true, onSaved }: { booking: Booking; zone: string; canManage: boolean; quotesAllowed?: boolean; onSaved: (result: ChangeResult) => void }) {
  const { authedRequest } = useAuth();
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const linkId = useId();
  const { quote } = booking;
  const canChange = canManage && ['held', 'awaiting_review', 'expired'].includes(booking.status);
  const canConfirm = Boolean(quote?.acceptedAt && quote.depositPaidPaise >= quote.depositPaise);

  async function change(action: 'confirm' | 'release') {
    setPending(true);
    setError('');
    try {
      await authedRequest((token) => changeHold(token, booking.id, action));
      setReleaseOpen(false);
      onSaved({ message: action === 'confirm' ? 'Booking confirmed.' : 'Hold released.' });
    } catch (err) {
      setError(errorMessage(err, 'Could not update this booking.'));
    } finally {
      setPending(false);
    }
  }

  const hasActions = (canManage && quotesAllowed && booking.status === 'held' && !quote) || canChange;

  return <li className={cx('space-y-2.5 py-3.5', PAD)}>
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
      <div className="min-w-0 flex-1">
        <h3 className="text-dense font-medium text-fg">{booking.hallName} · {booking.leadName || 'Lead'}</h3>
        <p className="tnum mt-0.5 text-meta text-fg-muted">{formatEventTime(booking.startAt, zone)} – {formatEventTime(booking.endAt, zone)}</p>
      </div>
      <Pill tone={STATUS_TONE[booking.status] ?? 'neutral'}>{BOOKING_STATUS[booking.status]}</Pill>
    </div>
    {booking.status === 'held' && (
      <p className="tnum flex items-center gap-1.5 text-meta text-fg-muted">
        <Icon name="clock" size={13} className="shrink-0 text-fg-subtle" />
        Hold ends {formatEventTime(booking.holdUntil, zone)}
      </p>
    )}
    {quote && <div className="space-y-1.5 rounded-card border border-line px-3 py-2.5">
      <p className="text-dense text-fg"><strong className="font-medium">{quote.title}</strong> · {quote.acceptedAt ? 'Accepted' : 'Awaiting acceptance'} · <span className="tnum">{formatPaise(quote.totalPaise)}</span></p>
      <p className="tnum text-meta text-fg-muted">Deposit {formatPaise(quote.depositPaidPaise)} of {formatPaise(quote.depositPaise)} recorded
        {quote.invoiceNumber ? ' · Invoice ' + quote.invoiceNumber : ''}
        {quote.paymentPending ? ' · Awaiting provider verification' : ''}</p>
      {quote.linkState && <p className="text-meta text-fg-muted">Checkout {quote.linkState}. Manage or reconcile it in Billing.</p>}
      {!!quote.shareToken && <div className="pt-1">
        <Field label="Private quote link" htmlFor={linkId}>
          <Input id={linkId} readOnly value={shareUrl('/quote#' + quote.shareToken)} onFocus={(event) => event.currentTarget.select()}
            className={cx('font-code', TOUCH)} />
        </Field>
      </div>}
    </div>}
    {hasActions && <div className="flex flex-wrap gap-2">
      {canManage && quotesAllowed && booking.status === 'held' && !quote && <Button size="sm" icon="note" className={TOUCH}
        onClick={() => setQuoteOpen(!quoteOpen)} aria-expanded={quoteOpen}>Prepare quote</Button>}
      {canChange && quote && <Button size="sm" variant="primary" icon="check" disabled={pending || !canConfirm} className={TOUCH}
        onClick={() => void change('confirm')}>Approve and confirm</Button>}
      {canChange && <Button size="sm" variant="ghost" disabled={pending} className={TOUCH}
        onClick={() => setReleaseOpen(!releaseOpen)}>Release hold</Button>}
    </div>}
    {releaseOpen && <div className="flex flex-wrap items-center gap-2 rounded-card bg-caution-soft px-3 py-2.5">
      <Icon name="alert" size={15} className="shrink-0 text-caution" />
      <span className="min-w-0 flex-1 text-dense text-fg">Make this slot available to other leads?</span>
      <Button size="sm" variant="danger" loading={pending} onClick={() => void change('release')} className={TOUCH}>Release this slot</Button>
      <Button size="sm" onClick={() => setReleaseOpen(false)} className={TOUCH}>Keep hold</Button>
    </div>}
    {error && <StatusLine tone="negative" role="alert">{error}</StatusLine>}
    {quoteOpen && quotesAllowed && !quote && <QuoteForm booking={booking} onSaved={onSaved} />}
  </li>;
}

/** Placeholder rows shaped like bookings while the calendar loads. */
function BookingSkeleton() {
  return (
    <div role="status" className="divide-y divide-line">
      <span className="sr-only">Loading calendar…</span>
      {[0, 1, 2].map((index) => (
        <div key={index} className={cx('flex items-start justify-between gap-3 py-3.5', PAD)} style={{ opacity: 1 - index * 0.2 }}>
          <div className="space-y-1.5">
            <Skeleton className="h-3 w-48 rounded" />
            <Skeleton className="h-2.5 w-64 max-w-full rounded" />
          </div>
          <Skeleton className="h-5 w-16 rounded-[5px]" />
        </div>
      ))}
    </div>
  );
}

export default function VenueCalendar() {
  const { authedRequest, permissions } = useAuth();
  // Quotes and deposits are their own feature on top of venue bookings: without it the hold
  // still works, but there is no "Prepare quote" or deposit checkout to offer.
  const quotesAllowed = useFeature('quotes');
  const canManage = hasPermission(permissions, PERMISSIONS.INVOICES_MANAGE);
  const canAddHall = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  const [data, setData] = useState<Awaited<ReturnType<typeof calendar>>['data']>();
  const [day, setDay] = useState('');
  const [days, setDays] = useState(7);
  const [hall, setHall] = useState('');
  const [skip, setSkip] = useState(0);
  const [revision, setRevision] = useState(0);
  const [holding, setHolding] = useState(false);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [hallError, setHallError] = useState('');
  const [notice, setNotice] = useState('');
  const ids = { day: useId(), range: useId(), hall: useId(), hallName: useId() };

  useEffect(() => {
    let active = true;
    void authedRequest((token) => calendar(token, day, days, skip, hall)).then((response) => {
      if (active) { setData(response.data); setLoadError(''); }
    }).catch((err: unknown) => {
      if (active) setLoadError(errorMessage(err, 'Could not load the booking calendar.'));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [authedRequest, day, days, skip, hall, revision]);

  function pick(next: string) {
    setDay(next);
    setSkip(0);
    setLoading(true);
    setRevision((value) => value + 1);
  }

  function saved(result: ChangeResult) {
    setNotice(result.message);
    setHolding(false);
    if (result.day) { setDay(result.day); setSkip(0); setHall(''); }
    setRevision((value) => value + 1);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name'));
    setCreating(true);
    setHallError('');
    try {
      await authedRequest((token) => addHall(token, name));
      form.reset();
      saved({ message: name + ' added.' });
    } catch (err) {
      setHallError(errorMessage(err, 'Could not add the hall.'));
    } finally {
      setCreating(false);
    }
  }

  const hasHalls = !!data?.halls.length;

  return <section className="overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]" aria-labelledby="venue-calendar-heading">
    <header className={cx('flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-line py-3.5', PAD)}>
      <div className="min-w-0 flex-1 basis-60">
        <h2 id="venue-calendar-heading" className="text-body font-semibold text-fg">Venue bookings</h2>
        {data && <p className="mt-0.5 text-dense text-fg-muted">Calendar time zone · {data.timeZone}</p>}
      </div>
      {canManage && hasHalls && (
        <Button variant={holding ? 'secondary' : 'primary'} icon={holding ? 'x' : 'lock'} onClick={() => setHolding(!holding)}
          aria-expanded={holding} className={TOUCH}>
          {holding ? 'Close hold form' : 'Place a hold'}
        </Button>
      )}
    </header>

    {canManage && hasHalls && holding && data && <HoldForm halls={data.halls} hall={hall} today={data.today} onSaved={saved} />}

    {(notice || loadError) && <div className={cx('space-y-2 border-b border-line py-3', PAD)}>
      {notice && <StatusLine tone="positive" role="status">{notice}</StatusLine>}
      {loadError && <ErrorState message={loadError} />}
    </div>}

    {hasHalls && data && <div className={cx('flex flex-wrap items-end gap-2 border-b border-line py-3', PAD)}>
      <Field label="Starting date" htmlFor={ids.day}>
        <Input id={ids.day} type="date" value={day || data.startDate} onChange={(event) => pick(event.target.value)}
          className={cx('tnum w-40', TOUCH)} />
      </Field>
      <Field label="Range" htmlFor={ids.range}>
        <Select id={ids.range} value={days} className={cx('w-28', SELECT_TOUCH)} onChange={(event) => {
          setDays(Number(event.target.value)); setSkip(0); setLoading(true);
        }}><option value={1}>Day</option><option value={7}>Week</option><option value={31}>31 days</option></Select>
      </Field>
      <Field label="Hall" htmlFor={ids.hall}>
        <Select id={ids.hall} value={hall} className={cx('w-40', SELECT_TOUCH)} onChange={(event) => {
          setHall(event.target.value); setSkip(0); setLoading(true);
        }}><option value="">All halls</option>{data.halls.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</Select>
      </Field>
      <div className="flex items-center gap-1">
        <IconButton icon="chevronLeft" variant="secondary" label="Previous date range" className="max-sm:h-10 max-sm:w-10"
          onClick={() => pick(dateAfter(data.startDate, -days))} />
        <Button onClick={() => pick(data.today)} className={TOUCH}>Today</Button>
        <IconButton icon="chevronRight" variant="secondary" label="Next date range" className="max-sm:h-10 max-sm:w-10"
          onClick={() => pick(dateAfter(data.startDate, days))} />
      </div>
      <Button variant="ghost" icon="refresh" onClick={() => pick(data.startDate)} className={TOUCH}>Refresh</Button>
    </div>}

    {loading && <BookingSkeleton />}
    {!loading && !loadError && data && (!data.halls.length
      ? <EmptyState compact icon="building" title="No halls yet" body="Add your first hall to start taking bookings." />
      : !data.bookings.length
        ? <EmptyState compact icon="calendar" title="Nothing booked" body="No bookings or holds for the selected dates." />
        : <ul className="divide-y divide-line">{data.bookings.map((booking) =>
          <BookingRow quotesAllowed={quotesAllowed} key={booking.id} booking={booking} zone={data.timeZone} canManage={canManage} onSaved={saved} />)}</ul>)}

    {!loading && !loadError && (skip > 0 || data?.hasMore) && <div className={cx('flex flex-wrap justify-end gap-2 border-t border-line py-3', PAD)}>
      <Button size="sm" icon="chevronLeft" disabled={!skip} onClick={() => { setSkip(skip - 50); setLoading(true); }} className={TOUCH}>Previous bookings</Button>
      <Button size="sm" iconRight="chevronRight" disabled={!data?.hasMore} onClick={() => { setSkip(skip + 50); setLoading(true); }} className={TOUCH}>More bookings</Button>
    </div>}

    {canAddHall && <details className="group/hall border-t border-line">
      <summary className={cx('flex min-h-11 cursor-pointer list-none items-center gap-2 py-2.5 text-dense font-medium text-fg-muted transition-colors duration-150 hover:bg-surface-hover hover:text-fg',
        '[&::-webkit-details-marker]:hidden', PAD)}>
        <Icon name="plus" size={15} className="shrink-0" />
        Add a hall
        <Icon name="chevronDown" size={15} className="ml-auto shrink-0 text-fg-subtle transition-transform duration-200 group-open/hall:rotate-180" />
      </summary>
      <div className={cx('space-y-2 pb-4 pt-1', PAD)}>
        <form className="flex flex-wrap items-end gap-2" onSubmit={create}>
          <div className="min-w-44 flex-1">
            <Field label="Hall name" htmlFor={ids.hallName}>
              <Input id={ids.hallName} name="name" minLength={2} maxLength={80} required className={TOUCH} />
            </Field>
          </div>
          <Button type="submit" loading={creating} className={TOUCH}>Add hall</Button>
        </form>
        {hallError && <StatusLine tone="negative" role="alert">{hallError}</StatusLine>}
      </div>
    </details>}
  </section>;
}
