/**
 * The site footer, shared by every public page. A section link scrolls in place when the section
 * is on this page, and otherwise is an address on the page that has it (/demo#faq, /pricing#pricing).
 */
import { DEMO_PAGE, PRICING_PAGE } from '../access';
import { scrollToSection } from '../motion';
import { Arrow, Logo } from '../ui';

type Page = 'home' | 'pricing' | 'demo';
/** `on`: the page with the section. Contact is on /pricing and /demo; elsewhere it opens on /demo. */
type FooterLink = { label: string; to?: string; on?: 'pricing' | 'demo' | 'both'; href?: string; soon?: boolean; external?: boolean };

const COLUMNS: { title: string; links: FooterLink[] }[] = [
  { title: 'Product', links: [{ label: 'Features', to: 'features', on: 'demo' }, { label: 'Pricing', to: 'pricing', on: 'pricing' }, { label: 'Integrations', to: 'integrations', on: 'demo' }, { label: 'Interactive demo', to: 'demo', on: 'demo' }] },
  { title: 'Solutions', links: [{ label: 'Small businesses', to: 'solutions', on: 'demo' }, { label: 'Sales teams', to: 'solutions', on: 'demo' }, { label: 'Agencies', to: 'solutions', on: 'demo' }, { label: 'Enterprises', to: 'contact', on: 'both' }] },
  { title: 'Resources', links: [{ label: 'Help centre', soon: true }, { label: 'Documentation', soon: true }, { label: 'FAQ', to: 'faq', on: 'demo' }] },
  { title: 'Company', links: [{ label: 'About', soon: true }, { label: 'Contact', to: 'contact', on: 'both' }, { label: 'PulpLabs', href: 'https://pulplabs.ai', external: true }] },
  { title: 'Legal', links: [{ label: 'Privacy policy', href: '/privacy.html' }, { label: 'Terms of service', soon: true }, { label: 'Refund policy', soon: true }, { label: 'Cookie policy', soon: true }] },
];

const inPlace = (link: FooterLink, page: Page) => link.on === page || (link.on === 'both' && page !== 'home');
const address = (link: FooterLink) => `${link.on === 'pricing' ? PRICING_PAGE : DEMO_PAGE}#${link.to}`;

export default function Footer({ page }: { page: Page }) {
  return (
    <footer data-tone="dark" className="relative overflow-hidden pb-10 pt-20" style={{ borderTop: '1px solid var(--line)' }}>
      <svg aria-hidden="true" viewBox="0 0 1200 120" preserveAspectRatio="none" className="absolute inset-x-0 top-0 h-24 w-full opacity-60">
        <path d="M0 60 C 200 10, 400 110, 600 60 S 1000 10, 1200 60" fill="none" stroke="var(--signal)" strokeWidth="1" className="vl-dash" />
      </svg>
      <div className="vl-wrap">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)]">
          <div>
            <Logo />
            <p className="mt-4 max-w-xs text-[0.95rem]" style={{ color: 'var(--text-2)' }}>Every lead, every conversation and every follow-up, in one CRM built around WhatsApp.</p>
            <a href="/login" className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'oklch(0.82 0.1 255)' }}>Login to your workspace <Arrow /></a>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:grid-cols-5">
            {COLUMNS.map((column) => (
              <div key={column.title}>
                <p className="text-sm font-semibold">{column.title}</p>
                <ul className="mt-4 grid grid-cols-1 gap-2.5 text-sm">
                  {column.links.map((link) => (
                    <li key={link.label}>
                      {link.soon ? (
                        <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-3)' }}>{link.label}<span className="rounded-full px-1.5 py-0.5 text-[0.62rem] font-semibold" style={{ background: 'oklch(1 0 0 / 0.06)' }}>Soon</span></span>
                      ) : link.href ? (
                        <a href={link.href} target={link.external ? '_blank' : undefined} rel={link.external ? 'noopener noreferrer' : undefined} className="transition-colors hover:text-[var(--text)]" style={{ color: 'var(--text-2)' }}>{link.label}</a>
                      ) : (
                        <a href={inPlace(link, page) ? `#${link.to}` : address(link)}
                          onClick={inPlace(link, page) ? (event) => { event.preventDefault(); scrollToSection(link.to!); } : undefined}
                          className="transition-colors hover:text-[var(--text)]" style={{ color: 'var(--text-2)' }}>{link.label}</a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t pt-6 text-xs" style={{ borderColor: 'var(--line)', color: 'var(--text-3)' }}>
          <p>© {new Date().getFullYear()} Aiware Os.</p>
          <p>Made for businesses that sell on WhatsApp.</p>
        </div>
      </div>
    </footer>
  );
}
