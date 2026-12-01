/**
 * One lead's story on a single card: it arrives, its details fill in, the AI replies, a reminder is
 * set, it converts and shows up in reporting. The full site's "six moves" section steps through all
 * of it; the homepage shows the first three moves (upTo 3).
 *
 * Sample data, drawn for the page - not a customer.
 */
import { Icon } from '../ui';
import { cx } from '../util';

/**
 * `upTo`: the last stage this card tells. `grow`: a stage's block appears only once it is reached,
 * so a short story has no empty space waiting for later steps.
 */
export default function LeadStory({ index, upTo = 5, grow = false }: { index: number; upTo?: number; grow?: boolean }) {
  // Each stage adds to the same card, so the lead visibly accumulates its history.
  const on = (stage: number) => index >= stage;
  const shown = (stage: number) => stage <= upTo && (!grow || index >= stage);
  return (
    <div className="relative mx-auto w-full max-w-md">
      <div className="absolute -inset-16 -z-10 rounded-full opacity-70 blur-3xl transition-[background] duration-1000"
        style={{ background: `radial-gradient(closest-side, ${['oklch(0.6 0.18 258 / 0.5)', 'oklch(0.6 0.15 230 / 0.45)', 'oklch(0.6 0.2 292 / 0.5)', 'oklch(0.75 0.14 80 / 0.4)', 'oklch(0.7 0.14 165 / 0.45)', 'oklch(0.6 0.2 280 / 0.5)'][index]}, transparent)` }} aria-hidden="true" />
      <div className="rounded-[1.6rem] p-5 transition-transform duration-700" style={{ color: 'var(--text)', background: 'linear-gradient(180deg, oklch(0.24 0.032 268), oklch(0.18 0.026 268))', border: '1px solid var(--line-strong)', boxShadow: '0 40px 90px -40px oklch(0 0 0 / 0.9)', transform: `rotate(${[-2, 0, 1.5, -1, 0, 1][index]}deg)`, transitionTimingFunction: 'var(--ease-out)' }}>
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-full text-sm font-bold" style={{ background: 'var(--signal)', color: 'white' }}>PN</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Priya Nair</p>
            <p className="text-xs" style={{ color: 'var(--text-3)' }}>via Facebook Lead Ads · 2 min ago</p>
          </div>
          <span className="vl-app-chip transition-colors duration-500" style={{ background: on(4) ? 'oklch(0.84 0.15 165 / 0.2)' : 'var(--signal-soft)', color: on(4) ? 'var(--mint)' : 'oklch(0.85 0.1 255)' }}>
            {on(4) ? 'Converted' : on(2) ? 'Interested' : 'New lead'}
          </span>
        </div>

        <dl className={cx('mt-4 grid grid-cols-3 gap-2 text-xs transition-[opacity,filter] duration-700', !on(1) && 'opacity-25 blur-[2px]')}>
          {[['Event', 'Reception'], ['Guests', '300'], ['Owner', 'Meera']].map(([k, v]) => (
            <div key={k} className="rounded-xl px-2.5 py-2" style={{ background: 'oklch(1 0 0 / 0.05)' }}><dt style={{ color: 'var(--text-3)' }}>{k}</dt><dd className="font-semibold">{v}</dd></div>
          ))}
        </dl>

        {shown(2) ? (
          <div className={cx('mt-3 grid gap-1.5 text-[0.8rem] transition-[opacity,transform] duration-700', on(2) ? 'opacity-100' : 'translate-y-2 opacity-0', grow && 'vl-pop')}>
            <p className="max-w-[80%] rounded-2xl px-3 py-2" style={{ background: 'oklch(1 0 0 / 0.07)' }}>Is 14 March open?</p>
            <p className="ml-auto max-w-[85%] rounded-2xl px-3 py-2" style={{ background: 'var(--violet-soft)', color: 'oklch(0.9 0.06 292)' }}>It is! Shall I hold it for you for 48 hours?</p>
          </div>
        ) : null}

        {shown(3) ? (
          <div className={cx('mt-3 flex items-center gap-2 rounded-xl px-3 py-2 text-[0.8rem] transition-[opacity,transform] duration-700', on(3) ? 'opacity-100' : 'translate-y-2 opacity-0', grow && 'vl-pop')}
            style={{ background: 'oklch(0.85 0.15 80 / 0.12)', color: 'var(--amber)' }}>
            <Icon name="bell" size={15} /> Reminder · call Priya today, 5 PM
          </div>
        ) : null}

        {shown(4) ? (
          <div className={cx('mt-3 flex items-center justify-between rounded-xl px-3 py-2 text-[0.8rem] transition-[opacity,transform] duration-700', on(4) ? 'opacity-100' : 'translate-y-2 opacity-0', grow && 'vl-pop')}
            style={{ background: 'oklch(0.84 0.15 165 / 0.12)' }}>
            <span className="flex items-center gap-2" style={{ color: 'var(--mint)' }}><Icon name="check" size={15} /> Deposit received</span>
            <span className="font-semibold">₹50,000</span>
          </div>
        ) : null}

        {shown(5) ? (
          <div className={cx('mt-3 transition-[opacity,transform] duration-700', on(5) ? 'opacity-100' : 'translate-y-2 opacity-0', grow && 'vl-pop')}>
            <p className="mb-1 text-[0.7rem]" style={{ color: 'var(--text-3)' }}>Lead Ads → booking this month</p>
            <div className="flex h-12 items-end gap-1">
              {[30, 42, 38, 55, 61, 72, 80].map((value, i) => <span key={i} className="flex-1 rounded-t" style={{ height: `${value}%`, background: i === 6 ? 'var(--violet)' : 'oklch(0.66 0.21 292 / 0.35)' }} />)}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
