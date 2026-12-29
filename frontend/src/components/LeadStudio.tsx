import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, apiUpload, API_BASE_URL } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { type AuthValue, errorMessage } from './types';
import { Icon } from '../crm/ui/icons';
import './LeadStudio.css';

type Meeting = {
  id: string;
  title: string;
  start: string;
  minutes: number;
  provider: string;
  state: string;
  link: string;
  customer: string;
  conversation: string;
  moving?: string | null;
};
type Settings = {
  connected: boolean;
  canManage: boolean;
  audio: boolean;
  webhook: string;
  calendars: { id: string; label: string }[];
  policy: {
    mode: string;
    zone: string;
    start: number;
    end: number;
    days: number[];
    buffer: number;
    notice: number;
    duration: number;
    target: string;
    blocked: string[];
    calendly: string;
    reminders: number[];
  };
};
type Note = {
  id: string;
  kind: string;
  at: string;
  summary: string;
  facts: string[];
  actions: string[];
  nextStep: string;
  reply: string;
};
type Detail = {
  memory: string;
  facts: Record<string, string>;
  at: string;
  source: string;
  attention: boolean;
  notes: Note[];
  requests: { kind: string; context: string; at: string }[];
  meetings: Meeting[];
  calendly: string;
  duration: number;
};
type Slots = { available: boolean; alternatives: string[]; meeting?: string };
const local = (v: string) =>
  new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const inputTime = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function useStudio() {
  const { authedRequest } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useCallback(
    <T,>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
      authedRequest((token) => apiFetch<T>('/studio' + path, { token, method, body })),
    [authedRequest],
  );
  const run = useCallback(async (fn: () => Promise<unknown>, feedback = '') => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(feedback);
    } catch (e) {
      setError(errorMessage(e, 'Could not complete that action. Check the details and try again.'));
    } finally {
      setBusy(false);
    }
  }, []);
  return {
    busy,
    request,
    run,
    authedRequest,
    feedback: (
      <>
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="text-positive" role="status">
            {notice}
          </p>
        )}
        {busy && <p role="status">Working…</p>}
      </>
    ),
  };
}

export function ScheduleSettings({ onOpen }: { onOpen?: (id: string) => void }) {
  const { busy, request, run, feedback } = useStudio();
  const [config, setConfig] = useState<Settings>();
  const [events, setEvents] = useState<Meeting[]>([]);
  const [key, setKey] = useState('');
  const [days, setDays] = useState(7);
  const [from, setFrom] = useState(inputTime(new Date()).slice(0, 10));
  const reload = useCallback(async () => {
    setConfig(await request<Settings>('/settings'));
    setEvents((await request<{ items: Meeting[] }>('/agenda')).items);
  }, [request]);
  useEffect(() => {
    void run(reload);
  }, [run, reload]);
  const p = config?.policy;
  const patch = (value: Partial<Settings['policy']>) =>
    config && setConfig({ ...config, policy: { ...config.policy, ...value } });
  const visible = events
    .filter((e) => {
      const date = new Date(e.start);
      const start = new Date(from + 'T00:00');
      const end = new Date(start);
      end.setDate(start.getDate() + days);
      return date >= start && date < end;
    })
    .reverse();
  return (
    <section className="crm studio my-4 rounded-panel border border-line bg-surface p-4">
      <h2>Meeting agenda</h2>
      <div className="actions">
        <input aria-label="Agenda start" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        {[1, 7, 30].map((d, i) => (
          <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
            {['Day', 'Week', '30 days'][i]}
          </button>
        ))}
        <button onClick={() => void run(reload)}>Refresh</button>
      </div>
      {visible.map((e) => (
        <button className="row" key={e.id} onClick={() => onOpen?.(e.conversation)}>
          {local(e.start)} · {e.customer} · {e.title} · {e.state}
        </button>
      ))}
      {!visible.length && !busy && <p>No CRM meetings in this period.</p>}
      {feedback}
      {config && p && (
        <details>
          <summary>
            Booking rules & integrations ·{' '}
            {config.connected ? 'Calendar connected' : 'Connect Calendar above'}
          </summary>
          <fieldset disabled={!config.canManage || busy}>
            <label>
              Booking mode
              <select value={p.mode} onChange={(e) => patch({ mode: e.target.value })}>
                <option value="approval">Manager approval</option>
                <option value="suggest">Suggest available times</option>
                <option value="automatic">Book on verified customer confirmation</option>
              </select>
            </label>
            <label>
              Booking calendar
              <select value={p.target} onChange={(e) => patch({ target: e.target.value })}>
                <option value="">Primary enabled calendar</option>
                {config.calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <p>All calendars enabled above must be free. Each booking reserves one slot.</p>
            <label>
              Business time zone
              <input value={p.zone} onChange={(e) => patch({ zone: e.target.value })} />
            </label>
            <div className="actions">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name, i) => (
                <button
                  key={name}
                  aria-pressed={p.days.includes(i)}
                  onClick={() =>
                    patch({ days: p.days.includes(i) ? p.days.filter((d) => d !== i) : [...p.days, i] })
                  }
                >
                  {name}
                </button>
              ))}
            </div>
            <div className="fields">
              {(['start', 'end', 'duration', 'buffer', 'notice'] as const).map((name, i) => (
                <label key={name}>
                  {['Start hour', 'End hour', 'Length (min)', 'Buffer (min)', 'Notice (min)'][i]}
                  <input
                    type="number"
                    value={p[name]}
                    onChange={(e) => patch({ [name]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
            <label>
              Days off · YYYY-MM-DD, separated by commas
              <input
                value={p.blocked.join(',')}
                onChange={(e) => patch({ blocked: e.target.value.split(',').map((x) => x.trim()) })}
              />
            </label>
            <p>Remind me before a meeting</p>
            <div className="actions">
              {[1440, 60, 15, 0].map((n, i) => (
                <button
                  key={n}
                  aria-pressed={p.reminders.includes(n)}
                  onClick={() =>
                    patch({
                      reminders: p.reminders.includes(n)
                        ? p.reminders.filter((x) => x !== n)
                        : [...p.reminders, n],
                    })
                  }
                >
                  {['1 day', '1 hour', '15 min', 'At start'][i]}
                </button>
              ))}
            </div>
            <label>
              Calendly event link
              <input
                placeholder="https://calendly.com/your-team/discussion"
                value={p.calendly}
                onChange={(e) => patch({ calendly: e.target.value })}
              />
            </label>
            <button
              className="primary"
              onClick={() =>
                void run(async () => {
                  await request('/settings', p, 'PUT');
                  await reload();
                }, 'Preferences saved')
              }
            >
              Save booking rules
            </button>
            <details>
              <summary>Optional Calendly webhook</summary>
              <p>
                Use invitee.created and invitee.canceled with a private signing key. Only links shared from a
                lead will be matched.
              </p>
              <input
                type="password"
                autoComplete="off"
                aria-label="Signing key"
                placeholder="Webhook signing key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <button
                disabled={key.length < 16}
                onClick={() =>
                  void run(async () => {
                    await request('/calendly', { secret: key }, 'PUT');
                    setKey('');
                    await reload();
                  })
                }
              >
                Connect webhook
              </button>
              {config.webhook && (
                <>
                  <p className="break-all">
                    {new URL(API_BASE_URL, window.location.href).origin + config.webhook}
                  </p>
                  <button
                    onClick={() =>
                      void run(async () => {
                        await request('/calendly', { secret: '' }, 'PUT');
                        await reload();
                      })
                    }
                  >
                    Disconnect webhook
                  </button>
                </>
              )}
            </details>
          </fieldset>
        </details>
      )}
    </section>
  );
}

export function LeadStudio({
  id,
  pending,
  onDraft,
  onTasks,
}: {
  id: string;
  pending?: string | null;
  onDraft?: (s: string) => void;
  onTasks: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { busy, request, run, feedback, authedRequest } = useStudio();
  const base = '/lead/' + id;
  const [screen, tab] = useState('Notes');
  const [detail, set] = useState<Detail>();
  const [memory, remember] = useState('');
  const [source, from] = useState('staff');
  const [text, write] = useState('');
  const [kind, mode] = useState('call');
  const [consent, accept] = useState(false);
  const [when, at] = useState('');
  const [title, name] = useState('Client discussion');
  const [email, invite] = useState('');
  const [minutes, length] = useState(30);
  const [confirmed, confirmTime] = useState(false);
  const [slots, show] = useState<Slots>();
  const [task, plan] = useState({ title: 'Call back', source: 'callbackRequest' });
  const [remind, due] = useState('');
  const refresh = async () => {
    const d = await request<Detail>(base);
    set(d);
    return d;
  };
  const open = () => {
    ref.current?.showModal();
    void run(async () => {
      const d = await refresh();
      remember(d.memory);
      length(d.duration);
      if (d.requests.length) tab('Tasks');
    });
  };
  const draft = (s: string) => {
    onDraft?.(s);
    ref.current?.close();
  };
  const slot = () => ({ title, email, start: new Date(when).toISOString(), minutes, confirmed });
  const change = async (path: string, body?: unknown) => {
    await request(base + path, body, 'POST');
    await refresh();
    onTasks();
  };
  const transcript = (s: string) => {
    mode('meeting');
    write(s);
    tab('Notes');
  };
  return (
    <>
      <button
        type="button"
        className="inline-flex shrink-0 items-center justify-center gap-2 border-b border-line bg-surface px-3 py-2 text-dense font-medium text-brand"
        onClick={open}
      >
        <Icon name="clock" size={15} />{' '}
        {(detail ? detail.requests[0]?.kind : pending) === 'callbackRequest'
          ? 'Callback requested · Review'
          : (detail ? detail.requests.length > 0 : pending)
            ? 'Booking requested · Review'
            : 'Calls, meetings & memory'}
      </button>
      <dialog ref={ref} className="crm studio rounded-panel border border-line bg-surface text-fg shadow-xl">
        <header className="flex items-center justify-between">
          <h2>Lead workspace</h2>
          <button aria-label="Close workspace" onClick={() => ref.current?.close()}>
            Close
          </button>
        </header>
        <div className="actions">
          {['Notes', 'Meet', 'Tasks', 'Memory'].map((s) => (
            <button aria-pressed={screen === s} key={s} onClick={() => tab(s)}>
              {s}
            </button>
          ))}
        </div>
        {feedback}
        {detail?.attention && (
          <p className="text-caution">Needs attention · Check the latest customer message.</p>
        )}
        {detail && (
          <fieldset disabled={busy}>
            {screen === 'Notes' && (
              <>
                <div className="actions">
                  <button aria-pressed={kind === 'call'} onClick={() => mode('call')}>
                    Call
                  </button>
                  <button aria-pressed={kind === 'meeting'} onClick={() => mode('meeting')}>
                    Meeting
                  </button>
                </div>
                <textarea
                  aria-label="Notes or transcript"
                  rows={6}
                  maxLength={32000}
                  value={text}
                  onChange={(e) => write(e.target.value)}
                  placeholder="Paste authorised notes or a transcript. Include names, dates, decisions and promises."
                />
                <label>
                  <input type="checkbox" checked={consent} onChange={(e) => accept(e.target.checked)} /> I
                  have permission to process these notes or recordings.
                </label>
                <details>
                  <summary>Import transcript or audio</summary>
                  <p>
                    Text files open locally. Audio requires the optional transcription service and may incur a
                    charge. Up to 20 MB.
                  </p>
                  <input
                    disabled={!consent}
                    type="file"
                    accept=".txt,.webm,.mp3,.m4a,.mp4,.wav,.ogg"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f)
                        void run(async () => {
                          const data = f.name.endsWith('.txt')
                            ? await f.text()
                            : (
                                await authedRequest((t) =>
                                  apiUpload<{ text: string }>('/studio' + base + '/audio', f, f.name, {
                                    token: t,
                                    fields: { consent: 'true' },
                                  }),
                                )
                              ).text;
                          write(data);
                        });
                    }}
                  />
                </details>
                <button
                  className="primary"
                  disabled={!consent || !text.trim() || text.length > 32000}
                  onClick={() =>
                    void run(async () => {
                      await change('/notes', { kind, text, consent });
                      write('');
                      accept(false);
                    }, 'Summary saved. Review suggestions before using them.')
                  }
                >
                  Summarise & suggest actions
                </button>
                {detail.notes.map((n) => (
                  <article key={n.id}>
                    <small>
                      {n.kind.toUpperCase()} · {local(n.at)}
                    </small>
                    <p>{n.summary}</p>
                    <strong>Next step</strong>
                    <p>{n.nextStep}</p>
                    {n.actions.map((a, i) => (
                      <button
                        className="row"
                        key={i}
                        onClick={() => {
                          plan({ title: a.slice(0, 160), source: n.id });
                          tab('Tasks');
                        }}
                      >
                        + {a}
                      </button>
                    ))}
                    {n.facts.length > 0 && (
                      <button
                        onClick={() => {
                          remember([memory, ...n.facts].filter(Boolean).join('\n'));
                          from(n.id);
                          tab('Memory');
                        }}
                      >
                        Review facts for memory
                      </button>
                    )}
                    {onDraft && n.reply && (
                      <button onClick={() => draft(n.reply)}>Use suggested reply</button>
                    )}
                    <button
                      onClick={() => {
                        if (window.confirm('Delete your saved summary?'))
                          void run(async () => {
                            await request(base + '/notes/' + n.id, undefined, 'DELETE');
                            await refresh();
                          });
                      }}
                    >
                      Delete
                    </button>
                  </article>
                ))}
              </>
            )}
            {screen === 'Tasks' && (
              <>
                {detail.requests.map((r) => (
                  <article key={r.kind}>
                    <strong>
                      {r.kind === 'callbackRequest' ? 'Callback requested' : 'Booking approval needed'}
                    </strong>
                    <p>{r.context}</p>
                    <small>{local(r.at)}</small>
                    <div className="actions">
                      <button
                        onClick={() => {
                          if (r.kind === 'bookingRequest') tab('Meet');
                          else plan({ title: 'Call back', source: r.kind });
                        }}
                      >
                        Schedule
                      </button>
                      <button onClick={() => void run(() => change('/request/' + r.kind))}>
                        Mark handled
                      </button>
                    </div>
                  </article>
                ))}
                <label>
                  My next action
                  <input
                    value={task.title}
                    maxLength={160}
                    onChange={(e) => plan({ ...task, title: e.target.value })}
                  />
                </label>
                <label>
                  Remind me at
                  <input type="datetime-local" value={remind} onChange={(e) => due(e.target.value)} />
                </label>
                <button
                  className="primary"
                  disabled={!remind || !task.title.trim()}
                  onClick={() =>
                    void run(async () => {
                      await change('/task', { ...task, due: new Date(remind).toISOString() });
                      due('');
                    }, 'Reminder added to Tasks')
                  }
                >
                  Create reminder
                </button>
              </>
            )}
            {screen === 'Memory' && (
              <>
                <h3>What AI knows</h3>
                <p>
                  Review suggested facts before saving. Only save customer context suitable for future
                  replies.
                </p>
                {Object.entries(detail.facts).map(([k, v]) => (
                  <p key={k}>
                    <strong>{k.replaceAll('_', ' ')}</strong> · {v}
                  </p>
                ))}
                <label>
                  Staff-verified context
                  <textarea
                    rows={7}
                    maxLength={3500}
                    value={memory}
                    onChange={(e) => remember(e.target.value)}
                  />
                </label>
                {detail.at && (
                  <small>
                    Saved {local(detail.at)} · {detail.source === 'staff' ? 'Staff entry' : 'Reviewed notes'}
                  </small>
                )}
                <button
                  className="primary"
                  disabled={memory.length > 3500}
                  onClick={() => void run(() => changeMemory(), 'Memory updated')}
                >
                  Save verified context
                </button>
              </>
            )}
            {screen === 'Meet' && (
              <>
                {detail.calendly && onDraft && (
                  <button onClick={() => draft('Please pick a convenient time here: ' + detail.calendly)}>
                    Draft Calendly invitation
                  </button>
                )}
                <label>
                  Meeting title
                  <input value={title} onChange={(e) => name(e.target.value)} />
                </label>
                <label>
                  Start · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                  <input
                    type="datetime-local"
                    value={when}
                    onChange={(e) => {
                      at(e.target.value);
                      show(undefined);
                      confirmTime(false);
                    }}
                  />
                </label>
                <div className="fields">
                  <label>
                    Minutes
                    <input
                      type="number"
                      min={5}
                      max={720}
                      value={minutes}
                      onChange={(e) => {
                        length(+e.target.value);
                        show(undefined);
                        confirmTime(false);
                      }}
                    />
                  </label>
                  <label>
                    Participant email (optional)
                    <input type="email" value={email} onChange={(e) => invite(e.target.value)} />
                  </label>
                </div>
                <button
                  disabled={!when}
                  onClick={() => void run(async () => show(await request<Slots>('/availability', slot())))}
                >
                  Check Google Calendar
                </button>
                {slots && (
                  <article>
                    <strong>{slots.available ? 'Available at last check' : 'Unavailable'}</strong>
                    {slots.alternatives.map((s) => (
                      <button
                        className="row"
                        key={s}
                        onClick={() => {
                          at(inputTime(new Date(s)));
                          show(undefined);
                          confirmTime(false);
                        }}
                      >
                        {local(s)}
                      </button>
                    ))}
                    {onDraft && slots.alternatives.length > 0 && (
                      <button
                        onClick={() =>
                          draft(
                            'Would any of these times work for you? ' +
                              slots.alternatives.map(local).join(' or ') +
                              ' (' +
                              Intl.DateTimeFormat().resolvedOptions().timeZone +
                              ')',
                          )
                        }
                      >
                        Draft options
                      </button>
                    )}
                  </article>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => confirmTime(e.target.checked)}
                  />{' '}
                  Customer confirmed the selected time
                </label>
                <button
                  className="primary"
                  disabled={!slots?.available || !!slots.meeting}
                  onClick={() =>
                    void run(async () => {
                      await change('/meeting', slot());
                      show(undefined);
                      confirmTime(false);
                    }, 'Check the booking status below before sharing.')
                  }
                >
                  Save meeting request
                </button>
                {detail.meetings.map((m) => (
                  <article key={m.id}>
                    <strong>
                      {m.title} · {m.state}
                    </strong>
                    <p>
                      {local(m.start)} · {m.minutes} min
                    </p>
                    {m.moving && (
                      <p className="text-caution">
                        Google has not confirmed the move to {local(m.moving)}. Choose Refresh link to check.
                      </p>
                    )}
                    {m.provider === 'google' && (
                      <div className="actions">
                        {m.state === 'pending' && (
                          <>
                            <button
                              onClick={() => {
                                if (
                                  window.confirm(
                                    'Customer confirmed ' + local(m.start) + '? Approve this time?',
                                  )
                                )
                                  void run(() =>
                                    change('/meeting/' + m.id + '/approve', {
                                      start: m.start,
                                      minutes: m.minutes,
                                      confirmed: true,
                                    }),
                                  );
                              }}
                            >
                              Approve
                            </button>
                            <button onClick={() => void run(() => change('/meeting/' + m.id + '/reject'))}>
                              Reject
                            </button>
                          </>
                        )}
                        {['booked', 'creating'].includes(m.state) && (
                          <button onClick={() => void run(() => change('/meeting/' + m.id + '/refresh'))}>
                            Refresh link
                          </button>
                        )}
                        {m.state === 'booked' && (
                          <>
                            {m.link && onDraft && (
                              <button
                                onClick={() =>
                                  draft(
                                    'Our meeting is scheduled for ' +
                                      local(m.start) +
                                      ' (' +
                                      Intl.DateTimeFormat().resolvedOptions().timeZone +
                                      '). Join here: ' +
                                      m.link,
                                  )
                                }
                              >
                                Draft Meet invitation
                              </button>
                            )}
                            <button disabled={!when} onClick={() => void run(() => checkMove(m.id))}>
                              Check time for this move
                            </button>
                            <button
                              disabled={!confirmed || !slots?.available || slots.meeting !== m.id}
                              onClick={() => void run(() => move(m.id), 'Meeting moved.')}
                            >
                              Move to selected time
                            </button>
                            <button
                              onClick={() => {
                                if (window.confirm('Cancel this calendar meeting?'))
                                  void run(() => change('/meeting/' + m.id + '/cancel'));
                              }}
                            >
                              Cancel meeting
                            </button>
                            <button
                              onClick={() => {
                                if (window.confirm('Do you have permission to retrieve this transcript?'))
                                  void run(async () =>
                                    transcript(
                                      (
                                        await request<{ text: string }>(
                                          base + '/meeting/' + m.id + '/transcript',
                                          undefined,
                                          'POST',
                                        )
                                      ).text,
                                    ),
                                  );
                              }}
                            >
                              Import Meet notes
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {slots?.meeting === m.id && (
                      <p role="status">
                        {slots.available
                          ? 'This meeting can move to the selected time. Tick the customer confirmation above to continue.'
                          : 'This meeting cannot move to the selected time. Pick another time above.'}
                      </p>
                    )}
                  </article>
                ))}
              </>
            )}
          </fieldset>
        )}
      </dialog>
    </>
  );
  async function checkMove(meeting: string) {
    show({ ...(await request<Slots>('/availability', { ...slot(), meeting })), meeting });
  }
  async function move(meeting: string) {
    try {
      await change('/meeting/' + meeting + '/move', slot());
    } catch (e) {
      // Google may have answered late, so show what the CRM recorded.
      await refresh().catch(() => undefined);
      throw e;
    }
    show(undefined);
    confirmTime(false);
  }
  async function changeMemory() {
    await request(base + '/memory', { text: memory, source }, 'PUT');
    await refresh();
  }
}
