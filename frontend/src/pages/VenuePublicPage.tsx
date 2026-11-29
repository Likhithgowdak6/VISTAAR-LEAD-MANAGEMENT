import { type FormEvent, useEffect, useRef, useState } from 'react';
import { BOOKING_STATUS, formInfo, formatEventTime, formatPaise, type PublicQuote, submitEnquiry, fetchPublicQuote } from '../api/venue';
import { alert, field, muted, panel, primary, secondary } from '../components/venue/styles';
import { errorMessage } from '../components/types';

const usePrivatePage = () => {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
};

export function PublicEnquiryPage() {
  usePrivatePage();
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const id = params.get('form') ?? '';
  const source = (params.get('source') ?? '').replace(/[^\p{L}\p{N}_. -]/gu, '').slice(0, 120);
  const [info, setInfo] = useState<{ businessName: string; today: string }>();
  const [received, setReceived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef('');

  useEffect(() => {
    let active = true;
    if (!/^[A-Za-z0-9_-]{32}$/.test(id)) return;
    void formInfo(id).then((response) => {
      if (active) setInfo(response.data);
    }).catch((err: unknown) => {
      if (active) setError(errorMessage(err, 'This enquiry form is unavailable.'));
    });
    return () => { active = false; };
  }, [id]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || received) return;
    const values = new FormData(event.currentTarget);
    requestId.current ||= crypto.randomUUID();
    setBusy(true);
    setError('');
    try {
      await submitEnquiry(id, {
        requestId: requestId.current,
        name: String(values.get('name') ?? ''),
        phone: String(values.get('phone') ?? ''),
        eventDate: String(values.get('eventDate') ?? ''),
        guestCount: Number(values.get('guestCount')),
        budget: String(values.get('budget') ?? ''),
        details: String(values.get('details') ?? ''),
        website: String(values.get('website') ?? ''),
        consent: values.get('consent') === 'on',
        source,
      });
      setReceived(true);
    } catch (err) {
      setError(errorMessage(err, 'We could not receive your enquiry. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return <main className="mx-auto max-w-xl p-4 text-slate-900 dark:text-slate-100">
    <section className={panel}>
      <h1 className="text-xl font-bold">{info ? 'Enquire with ' + info.businessName : 'Event enquiry'}</h1>
      {error && <p className={alert} role="alert">{error}</p>}
      {!info && !error && <p className={muted}>{id.length === 32 ? 'Loading form…' : 'This enquiry form is unavailable.'}</p>}
      {received ? <p role="status">Your enquiry was received. The venue can contact you using the number you provided.</p>
        : info && <form onSubmit={submit} className="space-y-3">
          <label className="block text-sm">Your name<input className={field} name="name" autoComplete="name" minLength={2} maxLength={120} required /></label>
          <label className="block text-sm">Phone with country code<input className={field} name="phone" type="tel" placeholder="+91" autoComplete="tel" minLength={8} maxLength={30} required /></label>
          <label className="block text-sm">Event date<input className={field} name="eventDate" type="date" min={info.today} required /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">Guests<input className={field} name="guestCount" type="number" min={1} max={100000} required /></label>
            <label className="text-sm">Budget (₹)<input className={field} name="budget" type="number" min={0} max={999999999.99} step="0.01" required /></label>
          </div>
          <label className="block text-sm">Event details (optional)<textarea className={field} name="details" rows={2} maxLength={1000} /></label>
          <div aria-hidden="true" className="absolute left-[-10000px] h-px w-px overflow-hidden">
            <label>Website<input name="website" maxLength={120} tabIndex={-1} autoComplete="off" /></label>
          </div>
          <label className="flex items-start gap-2 text-sm"><input name="consent" type="checkbox" required />I agree that {info.businessName} can contact me about this enquiry.</label>
          <button className={primary} disabled={busy}>{busy ? 'Sending…' : 'Send enquiry'}</button>
        </form>}
    </section>
  </main>;
}

export function CustomerQuotePage() {
  usePrivatePage();
  const [token] = useState(() => window.location.hash.slice(1));
  const [data, setData] = useState<PublicQuote>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    void fetchPublicQuote(token, 'view').then((response) => {
      if (active) setData(response.data);
    }).catch((err: unknown) => {
      if (active) setError(errorMessage(err, 'This quote is unavailable.'));
    });
    return () => { active = false; };
  }, [token]);

  async function act(action: 'view' | 'accept' | 'checkout') {
    setBusy(true);
    setError('');
    try {
      const response = await fetchPublicQuote(token, action);
      setData(response.data);
    } catch (err) {
      setError(errorMessage(err, 'This action could not be completed.'));
    } finally {
      setBusy(false);
    }
  }

  const quote = data?.quote;
  return <main className="mx-auto max-w-2xl p-4 text-slate-900 dark:text-slate-100 sm:py-10">
    <section className={panel}>
      {data && quote ? <>
        <p className={muted}>{data.businessName}</p>
        <h1 className="text-2xl font-bold">{quote.title}</h1>
        <p>{data.hallName} · {formatEventTime(data.startAt, data.timeZone)} – {formatEventTime(data.endAt, data.timeZone)}</p>
        <p className="font-medium">{BOOKING_STATUS[data.status]}</p>
        {data.status === 'held' && <p className={muted}>Hold ends {formatEventTime(data.holdUntil, data.timeZone)} ({data.timeZone})</p>}
        <p className="whitespace-pre-wrap break-words">{quote.details}</p>
        {quote.terms && <div><h2 className="font-semibold">Terms</h2><p className="whitespace-pre-wrap break-words">{quote.terms}</p></div>}
        <dl className="space-y-1 border-t border-slate-200 pt-3 dark:border-slate-700">
          <div className="flex justify-between gap-3"><dt>Total quote</dt><dd>{formatPaise(quote.totalPaise)}</dd></div>
          <div className="flex justify-between gap-3"><dt>Deposit required</dt><dd>{formatPaise(quote.depositPaise)}</dd></div>
          <div className="flex justify-between gap-3"><dt>Deposit recorded</dt><dd>{formatPaise(quote.depositPaidPaise)}</dd></div>
        </dl>
        {quote.acceptedAt && <p>Quote accepted. {data.status === 'confirmed' ? 'The venue has confirmed your booking.' : 'The venue confirms the booking after reviewing the deposit.'}</p>}
        {quote.paymentPending && <p role="status">Payment received by the provider and awaiting verification.</p>}
        <div className="flex flex-wrap gap-2">
          {data.status === 'held' && !quote.acceptedAt && <button type="button" className={primary} disabled={busy} onClick={() => void act('accept')}>Accept quote</button>}
          {data.status === 'held' && quote.acceptedAt && quote.depositPaidPaise < quote.depositPaise && !quote.paymentPending && (
            quote.paymentUrl ? <a className={primary} href={quote.paymentUrl} rel="noreferrer" target="_blank">
              Pay deposit with Razorpay
            </a> : <button type="button" className={primary} disabled={busy} onClick={() => void act('checkout')}>Continue to deposit</button>
          )}
          <button type="button" className={secondary} disabled={busy} onClick={() => void act('view')}>Refresh status</button>
        </div>
      </> : <h1 className="text-xl font-bold">Customer quote</h1>}
      {!data && !error && <p className={muted}>{/^[A-Za-z0-9_-]{43}$/.test(token) ? 'Loading quote…' : 'This quote is unavailable.'}</p>}
      {error && <p role="alert" className={alert}>{error}</p>}
    </section>
  </main>;
}
