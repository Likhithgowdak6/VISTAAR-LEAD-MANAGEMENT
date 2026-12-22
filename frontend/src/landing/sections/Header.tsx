/**
 * The floating header. It knows which section is under it (to mark the active link) and whether
 * that section is dark or light (to keep its own text legible), and folds into a sheet on phones.
 * Used on /demo; Pricing is a link to /pricing, where the prices are.
 */
import { useEffect, useRef, useState } from 'react';

import { PRICING_PAGE } from '../access';
import { NAV } from '../content';
import { scrollToSection } from '../motion';
import { landingStore } from '../store';
import GetStarted from '../GetStarted';
import { Arrow, Icon, Logo } from '../ui';
import { cx } from '../util';

const SECTION_IDS = ['top', 'demo', 'features', 'workflow', 'integrations', 'solutions', 'faq', 'contact'];

/** The nav item a section belongs to. */
const OWNER: Record<string, string> = {
  demo: 'demo', features: 'features', workflow: 'product', integrations: 'integrations', solutions: 'solutions', faq: 'faq',
};

export default function Header() {
  const [active, setActive] = useState('top');
  const [onLight, setOnLight] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const closeTimer = useRef<number>(0);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      setScrolled(window.scrollY > 24);
      // The section under the header's centre line decides both active link and contrast.
      const probe = 36;
      let current = 'top';
      for (const id of SECTION_IDS) {
        const element = document.getElementById(id);
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        if (rect.top <= probe + 40 && rect.bottom > probe) {
          current = id;
        }
      }
      const under = typeof document.elementsFromPoint === 'function'
        ? document.elementsFromPoint(window.innerWidth / 2, probe).find((element) => element instanceof HTMLElement && element.dataset.tone)
        : undefined;
      const light = (under as HTMLElement | undefined)?.dataset.tone === 'light';
      setActive(current);
      setOnLight(light);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  useEffect(() => {
    if (!sheet) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSheet(false); };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [sheet]);

  const go = (id: string) => {
    setOpenMenu(null);
    setSheet(false);
    scrollToSection(id);
  };

  const bookDemo = () => {
    landingStore.prefillContact({ kind: 'demo', plan: 'undecided', attachPlan: false });
    go('contact');
  };

  const owner = OWNER[active];
  const ink = onLight ? 'oklch(0.2 0.03 268)' : 'var(--text)';
  const inkSoft = onLight ? 'oklch(0.38 0.03 268)' : 'var(--text-2)';

  return (
    <header className="fixed inset-x-0 top-3 z-[var(--z-header)] px-3 sm:top-4" style={{ zIndex: 40 }}>
      <nav aria-label="Main"
        className={cx('mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 rounded-full pl-4 pr-2 transition-[background-color,box-shadow,border-color] duration-500')}
        style={{
          color: ink,
          border: `1px solid ${onLight ? 'oklch(0.2 0.03 268 / 0.1)' : scrolled ? 'var(--line-strong)' : 'transparent'}`,
          background: scrolled ? (onLight ? 'oklch(1 0 0 / 0.82)' : 'oklch(0.16 0.025 268 / 0.72)') : 'transparent',
          backdropFilter: scrolled ? 'blur(16px) saturate(1.4)' : 'none',
          boxShadow: scrolled ? '0 10px 40px -20px oklch(0 0 0 / 0.6)' : 'none',
        }}>
        <a href="/" aria-label="Aiware Os home" style={{ '--text-3': inkSoft } as React.CSSProperties}>
          <Logo />
        </a>

        <ul className="hidden items-center gap-0.5 xl:flex">
          {NAV.map((item) => {
            const isActive = owner === item.id || (item.id === 'product' && active === 'workflow');
            const hasMenu = 'children' in item;
            if ('href' in item) {
              return (
                <li key={item.label}>
                  <a href={item.href} className="relative flex min-h-10 items-center whitespace-nowrap rounded-full px-3 text-sm font-medium transition-colors" style={{ color: inkSoft }}>{item.label}</a>
                </li>
              );
            }
            return (
              <li key={item.label} className="relative"
                onMouseEnter={() => { if (hasMenu) { window.clearTimeout(closeTimer.current); setOpenMenu(item.label); } }}
                onMouseLeave={() => { closeTimer.current = window.setTimeout(() => setOpenMenu(null), 160); }}>
                <button type="button" aria-expanded={hasMenu ? openMenu === item.label : undefined}
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => (hasMenu ? setOpenMenu(openMenu === item.label ? null : item.label) : go(item.id))}
                  className="relative flex min-h-10 items-center gap-1 whitespace-nowrap rounded-full px-3 text-sm font-medium transition-colors"
                  style={{ color: isActive ? ink : inkSoft }}>
                  {item.label}
                  {hasMenu ? <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="transition-transform duration-300" style={{ transform: openMenu === item.label ? 'rotate(180deg)' : 'none' }}><path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg> : null}
                  <span aria-hidden="true" className="absolute inset-x-3 -bottom-0.5 h-0.5 origin-left rounded-full transition-transform duration-500"
                    style={{ background: 'var(--signal)', transform: `scaleX(${isActive ? 1 : 0})`, transitionTimingFunction: 'var(--ease-out)' }} />
                </button>
                {hasMenu ? (
                  <div className={cx('absolute left-1/2 top-full pt-3 transition-[opacity,transform] duration-300', openMenu === item.label ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0')}
                    style={{ transform: `translateX(-50%) translateY(${openMenu === item.label ? 0 : -6}px)`, transitionTimingFunction: 'var(--ease-out)' }}>
                    <ul className="w-72 rounded-2xl p-2" style={{ background: 'oklch(0.18 0.026 268 / 0.96)', border: '1px solid var(--line-strong)', boxShadow: '0 24px 60px -24px oklch(0 0 0 / 0.8)', backdropFilter: 'blur(16px)' }}>
                      {item.children.map((child) => (
                        <li key={child.label}>
                          <button type="button" onClick={() => go(child.id)}
                            tabIndex={openMenu === item.label ? 0 : -1}
                            className="w-full rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[oklch(1_0_0/0.06)]">
                            <span className="block text-sm font-semibold" style={{ color: 'var(--text)' }}>{child.label}</span>
                            <span className="block text-xs" style={{ color: 'var(--text-3)' }}>{child.hint}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>

        <div className="flex items-center gap-1.5">
          <a href="/login" className="hidden min-h-10 items-center whitespace-nowrap rounded-full px-3 text-sm font-medium sm:inline-flex" style={{ color: inkSoft }}>Login</a>
          <button type="button" onClick={bookDemo} className="hidden min-h-10 items-center whitespace-nowrap rounded-full px-3 text-sm font-medium md:inline-flex" style={{ color: inkSoft }}>Book a demo</button>
          <GetStarted size="sm" className={onLight ? '!bg-[var(--paper-signal)]' : ''} />
          <button type="button" className="grid h-10 w-10 place-items-center rounded-full xl:hidden" aria-label="Open menu" aria-expanded={sheet}
            onClick={() => setSheet(true)} style={{ color: ink }}>
            <Icon name="menu" />
          </button>
        </div>
      </nav>

      {sheet ? (
        <div className="fixed inset-0 z-50 xl:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setSheet(false)} aria-hidden="true" />
          <div className="vl-pop absolute inset-x-3 top-3 max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-3xl p-5"
            style={{ background: 'var(--ink-1)', border: '1px solid var(--line-strong)' }}>
            <div className="mb-4 flex items-center justify-between">
              <Logo />
              <button type="button" className="grid h-11 w-11 place-items-center rounded-full" aria-label="Close menu" onClick={() => setSheet(false)} autoFocus>
                <Icon name="close" />
              </button>
            </div>
            <ul className="grid grid-cols-1 gap-1">
              {[
                { id: 'demo', label: 'Interactive demo' }, { id: 'features', label: 'Features' }, { id: 'workflow', label: 'How it works' },
                { id: 'solutions', label: 'Solutions' }, { id: 'integrations', label: 'Integrations' }, { id: 'faq', label: 'FAQ' },
              ].map((item) => (
                <li key={item.id}>
                  <button type="button" onClick={() => go(item.id)}
                    className="flex min-h-12 w-full items-center justify-between rounded-2xl px-4 text-left text-lg font-semibold"
                    style={{ background: active === item.id ? 'oklch(1 0 0 / 0.06)' : 'transparent', fontFamily: 'var(--font-display)' }}>
                    {item.label}
                    <Arrow />
                  </button>
                </li>
              ))}
              <li>
                <a href={PRICING_PAGE} className="flex min-h-12 w-full items-center justify-between rounded-2xl px-4 text-left text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>
                  Pricing
                  <Arrow />
                </a>
              </li>
            </ul>
            <div className="mt-5 grid grid-cols-1 gap-2">
              {/* Closing the menu first, so "Request access" lands on a visible form. */}
              <div className="contents" onClickCapture={() => setSheet(false)}><GetStarted /></div>
              <button type="button" className="vl-btn vl-btn-ghost" onClick={bookDemo}>Book a demo</button>
              <a href="/login" className="vl-btn vl-btn-ghost">Login</a>
            </div>
          </div>
        </div>
      ) : null}
    </header>
  );
}
