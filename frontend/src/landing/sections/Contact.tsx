/**
 * Demo booking and enquiries. Success is only shown after the server confirms the enquiry was
 * stored; a failure keeps everything typed and can be retried with the same request id, so a
 * retry can never create a second enquiry.
 */
import { type FormEvent, useMemo, useState } from 'react';

import { ApiError } from '../../api/client';
import { newRequestId, submitInquiry, type InquiryPayload } from '../api';
import { BUSINESS_TYPES } from '../content';
import { signupOpen } from '../access';
import { needsLine, priceLine, recommend } from '../pricing/engine';
import { type InquiryKind, useLanding } from '../store';
import { Arrow, Icon, Words } from '../ui';
import { cx } from '../util';

const KINDS: { value: InquiryKind; label: string }[] = [
  { value: 'demo', label: 'Book a demo' },
  { value: 'registration', label: 'Request access' },
  { value: 'pricing', label: 'Pricing' },
  { value: 'custom_plan', label: 'A custom plan' },
  { value: 'general', label: 'Something else' },
];
const TEAM_SIZES: InquiryPayload['teamSize'][] = ['1', '2-5', '6-15', '16-50', '51+'];

type Field = 'name' | 'businessName' | 'email' | 'phone' | 'teamSize' | 'consent';

const EMPTY = { name: '', businessName: '', email: '', phone: '', teamSize: '' as InquiryPayload['teamSize'] | '', industry: '', message: '', website: '' };

export default function Contact() {
  const contact = useLanding((s) => s.contact);
  const builder = useLanding((s) => s.builder);
  const billing = useLanding((s) => s.billing);
  const catalog = useLanding((s) => s.catalog);
  const signup = useLanding((s) => s.signup);
  const [kind, setKind] = useState<InquiryKind>('demo');
  const [plan, setPlan] = useState<InquiryPayload['interestedPlan']>('undecided');
  const [attachPlan, setAttachPlan] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const [failure, setFailure] = useState('');
  const [reference, setReference] = useState('');
  const [requestId, setRequestId] = useState(newRequestId);

  // Another section asked to open the form in a particular way. Adjusted during render (not in
  // an effect) so the form never paints once with the old choice.
  const [seenNonce, setSeenNonce] = useState(contact.nonce);
  if (contact.nonce !== seenNonce) {
    setSeenNonce(contact.nonce);
    setKind(contact.kind);
    setPlan(contact.plan);
    setAttachPlan(contact.attachPlan);
    if (status === 'sent') {
      setStatus('idle');
      setRequestId(newRequestId());
    }
  }

  const needs = builder.requirements;
  const recommendation = useMemo(() => recommend(needs, catalog), [needs, catalog]);
  // "Request access" is offered when self-serve sign-up is closed, or when asked for directly.
  const kinds = KINDS.filter((option) => option.value !== 'registration' || kind === 'registration' || !signupOpen(signup));

  const set = (key: keyof typeof EMPTY) => (value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    // Editing after a failure keeps the request id: if the failed attempt did reach the server,
    // the retry returns that enquiry instead of filing a second one.
    if (status === 'failed') setStatus('idle');
  };

  const validate = () => {
    const next: Partial<Record<Field, string>> = {};
    if (form.name.trim().length < 2) next.name = 'Enter your full name.';
    if (form.businessName.trim().length < 2) next.businessName = 'Enter your business name.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(form.email.trim())) next.email = 'Enter a valid email, like name@business.com.';
    if (!/^\+?[\d ()-]{8,30}$/.test(form.phone.trim()) || form.phone.replace(/\D/g, '').length < 10) next.phone = 'Enter a phone number with at least 10 digits.';
    if (!form.teamSize) next.teamSize = 'Choose your team size.';
    if (!consent) next.consent = 'Please agree to be contacted about your enquiry.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (status === 'sending') return;
    if (!validate()) {
      const first = event.currentTarget.querySelector<HTMLElement>('[aria-invalid="true"]');
      first?.focus();
      return;
    }
    setStatus('sending');
    setFailure('');
    const payload: InquiryPayload = {
      requestId, kind, name: form.name.trim(), businessName: form.businessName.trim(), email: form.email.trim(),
      phone: form.phone.trim(), teamSize: form.teamSize as InquiryPayload['teamSize'], industry: form.industry,
      interestedPlan: attachPlan && plan === 'undecided' ? 'custom' : plan, message: form.message.trim(), page: window.location.pathname + '#contact',
      website: form.website, consent: true,
      ...(attachPlan ? {
        plan: {
          billing,
          requirements: { users: needs.users, whatsappAccounts: needs.whatsappAccounts, aiRequests: needs.aiRequests },
          features: needs.features,
          recommendedPlan: recommendation.plan?.key ?? 'custom',
          recommendation: recommendation.reason.slice(0, 300),
        },
      } : {}),
    };
    try {
      const response = await submitInquiry(payload);
      if (!response.data?.received) throw new Error('not received');
      setReference(response.data.reference);
      setStatus('sent');
      setForm(EMPTY);
      setConsent(false);
    } catch (error) {
      setStatus('failed');
      setFailure(error instanceof ApiError && error.status === 429
        ? 'Too many attempts from this connection. Please wait a few minutes and try again.'
        : error instanceof ApiError && error.status === 400
          ? error.message || 'Please check the highlighted fields.'
          : 'We could not send your enquiry. Nothing was lost - please try again.');
    }
  };

  const fieldProps = (key: Field) => ({
    'aria-invalid': errors[key] ? true : undefined,
    'aria-describedby': errors[key] ? `err-${key}` : undefined,
  });
  const errorFor = (field: Field) => (errors[field] ? <p id={`err-${field}`} className="mt-1.5 text-sm" style={{ color: 'oklch(0.8 0.13 25)' }}>{errors[field]}</p> : null);

  return (
    <section id="contact" data-tone="dark" className="vl-section vl-grain relative overflow-hidden" aria-labelledby="contact-title">
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[40rem] opacity-80" style={{ background: 'radial-gradient(40rem 22rem at 20% 0%, oklch(0.6 0.2 260 / 0.25), transparent 70%)' }} />
      <div className="vl-wrap relative grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div>
          <Words as="h2" id="contact-title" text="Let's set it up around your business." className="vl-display vl-h2" />
          <p className="vl-lede mt-5" data-reveal>Book a walkthrough, ask about pricing, or send us the plan you built. A person from our team replies.</p>
          <ul className="mt-8 grid grid-cols-1 gap-4" data-reveal>
            {[
              ['calendar', 'A demo on your own use case', 'We show the CRM with leads and chats that look like yours.'],
              ['rupee', 'Your custom plan, attached', 'Built a plan above? It is included with your enquiry automatically.'],
              ['shield', 'Your details stay private', 'Stored encrypted and used only to reply to you.'],
            ].map(([icon, title, text]) => (
              <li key={title} className="flex gap-4">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl" style={{ background: 'var(--signal-soft)', color: 'oklch(0.85 0.1 255)' }}><Icon name={icon} /></span>
                <span><span className="block font-semibold">{title}</span><span className="block text-[0.95rem]" style={{ color: 'var(--text-2)' }}>{text}</span></span>
              </li>
            ))}
          </ul>
        </div>

        <div className="vl-panel p-6 sm:p-8" style={{ background: 'oklch(0.19 0.028 268 / 0.85)' }}>
          {status === 'sent' ? (
            <div className="vl-pop py-10 text-center" role="status">
              <span className="mx-auto grid h-16 w-16 place-items-center rounded-full" style={{ background: 'oklch(0.84 0.15 165 / 0.15)', color: 'var(--mint)' }}><Icon name="check" size={30} strokeWidth={2.2} /></span>
              <p className="vl-display mt-5 text-3xl">Thank you - it's with us.</p>
              <p className="mx-auto mt-3 max-w-sm" style={{ color: 'var(--text-2)' }}>We have your enquiry (reference <span className="font-semibold" style={{ color: 'var(--text)' }}>{reference}</span>) and will get back to you.</p>
              <button type="button" className="vl-btn vl-btn-ghost mt-8" onClick={() => { setStatus('idle'); setRequestId(newRequestId()); }}>Send another enquiry</button>
            </div>
          ) : (
            <form onSubmit={submit} noValidate aria-label="Contact form">
              <fieldset>
                <legend className="vl-label">What can we help with?</legend>
                <div className="flex flex-wrap gap-2">
                  {kinds.map((option) => (
                    <button key={option.value} type="button" aria-pressed={kind === option.value} className="vl-chip"
                      onClick={() => { setKind(option.value); if (option.value === 'custom_plan') setAttachPlan(true); }}>{option.label}</button>
                  ))}
                </div>
              </fieldset>

              <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div><label className="vl-label" htmlFor="c-name">Full name</label><input id="c-name" className="vl-input" autoComplete="name" value={form.name} onChange={(e) => set('name')(e.target.value)} {...fieldProps('name')} />{errorFor('name')}</div>
                <div><label className="vl-label" htmlFor="c-biz">Business name</label><input id="c-biz" className="vl-input" autoComplete="organization" value={form.businessName} onChange={(e) => set('businessName')(e.target.value)} {...fieldProps('businessName')} />{errorFor('businessName')}</div>
                <div><label className="vl-label" htmlFor="c-email">Business email</label><input id="c-email" type="email" className="vl-input" autoComplete="email" inputMode="email" value={form.email} onChange={(e) => set('email')(e.target.value)} {...fieldProps('email')} />{errorFor('email')}</div>
                <div><label className="vl-label" htmlFor="c-phone">Phone (with country code)</label><input id="c-phone" type="tel" className="vl-input" autoComplete="tel" inputMode="tel" placeholder="+91 98765 43210" value={form.phone} onChange={(e) => set('phone')(e.target.value)} {...fieldProps('phone')} />{errorFor('phone')}</div>
                <div><label className="vl-label" htmlFor="c-team">Team size</label>
                  <select id="c-team" className="vl-input" value={form.teamSize} onChange={(e) => set('teamSize')(e.target.value)} {...fieldProps('teamSize')}>
                    <option value="">Choose…</option>{TEAM_SIZES.map((size) => <option key={size} value={size}>{size === '1' ? 'Just me' : `${size} people`}</option>)}
                  </select>{errorFor('teamSize')}
                </div>
                <div><label className="vl-label" htmlFor="c-industry">Industry</label>
                  <select id="c-industry" className="vl-input" value={form.industry} onChange={(e) => set('industry')(e.target.value)}>
                    <option value="">Choose…</option>{BUSINESS_TYPES.map((type) => <option key={type.id} value={type.label}>{type.label}</option>)}
                  </select>
                </div>
                <div className="sm:col-span-2"><label className="vl-label" htmlFor="c-plan">Interested plan</label>
                  <select id="c-plan" className="vl-input" value={plan} onChange={(e) => { const value = e.target.value as InquiryPayload['interestedPlan']; setPlan(value); if (value === 'custom') setAttachPlan(true); }}>
                    <option value="undecided">Not sure yet</option>
                    {catalog.plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                    <option value="custom">The plan I built</option>
                  </select>
                </div>
              </div>

              {attachPlan ? (
                <div className="vl-pop mt-4 rounded-2xl p-4" style={{ background: 'var(--signal-soft)', border: '1px solid oklch(0.68 0.185 255 / 0.35)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold">The plan you built is attached</p>
                    <p className="text-sm font-semibold">{recommendation.plan ? `${recommendation.plan.name} · ${priceLine(recommendation.plan, billing)}` : 'A custom plan'}</p>
                  </div>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-2)' }}>
                    {needsLine(needs)}{needs.features.length ? ` · ${needs.features.map((key) => catalog.features.find((f) => f.key === key)?.label ?? key).join(', ')}` : ''}
                  </p>
                  <button type="button" className="mt-2 text-xs font-semibold underline-offset-2 hover:underline" style={{ color: 'oklch(0.85 0.1 255)' }} onClick={() => { setAttachPlan(false); setPlan('undecided'); }}>Remove plan from enquiry</button>
                </div>
              ) : null}

              <div className="mt-4"><label className="vl-label" htmlFor="c-msg">Anything else we should know? <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>(optional)</span></label>
                <textarea id="c-msg" className="vl-input" maxLength={2000} value={form.message} onChange={(e) => set('message')(e.target.value)} />
              </div>

              {/* Honeypot: invisible to people, irresistible to bots. */}
              <div aria-hidden="true" className="absolute left-[-9999px] h-px w-px overflow-hidden">
                <label htmlFor="c-website">Website</label>
                <input id="c-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set('website')(e.target.value)} />
              </div>

              <label className="mt-5 flex cursor-pointer items-start gap-3 text-sm" style={{ color: 'var(--text-2)' }}>
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[var(--signal)]" checked={consent}
                  onChange={(e) => { setConsent(e.target.checked); setErrors((c) => ({ ...c, consent: undefined })); }} {...fieldProps('consent')} />
                I agree to VISTAAR CRM contacting me by email, phone or WhatsApp about this enquiry.
              </label>
              {errorFor('consent')}

              {status === 'failed' ? <p role="alert" className="vl-pop mt-4 rounded-xl px-4 py-3 text-sm" style={{ background: 'oklch(0.72 0.17 15 / 0.14)', color: 'oklch(0.88 0.08 20)' }}>{failure}</p> : null}

              <div className="mt-6 flex flex-wrap items-center gap-4">
                <button type="submit" className={cx('vl-btn vl-btn-primary', status === 'sending' && 'cursor-wait')} disabled={status === 'sending'}>
                  {status === 'sending' ? <><span className="h-4 w-4 rounded-full border-2 border-white/40 border-t-white" style={{ animation: 'vl-spin 0.8s linear infinite' }} aria-hidden="true" /> Sending…</> : <>{kind === 'demo' ? 'Book my demo' : kind === 'registration' ? 'Request access' : 'Send enquiry'} <Arrow /></>}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
