/**
 * A sandbox of the CRM running entirely in the browser on sample data. Changing a lead's stage in
 * one module shows up in every other, because they share one in-memory state. Nothing is saved or
 * sent anywhere.
 */
import { type DragEvent, useEffect, useMemo, useRef, useState } from 'react';

import {
  ANALYTICS, ASSISTANT_QUESTIONS, CHATS, FB_FORM, REMINDERS, SAMPLE_INCOMING, SEED_LEADS, STAGES, TEAM,
  type ChatMessage, type DemoLead, type Stage,
} from '../demoData';
import { prefersReducedMotion } from '../motion';
import { Counter, Icon, Words } from '../ui';
import { cx } from '../util';

type ModuleId = 'dashboard' | 'leads' | 'whatsapp' | 'assistant' | 'leadads' | 'pipeline' | 'analytics' | 'reminders';
const MODULE_LIST: { id: ModuleId; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { id: 'leads', label: 'Leads', icon: 'leads' },
  { id: 'whatsapp', label: 'WhatsApp inbox', icon: 'whatsapp' },
  { id: 'assistant', label: 'AI assistant', icon: 'sparkle' },
  { id: 'leadads', label: 'Facebook Lead Ads', icon: 'facebook' },
  { id: 'pipeline', label: 'Sales pipeline', icon: 'kanban' },
  { id: 'analytics', label: 'Analytics', icon: 'chart' },
  { id: 'reminders', label: 'Reminders', icon: 'bell' },
];

const STAGE_TINT: Record<Stage, string> = {
  'New Lead': 'oklch(0.55 0.15 255)', Contacted: 'oklch(0.55 0.13 220)', Interested: 'oklch(0.55 0.18 292)',
  Negotiation: 'oklch(0.6 0.15 70)', Converted: 'oklch(0.55 0.14 160)',
};
const lakh = (paise: number) => `₹${(paise / 1_00_000_00).toFixed(1)}L`;

export default function Demo() {
  const [module, setModule] = useState<ModuleId>('dashboard');
  const [leads, setLeads] = useState<DemoLead[]>(SEED_LEADS);
  const update = (id: string, patch: Partial<DemoLead>) => setLeads((all) => all.map((lead) => (lead.id === id ? { ...lead, ...patch } : lead)));
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = (index + delta + MODULE_LIST.length) % MODULE_LIST.length;
    setModule(MODULE_LIST[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section id="demo" data-tone="dark" className="vl-section relative" aria-labelledby="demo-title">
      <div className="vl-wrap">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-[1.2fr_1fr] md:items-end">
          <Words as="h2" id="demo-title" text="Try it before you sign up." className="vl-display vl-h2" />
          <p className="vl-lede" data-reveal>
            This is the real layout of the CRM, running on sample data in your browser. Move a lead,
            open a chat, ask the assistant. Nothing is saved, and no message is sent.
          </p>
        </div>

        <div className="vl-window mt-12 grid grid-cols-1 min-h-[38rem] md:grid-cols-[13.5rem_minmax(0,1fr)]" data-reveal>
          <div className="border-b md:border-b-0 md:border-r" style={{ borderColor: 'var(--paper-line)', background: 'oklch(0.965 0.006 268)' }}>
            <div className="flex items-center gap-2 px-4 py-3">
              <span className="flex gap-1.5" aria-hidden="true">{['#ff5f57', '#febc2e', '#28c840'].map((c) => <span key={c} className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />)}</span>
              <span className="vl-app-chip ml-auto" style={{ background: 'oklch(0.94 0.05 80)', color: 'oklch(0.4 0.1 70)' }}>Demo data</span>
            </div>
            <div role="tablist" aria-label="Demo modules" aria-orientation="vertical"
              className="flex gap-1 overflow-x-auto px-2 pb-2 [scrollbar-width:none] md:flex-col md:overflow-visible">
              {MODULE_LIST.map((item, index) => (
                <button key={item.id} ref={(node) => { tabRefs.current[index] = node; }} type="button" role="tab"
                  id={`demo-tab-${item.id}`} aria-controls={`demo-panel-${item.id}`} aria-selected={module === item.id}
                  tabIndex={module === item.id ? 0 : -1} onKeyDown={(event) => onTabKey(event, index)} onClick={() => setModule(item.id)}
                  className={cx('flex min-h-10 shrink-0 items-center gap-2.5 rounded-xl px-3 text-left text-sm font-medium transition-colors duration-200',
                    module === item.id ? 'bg-white shadow-sm' : 'hover:bg-white/60')}
                  style={{ color: module === item.id ? 'var(--paper-ink)' : 'oklch(0.42 0.03 268)' }}>
                  <Icon name={item.icon} size={17} />
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div id={`demo-panel-${module}`} role="tabpanel" aria-labelledby={`demo-tab-${module}`} className="min-w-0 p-4 sm:p-6" key={module}>
            <div className="vl-pop">
              {module === 'dashboard' && <Dashboard leads={leads} />}
              {module === 'leads' && <Leads leads={leads} update={update} />}
              {module === 'whatsapp' && <Inbox />}
              {module === 'assistant' && <Assistant leads={leads} />}
              {module === 'leadads' && <LeadAds />}
              {module === 'pipeline' && <Pipeline leads={leads} update={update} />}
              {module === 'analytics' && <Analytics />}
              {module === 'reminders' && <Reminders />}
            </div>
          </div>
        </div>
        <p className="vl-meta mt-4 text-center">Sample data only. Names and numbers are invented; nothing here reaches a real workspace or WhatsApp.</p>
      </div>
    </section>
  );
}

const Panel = ({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) => (
  <div>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>{title}</h3>
      {actions}
    </div>
    {children}
  </div>
);

const StageBadge = ({ stage }: { stage: Stage }) => (
  <span className="vl-app-chip" style={{ background: `color-mix(in oklch, ${STAGE_TINT[stage]} 14%, white)`, color: STAGE_TINT[stage] }}>{stage}</span>
);

/* ---------------------------------------------------------------------------------------- */

function Dashboard({ leads }: { leads: DemoLead[] }) {
  const won = leads.filter((l) => l.stage === 'Converted');
  const open = leads.filter((l) => l.stage !== 'Converted');
  const tiles = [
    { label: 'New leads today', value: leads.filter((l) => l.stage === 'New Lead').length + 12, note: '+4 vs yesterday' },
    { label: 'Answered by AI', value: 64, suffix: '%', note: 'Median reply 3 min' },
    { label: 'Follow-ups due', value: leads.filter((l) => l.followUp).length, note: '1 overdue' },
    { label: 'Converted', value: won.length + 21, note: lakh(won.reduce((s, l) => s + l.valuePaise, 0)) + ' this week' },
  ];
  const bars = [14, 22, 18, 27, 24, 31, 29, 35, 30, 38, 34, 41];
  return (
    <Panel title="Good evening, Meera">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
            <p className="text-xs font-medium" style={{ color: 'oklch(0.45 0.03 268)' }}>{tile.label}</p>
            <p className="mt-1 text-2xl font-semibold"><Counter value={tile.value} />{tile.suffix ?? ''}</p>
            <p className="mt-0.5 text-xs" style={{ color: 'oklch(0.48 0.03 268)' }}>{tile.note}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
          <p className="text-sm font-semibold">Enquiries, last 12 weeks</p>
          <div className="mt-4 flex h-36 items-end gap-1.5" role="img" aria-label="Weekly enquiries rising from 14 to 41">
            {bars.map((value, index) => (
              <div key={index} className="flex-1 origin-bottom rounded-t-md transition-transform duration-700"
                style={{ height: `${(value / 41) * 100}%`, background: index === bars.length - 1 ? 'var(--paper-signal)' : 'oklch(0.85 0.05 260)', animation: prefersReducedMotion() ? undefined : `vl-pop 0.7s ${index * 40}ms both` }} />
            ))}
          </div>
        </div>
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
          <p className="text-sm font-semibold">Needs attention</p>
          <ul className="mt-3 grid grid-cols-1 gap-2">
            {open.filter((l) => l.temperature === 'Hot' || l.followUp === 'Overdue').slice(0, 4).map((lead) => (
              <li key={lead.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate font-medium">{lead.name}</span>
                <span className="vl-app-chip" style={{ background: lead.followUp === 'Overdue' ? 'oklch(0.95 0.04 25)' : 'oklch(0.95 0.04 50)', color: lead.followUp === 'Overdue' ? 'oklch(0.5 0.17 25)' : 'oklch(0.48 0.13 55)' }}>
                  {lead.followUp === 'Overdue' ? 'Overdue' : lead.temperature}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

function Leads({ leads, update }: { leads: DemoLead[]; update: (id: string, patch: Partial<DemoLead>) => void }) {
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState<Stage | 'All'>('All');
  const [openId, setOpenId] = useState<string | null>(null);
  const shown = leads.filter((lead) => (stage === 'All' || lead.stage === stage)
    && `${lead.name} ${lead.source} ${lead.interest}`.toLowerCase().includes(query.trim().toLowerCase()));
  const open = leads.find((lead) => lead.id === openId);
  return (
    <Panel title="Leads" actions={<span className="text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{shown.length} of {leads.length}</span>}>
      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">Search sample leads</span>
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'oklch(0.5 0.03 268)' }}><Icon name="search" size={16} /></span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, source or interest"
            className="h-10 w-full rounded-xl border bg-white pl-9 pr-3 text-sm outline-none focus:border-[var(--paper-signal)]" style={{ borderColor: 'var(--paper-line)' }} />
        </label>
        <label className="sm:w-48">
          <span className="sr-only">Filter by status</span>
          <select value={stage} onChange={(e) => setStage(e.target.value as Stage | 'All')} className="h-10 w-full rounded-xl border bg-white px-3 text-sm" style={{ borderColor: 'var(--paper-line)' }}>
            <option value="All">All statuses</option>
            {STAGES.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <ul className="divide-y overflow-hidden rounded-2xl bg-white ring-1 ring-black/5" style={{ borderColor: 'var(--paper-line)' }}>
          {shown.length === 0 ? <li className="p-6 text-center text-sm" style={{ color: 'oklch(0.45 0.03 268)' }}>No sample leads match.</li> : null}
          {shown.map((lead) => (
            <li key={lead.id}>
              <button type="button" onClick={() => setOpenId(lead.id)} aria-pressed={openId === lead.id}
                className={cx('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors', openId === lead.id ? 'bg-[oklch(0.96_0.02_258)]' : 'hover:bg-[oklch(0.975_0.005_268)]')}>
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold" style={{ background: 'oklch(0.93 0.03 260)', color: 'var(--paper-signal)' }}>{lead.name[0]}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{lead.name}</span>
                  <span className="block truncate text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{lead.source} · {lead.interest}</span>
                </span>
                <StageBadge stage={lead.stage} />
              </button>
            </li>
          ))}
        </ul>
        <div className="rounded-2xl bg-white p-4 ring-1 ring-black/5" aria-live="polite">
          {open ? (
            <div key={open.id} className="vl-pop">
              <p className="text-base font-semibold">{open.name}</p>
              <p className="text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{open.phone} · {open.source}</p>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                <div><dt style={{ color: 'oklch(0.45 0.03 268)' }}>Interest</dt><dd className="font-medium">{open.interest}</dd></div>
                <div><dt style={{ color: 'oklch(0.45 0.03 268)' }}>Value</dt><dd className="font-medium">{lakh(open.valuePaise)}</dd></div>
                <div><dt style={{ color: 'oklch(0.45 0.03 268)' }}>Temperature</dt><dd className="font-medium">{open.temperature}</dd></div>
                <div><dt style={{ color: 'oklch(0.45 0.03 268)' }}>Last activity</dt><dd className="font-medium">{open.lastActivity}</dd></div>
              </dl>
              <label className="mt-4 block text-xs font-semibold">Status
                <select value={open.stage} onChange={(e) => update(open.id, { stage: e.target.value as Stage })} className="mt-1 h-10 w-full rounded-xl border bg-white px-3 text-sm font-normal" style={{ borderColor: 'var(--paper-line)' }}>
                  {STAGES.map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
              <label className="mt-3 block text-xs font-semibold">Assigned to
                <select value={open.owner} onChange={(e) => update(open.id, { owner: e.target.value as DemoLead['owner'] })} className="mt-1 h-10 w-full rounded-xl border bg-white px-3 text-sm font-normal" style={{ borderColor: 'var(--paper-line)' }}>
                  {TEAM.map((m) => <option key={m}>{m}</option>)}
                </select>
              </label>
              <p className="mt-3 text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>Changes here also move the lead in the pipeline and dashboard.</p>
            </div>
          ) : <p className="py-10 text-center text-sm" style={{ color: 'oklch(0.45 0.03 268)' }}>Open a lead to see its details, change its status or assign it.</p>}
        </div>
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

const BUBBLE: Record<ChatMessage['from'], { label: string; bg: string; ink: string; align: 'start' | 'end' }> = {
  customer: { label: 'Customer', bg: 'white', ink: 'var(--paper-ink)', align: 'start' },
  ai: { label: 'AI reply', bg: 'oklch(0.93 0.05 292)', ink: 'oklch(0.3 0.1 292)', align: 'end' },
  human: { label: 'Meera (team)', bg: 'oklch(0.93 0.06 150)', ink: 'oklch(0.3 0.08 150)', align: 'end' },
  automated: { label: 'Automated follow-up', bg: 'oklch(0.95 0.05 80)', ink: 'oklch(0.35 0.08 70)', align: 'end' },
};

function Inbox() {
  const [chatId, setChatId] = useState(CHATS[0].id);
  const [threads, setThreads] = useState(() => Object.fromEntries(CHATS.map((c) => [c.id, c.messages])) as Record<string, ChatMessage[]>);
  const [typing, setTyping] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Scroll the thread itself - never the page - to the newest message.
  useEffect(() => { const box = endRef.current?.parentElement; if (box) box.scrollTop = box.scrollHeight; }, [threads, chatId, typing]);

  const send = (index: number) => {
    if (typing) return;
    const sample = SAMPLE_INCOMING[index];
    const stamp = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    setThreads((all) => ({ ...all, [chatId]: [...all[chatId], { id: `u${Date.now()}`, from: 'customer', text: sample.q, time: stamp }] }));
    setTyping(true);
    timer.current = window.setTimeout(() => {
      setTyping(false);
      setThreads((all) => ({ ...all, [chatId]: [...all[chatId], { id: `a${Date.now()}`, from: 'ai', text: sample.a, time: stamp }] }));
    }, prefersReducedMotion() ? 200 : 1400);
  };

  const chat = CHATS.find((c) => c.id === chatId)!;
  return (
    <Panel title="WhatsApp inbox" actions={
      <ul className="flex flex-wrap gap-1.5" aria-label="Message types">
        {(Object.keys(BUBBLE) as ChatMessage['from'][]).map((key) => (
          <li key={key} className="vl-app-chip" style={{ background: BUBBLE[key].bg, color: BUBBLE[key].ink, boxShadow: '0 0 0 1px oklch(0 0 0 / 0.06)' }}>{BUBBLE[key].label}</li>
        ))}
      </ul>
    }>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <ul className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible">
          {CHATS.map((c) => (
            <li key={c.id} className="shrink-0">
              <button type="button" onClick={() => setChatId(c.id)} aria-pressed={chatId === c.id}
                className={cx('w-56 rounded-2xl p-3 text-left ring-1 ring-black/5 transition-colors lg:w-full', chatId === c.id ? 'bg-white shadow-sm' : 'bg-white/50 hover:bg-white')}>
                <span className="flex items-center justify-between text-sm font-semibold">{c.name}{c.unread ? <span className="vl-app-chip" style={{ background: 'oklch(0.72 0.17 150)', color: 'white' }}>{c.unread}</span> : null}</span>
                <span className="block truncate text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{c.preview}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex min-h-[24rem] flex-col rounded-2xl ring-1 ring-black/5" style={{ background: 'oklch(0.955 0.012 150)' }}>
          <div className="flex items-center justify-between border-b px-4 py-2.5" style={{ borderColor: 'var(--paper-line)' }}>
            <span className="text-sm font-semibold">{chat.name}</span>
            <span className="text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>AI on · approvals off</span>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto p-4" style={{ maxHeight: '22rem' }} aria-live="polite">
            {threads[chatId].map((message) => {
              const style = BUBBLE[message.from];
              return (
                <div key={message.id} className={cx('flex vl-pop', style.align === 'end' ? 'justify-end' : 'justify-start')}>
                  <div className="max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm" style={{ background: style.bg, color: style.ink }}>
                    <p className="text-[0.66rem] font-semibold opacity-80">{style.label}</p>
                    <p>{message.text}</p>
                    <p className="text-right text-[0.62rem] opacity-60">{message.time}</p>
                  </div>
                </div>
              );
            })}
            {typing ? <div className="flex justify-end"><span className="vl-typing inline-flex gap-1 rounded-2xl px-3 py-3" style={{ background: BUBBLE.ai.bg, color: BUBBLE.ai.ink }} aria-label="AI is writing"><span /><span /><span /></span></div> : null}
            <div ref={endRef} />
          </div>
          <div className="border-t p-3" style={{ borderColor: 'var(--paper-line)' }}>
            <p className="mb-2 text-xs font-semibold" style={{ color: 'oklch(0.4 0.03 268)' }}>Pretend you are the customer - send:</p>
            <div className="flex flex-wrap gap-2">
              {SAMPLE_INCOMING.map((sample, index) => (
                <button key={sample.q} type="button" disabled={typing} onClick={() => send(index)}
                  className="rounded-full bg-white px-3 py-1.5 text-xs font-medium ring-1 ring-black/10 transition-colors hover:bg-[oklch(0.96_0.02_258)] disabled:opacity-50">
                  {sample.q}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

function Assistant({ leads }: { leads: DemoLead[] }) {
  const [answers, setAnswers] = useState<{ q: string; a: string }[]>([]);
  const answer = (question: string) => {
    let a = '';
    if (question.startsWith('Who needs')) {
      const due = leads.filter((l) => l.followUp);
      a = due.length ? due.map((l) => `${l.name} (${l.followUp}, with ${l.owner})`).join('; ') + '.' : 'Nobody - every follow-up is done.';
    } else if (question.startsWith('Which hot')) {
      const hot = leads.filter((l) => l.temperature === 'Hot' && l.owner === 'Unassigned');
      a = hot.length ? `${hot.map((l) => l.name).join(', ')}. Want me to assign them?` : 'None - every hot lead has an owner.';
    } else {
      const neg = leads.filter((l) => l.stage === 'Negotiation');
      a = `${neg.length} lead${neg.length === 1 ? '' : 's'} worth ${lakh(neg.reduce((s, l) => s + l.valuePaise, 0))}: ${neg.map((l) => l.name).join(', ') || 'none'}.`;
    }
    setAnswers((list) => [...list, { q: question, a }]);
  };
  return (
    <Panel title="Ask the AI assistant" actions={<span className="text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>Answers come from the sample leads</span>}>
      <p className="text-sm" style={{ color: 'oklch(0.4 0.03 268)' }}>In the CRM you ask in plain language - in the app or from your own WhatsApp - and it answers from your workspace.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {ASSISTANT_QUESTIONS.map((q) => (
          <button key={q} type="button" onClick={() => answer(q)} className="rounded-full bg-white px-3.5 py-2 text-sm font-medium ring-1 ring-black/10 hover:bg-[oklch(0.96_0.02_292)]">{q}</button>
        ))}
      </div>
      <div className="mt-4 space-y-3" aria-live="polite">
        {answers.length === 0 ? <p className="rounded-2xl border border-dashed p-6 text-center text-sm" style={{ borderColor: 'var(--paper-line)', color: 'oklch(0.45 0.03 268)' }}>Pick a question. Try moving a lead in Leads or Pipeline first - the answer changes.</p> : null}
        {answers.slice(-4).map((item, index) => (
          <div key={index} className="vl-pop grid grid-cols-1 gap-2">
            <p className="ml-auto max-w-[80%] rounded-2xl bg-white px-3 py-2 text-sm shadow-sm">{item.q}</p>
            <p className="max-w-[85%] rounded-2xl px-3 py-2 text-sm" style={{ background: 'oklch(0.93 0.05 292)', color: 'oklch(0.3 0.1 292)' }}>
              <span className="mb-0.5 flex items-center gap-1 text-[0.66rem] font-semibold"><Icon name="sparkle" size={12} /> Assistant</span>{item.a}
            </p>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

const AD_STEPS = ['Form submitted', 'Arrives in the CRM', 'Fields mapped', 'Duplicate check', 'Ready for the team'] as const;

function LeadAds() {
  const [step, setStep] = useState(-1);
  const [duplicate, setDuplicate] = useState(false);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  const run = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    setStep(0);
    const gap = prefersReducedMotion() ? 150 : 900;
    AD_STEPS.forEach((_, index) => { if (index) timers.current.push(window.setTimeout(() => setStep(index), index * gap)); });
  };
  return (
    <Panel title="Facebook Lead Ads" actions={
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs font-medium">
          <input type="checkbox" checked={duplicate} onChange={(e) => setDuplicate(e.target.checked)} className="h-4 w-4 accent-[var(--paper-signal)]" />
          Same person enquired before
        </label>
        <button type="button" onClick={run} className="vl-btn vl-btn-primary vl-btn-sm" style={{ background: 'var(--paper-signal)' }}>Submit a sample form</button>
      </div>
    }>
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5" aria-label="Lead Ads steps">
        {AD_STEPS.map((label, index) => (
          <li key={label} className="rounded-xl px-3 py-2 text-xs font-semibold transition-colors duration-500"
            style={{ background: step >= index ? 'oklch(0.93 0.05 258)' : 'white', color: step >= index ? 'var(--paper-signal)' : 'oklch(0.5 0.03 268)', boxShadow: '0 0 0 1px oklch(0 0 0 / 0.06)' }}
            aria-current={step === index ? 'step' : undefined}>
            <span className="vl-num">{index + 1}.</span> {label}
          </li>
        ))}
      </ol>
      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-3" aria-live="polite">
        <div className={cx('rounded-2xl bg-white p-4 ring-1 ring-black/5 transition-opacity duration-500', step < 0 && 'opacity-60')}>
          <p className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'oklch(0.5 0.18 258)' }}><Icon name="facebook" size={14} /> {FB_FORM.formName}</p>
          <ul className="mt-2 grid grid-cols-1 gap-1 text-sm">
            {FB_FORM.fields.map((f) => <li key={f.form} className="flex justify-between gap-2"><span style={{ color: 'oklch(0.45 0.03 268)' }}>{f.form}</span><span className="truncate font-medium">{f.value}</span></li>)}
          </ul>
        </div>
        <div className={cx('rounded-2xl bg-white p-4 ring-1 ring-black/5 transition-opacity duration-500', step < 2 && 'opacity-40')}>
          <p className="text-xs font-semibold" style={{ color: 'oklch(0.45 0.03 268)' }}>Mapped to CRM fields</p>
          <ul className="mt-2 grid grid-cols-1 gap-1 text-sm">
            {FB_FORM.fields.map((f) => <li key={f.form} className="flex items-center gap-2"><span className="w-20 shrink-0 font-medium">{f.crm}</span><Icon name="check" size={14} className={step >= 2 ? 'text-[oklch(0.55_0.14_160)]' : 'opacity-20'} /><span className="truncate text-xs">{f.value}</span></li>)}
          </ul>
        </div>
        <div className={cx('rounded-2xl p-4 ring-1 ring-black/5 transition-[opacity,background-color] duration-500', step < 3 ? 'bg-white opacity-40' : 'bg-white')}>
          <p className="text-xs font-semibold" style={{ color: 'oklch(0.45 0.03 268)' }}>Duplicate check</p>
          {step >= 3 ? (
            <p className="vl-pop mt-2 text-sm">{duplicate
              ? <>Matched <strong>Kavya Reddy</strong> by phone. New answers added to her existing lead - no duplicate created.</>
              : <>No existing lead with this phone. <strong>New lead created.</strong></>}</p>
          ) : <p className="mt-2 text-sm" style={{ color: 'oklch(0.5 0.03 268)' }}>Waiting…</p>}
          {step >= 4 ? <p className="vl-pop mt-3 rounded-xl px-3 py-2 text-sm font-medium" style={{ background: 'oklch(0.94 0.06 160)', color: 'oklch(0.35 0.1 160)' }}>Assigned to Kabir · AI greeting sent</p> : null}
        </div>
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

function Pipeline({ leads, update }: { leads: DemoLead[]; update: (id: string, patch: Partial<DemoLead>) => void }) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const won = leads.filter((l) => l.stage === 'Converted');
  const openValue = leads.filter((l) => l.stage !== 'Converted').reduce((s, l) => s + l.valuePaise, 0);
  const rate = Math.round((won.length / leads.length) * 100);
  const drop = (event: DragEvent, stage: Stage) => {
    event.preventDefault();
    const id = event.dataTransfer.getData('text/plain') || dragging;
    if (id) update(id, { stage });
    setDragging(null);
    setOver(null);
  };
  return (
    <Panel title="Sales pipeline" actions={
      <dl className="flex gap-4 text-right text-xs">
        <div><dt style={{ color: 'oklch(0.45 0.03 268)' }}>Open value</dt><dd className="text-base font-semibold"><Counter value={openValue / 1_00_000_00} format={(n) => `₹${n.toFixed(1)}L`} /></dd></div>
        <div><dt style={{ color: 'oklch(0.45 0.03 268)' }}>Converted</dt><dd className="text-base font-semibold"><Counter value={rate} format={(n) => `${Math.round(n)}%`} /></dd></div>
      </dl>
    }>
      <p className="mb-3 text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>Drag a card to another stage, or use its menu.</p>
      <div className="grid auto-cols-[minmax(11.5rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2">
        {STAGES.map((stage) => {
          const cards = leads.filter((l) => l.stage === stage);
          return (
            <div key={stage} onDragOver={(e) => { e.preventDefault(); setOver(stage); }} onDragLeave={() => setOver(null)} onDrop={(e) => drop(e, stage)}
              className="flex min-h-64 flex-col gap-2 rounded-2xl p-2 transition-colors duration-200"
              style={{ background: over === stage ? 'oklch(0.93 0.04 258)' : 'oklch(0.955 0.006 268)' }} aria-label={`${stage}, ${cards.length} leads`}>
              <p className="flex items-center justify-between px-1 pt-1 text-xs font-semibold" style={{ color: STAGE_TINT[stage] }}>{stage}<span className="vl-num" style={{ color: 'oklch(0.45 0.03 268)' }}>{cards.length}</span></p>
              {cards.map((lead) => (
                <article key={lead.id} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', lead.id); setDragging(lead.id); }} onDragEnd={() => setDragging(null)}
                  className={cx('vl-pop cursor-grab rounded-xl bg-white p-3 shadow-sm ring-1 ring-black/5 active:cursor-grabbing', dragging === lead.id && 'opacity-50')}>
                  <p className="text-sm font-semibold">{lead.name}</p>
                  <p className="truncate text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{lead.interest}</p>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">{lakh(lead.valuePaise)}</span>
                    <label>
                      <span className="sr-only">Move {lead.name} to</span>
                      <select value={lead.stage} onChange={(e) => update(lead.id, { stage: e.target.value as Stage })}
                        className="h-7 max-w-[7.5rem] rounded-lg border bg-white px-1.5 text-[0.7rem]" style={{ borderColor: 'var(--paper-line)' }}>
                        {STAGES.map((s) => <option key={s}>{s}</option>)}
                      </select>
                    </label>
                  </div>
                </article>
              ))}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

function Analytics() {
  const [range, setRange] = useState<keyof typeof ANALYTICS>('30d');
  const [source, setSource] = useState<string>('All');
  const data = ANALYTICS[range];
  const sourceEntries = Object.entries(data.sources);
  const total = sourceEntries.reduce((s, [, v]) => s + v, 0);
  const shareOf = source === 'All' ? 1 : (data.sources[source as keyof typeof data.sources] ?? 0) / total;
  const series = data.leads.map((v) => Math.round(v * shareOf));
  const max = Math.max(...series, 1);
  const points = series.map((v, i) => `${(i / (series.length - 1)) * 100},${100 - (v / max) * 88}`).join(' ');
  return (
    <Panel title="Analytics" actions={
      <div className="flex flex-wrap gap-2">
        <div role="radiogroup" aria-label="Date range" className="inline-flex rounded-full bg-white p-1 ring-1 ring-black/10">
          {(Object.keys(ANALYTICS) as (keyof typeof ANALYTICS)[]).map((key) => (
            <button key={key} type="button" role="radio" aria-checked={range === key} onClick={() => setRange(key)}
              className="min-h-8 rounded-full px-3 text-xs font-semibold transition-colors" style={range === key ? { background: 'var(--paper-ink)', color: 'white' } : { color: 'oklch(0.4 0.03 268)' }}>
              {key === '7d' ? '7 days' : key === '30d' ? '30 days' : '90 days'}
            </button>
          ))}
        </div>
        <label><span className="sr-only">Source</span>
          <select value={source} onChange={(e) => setSource(e.target.value)} className="h-10 rounded-full border bg-white px-3 text-xs font-semibold" style={{ borderColor: 'var(--paper-line)' }}>
            <option>All</option>{sourceEntries.map(([k]) => <option key={k}>{k}</option>)}
          </select>
        </label>
      </div>
    }>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Leads', value: series.reduce((s, v) => s + v, 0), fmt: (n: number) => Math.round(n).toLocaleString('en-IN') },
          { label: 'Median first reply', value: data.replyMinutes, fmt: (n: number) => `${n.toFixed(1)} min` },
          { label: 'Handled by AI', value: data.aiShare, fmt: (n: number) => `${Math.round(n)}%` },
          { label: 'Converted', value: data.conversion, fmt: (n: number) => `${Math.round(n)}%` },
        ].map((tile) => (
          <div key={tile.label} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
            <p className="text-xs font-medium" style={{ color: 'oklch(0.45 0.03 268)' }}>{tile.label}</p>
            <p className="mt-1 text-2xl font-semibold"><Counter value={tile.value} format={tile.fmt} /></p>
          </div>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[1.5fr_1fr]">
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
          <p className="text-sm font-semibold">Leads over time {source !== 'All' ? `· ${source}` : ''}</p>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="mt-3 h-40 w-full" role="img" aria-label={`Leads per period: ${series.join(', ')}`}>
            <polyline points={`0,100 ${points} 100,100`} fill="oklch(0.5 0.19 258 / 0.1)" stroke="none" />
            <polyline points={points} fill="none" stroke="var(--paper-signal)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" style={{ transition: 'all 0.6s var(--ease-out)' }} />
          </svg>
        </div>
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
          <p className="text-sm font-semibold">By source</p>
          <ul className="mt-3 grid grid-cols-1 gap-2.5">
            {sourceEntries.map(([name, value]) => (
              <li key={name} className="text-xs">
                <div className="mb-1 flex justify-between"><span className="font-medium">{name}</span><span className="vl-num">{value.toLocaleString('en-IN')}</span></div>
                <div className="h-2 rounded-full" style={{ background: 'oklch(0.94 0.01 268)' }}>
                  <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${(value / total) * 100}%`, background: source === name || source === 'All' ? 'var(--paper-signal)' : 'oklch(0.8 0.03 268)', transitionTimingFunction: 'var(--ease-out)' }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  );
}

/* ---------------------------------------------------------------------------------------- */

interface ReminderItem { id: string; title: string; lead: string; due: string; channel: string; state: 'due' | 'upcoming' | 'overdue'; done: boolean }

function Reminders() {
  const [items, setItems] = useState<ReminderItem[]>(() => REMINDERS.map((r) => ({ ...r, done: false })));
  const [title, setTitle] = useState('');
  const counts = useMemo(() => ({ open: items.filter((i) => !i.done).length, overdue: items.filter((i) => !i.done && i.state === 'overdue').length }), [items]);
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setItems((list) => [{ id: `n${Date.now()}`, title: title.trim(), lead: 'Priya Nair', due: 'Today, 6:30 PM', channel: 'WhatsApp + phone alarm', state: 'due', done: false }, ...list]);
    setTitle('');
  };
  return (
    <Panel title="Follow-up reminders" actions={<span className="text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{counts.open} open · {counts.overdue} overdue</span>}>
      <form onSubmit={add} className="flex gap-2">
        <label className="flex-1"><span className="sr-only">New reminder</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Remind me to…" maxLength={80}
            className="h-10 w-full rounded-xl border bg-white px-3 text-sm outline-none focus:border-[var(--paper-signal)]" style={{ borderColor: 'var(--paper-line)' }} />
        </label>
        <button type="submit" className="vl-btn vl-btn-primary vl-btn-sm" style={{ background: 'var(--paper-signal)' }}>Add</button>
      </form>
      <ul className="mt-3 grid grid-cols-1 gap-2">
        {items.map((item) => (
          <li key={item.id} className={cx('vl-pop flex flex-wrap items-center gap-3 rounded-2xl bg-white p-3 ring-1 ring-black/5 transition-opacity', item.done && 'opacity-50')}>
            <span className="grid h-9 w-9 place-items-center rounded-xl" style={{ background: item.state === 'overdue' ? 'oklch(0.95 0.04 25)' : 'oklch(0.95 0.05 80)', color: item.state === 'overdue' ? 'oklch(0.5 0.17 25)' : 'oklch(0.45 0.1 70)' }}><Icon name="bell" size={17} /></span>
            <span className="min-w-0 flex-1">
              <span className={cx('block text-sm font-semibold', item.done && 'line-through')}>{item.title}</span>
              <span className="block text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>{item.lead} · {item.due} · {item.channel}</span>
            </span>
            <span className="flex gap-1.5">
              <button type="button" disabled={item.done} onClick={() => setItems((l) => l.map((r) => (r.id === item.id ? { ...r, due: 'Tomorrow, 10:00 AM', state: 'upcoming' } : r)))} className="h-8 rounded-lg px-2.5 text-xs font-semibold ring-1 ring-black/10 hover:bg-[oklch(0.97_0.005_268)] disabled:opacity-40">Snooze</button>
              <button type="button" onClick={() => setItems((l) => l.map((r) => (r.id === item.id ? { ...r, done: !r.done } : r)))} className="h-8 rounded-lg px-2.5 text-xs font-semibold" style={{ background: item.done ? 'oklch(0.94 0.01 268)' : 'oklch(0.94 0.06 160)', color: item.done ? 'oklch(0.4 0.03 268)' : 'oklch(0.35 0.1 160)' }}>{item.done ? 'Undo' : 'Done'}</button>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs" style={{ color: 'oklch(0.45 0.03 268)' }}>On Android, reminders ring as alarms even with the screen off.</p>
    </Panel>
  );
}
