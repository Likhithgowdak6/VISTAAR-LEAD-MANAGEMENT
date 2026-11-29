import { type FormEvent, useEffect, useRef, useState } from 'react';
import { listConversations } from '../../api/endpoints';
import { addHall, type Booking, BOOKING_STATUS, calendar, changeHold, depositInvoices, type DepositInvoice, formatEventTime, formatPaise, type Hall, holdSlot, publishQuote, shareUrl } from '../../api/venue';
import { useAuth } from '../../auth/AuthContext';
import { useFeature } from '../../lib/features';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { type Conversation } from '../../types';
import InvoiceFormDialog from '../billing/InvoiceFormDialog';
import { errorMessage } from '../types';
import { alert, field, muted, panel, primary, secondary } from './styles';

interface ChangeResult {
  message: string;
  day?: string;
}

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

  return <div className="space-y-3 pt-3">
    <form onSubmit={find} className="flex flex-wrap items-end gap-2">
      <label className="min-w-36 flex-1 text-sm">Find a lead
        <input className={field} value={search} onChange={(event) => setSearch(event.target.value)}
          maxLength={100} placeholder="Lead name or ID" />
      </label>
      <button className={secondary} disabled={searching || busy}>{searching ? 'Finding…' : 'Find leads'}</button>
    </form>
    {lookedUp && !leads.length && <p className={muted}>No leads found. Create a lead in the CRM before placing a hold.</p>}
    <form className="space-y-3" onSubmit={submit}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-sm">Lead<select className={field} value={selected} required
          onChange={(event) => setSelected(event.target.value)}>
          <option value="">Choose a lead</option>
          {leads.map((lead) => <option key={lead.id} value={lead.id}>{lead.displayName || lead.leadId || 'Unnamed lead'}
            {lead.displayName && lead.leadId ? ' · ' + lead.leadId : ''}</option>)}
        </select></label>
        <label className="text-sm">Hall<select className={field} name="hallId" defaultValue={hall || halls[0]?.id} required>
          {halls.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select></label>
        <label className="text-sm">Event starts<input className={field} name="start" type="datetime-local" min={today + 'T00:00'} required /></label>
        <label className="text-sm">Event ends<input className={field} name="end" type="datetime-local" min={today + 'T00:00'} required /></label>
        <label className="text-sm">Hold for (hours)<input className={field} name="holdHours" type="number" min={1} max={168} defaultValue={24} required /></label>
      </div>
      {error && <p className={alert} role="alert">{error}</p>}
      <button className={primary} disabled={busy || searching || !selected}>{busy ? 'Saving…' : 'Place hold'}</button>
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

  return <><form onSubmit={submit} className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
    <p className={muted}>Use an issued invoice in Billing for the deposit only. The invoice must be linked to this lead.</p>
    <label className="block text-sm">Deposit invoice
      <select className={field} name="invoiceId" required disabled={loading} value={invoiceId}
        onChange={(event) => setInvoiceId(event.target.value)}>
        <option value="">{loading ? 'Loading invoices…' : 'Choose an invoice'}</option>
        {eligible.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.invoiceNumber} · {formatPaise(invoice.totalPaise)} · {invoice.status}</option>)}
      </select>
    </label>
    <div className="flex flex-wrap items-start gap-2">
      <button className={secondary} type="button" onClick={() => setCreatingInvoice(true)}>Create deposit invoice</button>
      <button className={secondary} type="button" onClick={() => { setLoading(true); setError(''); setRevision(revision + 1); }}>Refresh invoices</button>
    </div>
    <label className="block text-sm">Quote title<input className={field} name="title" minLength={2} maxLength={120} required /></label>
    <label className="block text-sm">Services and inclusions<textarea className={field} name="details" rows={3} maxLength={4000} required /></label>
    <label className="block text-sm">Terms (optional)<textarea className={field} name="terms" rows={2} maxLength={2500} /></label>
    <label className="block text-sm">Total quote (₹)<input className={field} name="total" type="number" step="0.01" min="0.01" max="999999999.99" required /></label>
    {error && <p className={alert} role="alert">{error}</p>}
    <button className={primary} disabled={loading || busy || !invoiceId}>{busy ? 'Publishing…' : 'Publish private quote'}</button>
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

  return <li className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h3 className="font-semibold">{booking.hallName} · {booking.leadName || 'Lead'}</h3>
        <p className={muted}>{formatEventTime(booking.startAt, zone)} – {formatEventTime(booking.endAt, zone)}</p></div>
      <span className="rounded bg-slate-100 px-2 py-1 text-xs font-medium dark:bg-slate-800">{BOOKING_STATUS[booking.status]}</span>
    </div>
    {booking.status === 'held' && <p className={muted}>Hold ends {formatEventTime(booking.holdUntil, zone)}</p>}
    {quote && <div className="space-y-1">
      <p className="text-sm"><strong>{quote.title}</strong> · {quote.acceptedAt ? 'Accepted' : 'Awaiting acceptance'} · {formatPaise(quote.totalPaise)}</p>
      <p className={muted}>Deposit {formatPaise(quote.depositPaidPaise)} of {formatPaise(quote.depositPaise)} recorded
        {quote.invoiceNumber ? ' · Invoice ' + quote.invoiceNumber : ''}
        {quote.paymentPending ? ' · Awaiting provider verification' : ''}</p>
      {quote.linkState && <p className={muted}>Checkout {quote.linkState}. Manage or reconcile it in Billing.</p>}
      {!!quote.shareToken && <label className="block text-sm">Private quote link
        <input className={field} readOnly value={shareUrl('/quote#' + quote.shareToken)} onFocus={(event) => event.currentTarget.select()} />
      </label>}
    </div>}
    <div className="flex flex-wrap gap-2">
      {canManage && quotesAllowed && booking.status === 'held' && !quote && <button className={secondary} type="button"
        onClick={() => setQuoteOpen(!quoteOpen)} aria-expanded={quoteOpen}>Prepare quote</button>}
      {canChange && quote && <button className={primary} type="button" disabled={pending || !canConfirm}
        onClick={() => void change('confirm')}>Approve and confirm</button>}
      {canChange && <button className={secondary} type="button" disabled={pending}
        onClick={() => setReleaseOpen(!releaseOpen)}>Release hold</button>}
    </div>
    {releaseOpen && <div className="flex flex-wrap items-center gap-2">
      <span className={muted}>Make this slot available to other leads?</span>
      <button type="button" className={primary} disabled={pending} onClick={() => void change('release')}>Release this slot</button>
      <button type="button" className={secondary} onClick={() => setReleaseOpen(false)}>Keep hold</button>
    </div>}
    {error && <p role="alert" className={alert}>{error}</p>}
    {quoteOpen && quotesAllowed && !quote && <QuoteForm booking={booking} onSaved={onSaved} />}
  </li>;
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

  return <section className={panel} aria-labelledby="venue-calendar-heading">
    <h2 id="venue-calendar-heading" className="text-lg font-semibold">Venue bookings</h2>
    {data && <p className={muted}>Calendar time zone · {data.timeZone}</p>}
    {notice && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{notice}</p>}
    {loadError && <p role="alert" className={alert}>{loadError}</p>}
    {canAddHall && <details>
      <summary className="cursor-pointer text-sm font-semibold">Add a hall</summary>
      <form className="flex flex-wrap items-end gap-2 pt-2" onSubmit={create}>
        <label className="flex-1 text-sm">Hall name<input name="name" className={field} minLength={2} maxLength={80} required /></label>
        <button className={secondary} disabled={creating}>Add hall</button>
      </form>
      {hallError && <p role="alert" className={alert}>{hallError}</p>}
    </details>}
    {canManage && !!data?.halls.length && <div>
      <button type="button" className={primary} onClick={() => setHolding(!holding)} aria-expanded={holding}>
        {holding ? 'Close hold form' : 'Place a hold'}
      </button>
      {holding && <HoldForm halls={data.halls} hall={hall} today={data.today} onSaved={saved} />}
    </div>}
    {!!data?.halls.length && <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">Starting date<input className={field} type="date" value={day || data.startDate}
        onChange={(event) => pick(event.target.value)} /></label>
      <label className="text-sm">Range<select className={field} value={days} onChange={(event) => {
        setDays(Number(event.target.value)); setSkip(0); setLoading(true);
      }}><option value={1}>Day</option><option value={7}>Week</option><option value={31}>31 days</option></select></label>
      <label className="text-sm">Hall<select className={field} value={hall} onChange={(event) => {
        setHall(event.target.value); setSkip(0); setLoading(true);
      }}><option value="">All halls</option>{data.halls.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
      <button type="button" className={secondary} onClick={() => pick(dateAfter(data.startDate, -days))} aria-label="Previous date range">‹</button>
      <button type="button" className={secondary} onClick={() => pick(data.today)}>Today</button>
      <button type="button" className={secondary} onClick={() => pick(dateAfter(data.startDate, days))} aria-label="Next date range">›</button>
      <button type="button" className={secondary} onClick={() => pick(data.startDate)}>Refresh</button>
    </div>}
    {loading && <p className={muted} role="status">Loading calendar…</p>}
    {!loading && !loadError && data && (!data.halls.length ? <p className={muted}>Add your first hall to start taking bookings.</p>
      : !data.bookings.length ? <p className={muted}>No bookings or holds for the selected dates.</p>
        : <ul className="space-y-2">{data.bookings.map((booking) =>
          <BookingRow quotesAllowed={quotesAllowed} key={booking.id} booking={booking} zone={data.timeZone} canManage={canManage} onSaved={saved} />)}</ul>)}
    {!loading && !loadError && (skip > 0 || data?.hasMore) && <div className="flex gap-2">
      <button type="button" className={secondary} disabled={!skip} onClick={() => { setSkip(skip - 50); setLoading(true); }}>Previous bookings</button>
      <button type="button" className={secondary} disabled={!data?.hasMore} onClick={() => { setSkip(skip + 50); setLoading(true); }}>More bookings</button>
    </div>}
  </section>;
}
