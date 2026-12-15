import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';

import GoogleSignIn from '../components/GoogleSignIn';

import { getSignupOptions } from '../api/endpoints';

import { useAuth } from '../auth/AuthContext';
import { Icon } from '../crm/ui/icons';
import { Button, Input } from '../crm/ui/primitives';

type LoginForm = {
  email: string;
  password: string;
};

const LoginPage = () => {
  const { login, register } = useAuth();
  const [creating, setCreating] = useState(false);
  const [signup, setSignup] = useState<{ enabled: boolean; inviteRequired: boolean; googleClientId?: string } | null>(null);
  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const payload = await getSignupOptions();
        if (active && payload?.data) {
          setSignup(payload.data);
          // "Get started" on the public site links here with ?mode=register.
          if (payload.data.enabled && new URLSearchParams(window.location.search).get('mode') === 'register') setCreating(true);
        }
      } catch { /* Existing sign-in remains available when registration is closed. */ }
    })();
    return () => { active = false; };
  }, []);
  const [form, setForm] = useState<LoginForm>({
    email: '',
    password: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const updateField = (field: keyof LoginForm) => (event: ChangeEvent<HTMLInputElement>) => {
    setForm((current) => ({ ...current, [field]: event.target.value }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (creating) {
        await register({ ...form, organizationName: businessName, name: ownerName, inviteCode });
      } else {
        await login(form);
      }
    } catch (submitError: unknown) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass = 'h-10 text-body';
  const label = (htmlFor: string, text: string) => (
    <label htmlFor={htmlFor} className="mb-1.5 block text-dense font-medium text-fg">{text}</label>
  );

  return (
    <main className="crm crm-login grid min-h-dvh bg-canvas text-fg lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <section className="crm-login-body flex min-w-0 flex-col bg-surface px-5 py-6 sm:px-10 lg:border-r lg:border-line">
        <BrandMark />

        <div className="flex flex-1 items-center justify-center py-10">
          <div className="crm-login-card anim-rise w-full max-w-90">
            <h1 className="text-display font-semibold tracking-[-0.025em] text-fg [text-wrap:balance]">
              {creating ? 'Create workspace' : 'Sign in'}
            </h1>
            <p className="mt-2 text-body text-fg-muted">
              {creating ? 'Start with your own business workspace.' : 'Enter your workspace email and password.'}
            </p>

            {signup?.googleClientId ? (
              <div className="mt-7">
                <GoogleSignIn clientId={signup.googleClientId} inviteCode={inviteCode} />
                <div className="mt-5 flex items-center gap-3 text-meta text-fg-subtle" aria-hidden="true">
                  <span className="h-px flex-1 bg-line" /> or with email <span className="h-px flex-1 bg-line" />
                </div>
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="mt-7 grid gap-4" aria-label={creating ? 'Create workspace' : 'Sign in'}>
              {creating ? (
                <>
                  <div>
                    {label('businessName', 'Business')}
                    <Input id="businessName" required minLength={2} maxLength={120} value={businessName}
                      onChange={(event) => setBusinessName(event.target.value)} autoComplete="organization"
                      placeholder="Your business name" className={inputClass} />
                  </div>
                  <div>
                    {label('ownerName', 'Your name')}
                    <Input id="ownerName" required minLength={2} maxLength={120} value={ownerName}
                      onChange={(event) => setOwnerName(event.target.value)} autoComplete="name"
                      placeholder="Full name" className={inputClass} />
                  </div>
                </>
              ) : null}
              <div>
                {label('email', 'Email')}
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  required
                  value={form.email}
                  onChange={updateField('email')}
                  placeholder="name@example.com"
                  className={inputClass}
                />
              </div>
              <div>
                {label('password', 'Password')}
                <Input
                  id="password"
                  type="password"
                  autoComplete={creating ? 'new-password' : 'current-password'}
                  minLength={creating ? 12 : 1}
                  maxLength={creating ? 72 : undefined}
                  required
                  value={form.password}
                  onChange={updateField('password')}
                  placeholder={creating ? 'At least 12 characters' : 'Your password'}
                  className={inputClass}
                />
              </div>
              {creating && signup?.inviteRequired ? (
                <div>
                  {label('inviteCode', 'Invite code')}
                  <Input id="inviteCode" required maxLength={200} value={inviteCode}
                    onChange={(event) => setInviteCode(event.target.value)} className={inputClass} />
                </div>
              ) : null}
              {creating ? <p className="-mt-1 text-meta text-fg-subtle">New workspaces start on Basic.</p> : null}

              {error ? (
                <p role="alert" className="flex items-start gap-2 rounded-ctl bg-negative-soft px-3 py-2 text-dense text-negative">
                  <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0" />
                  {error}
                </p>
              ) : null}

              <Button type="submit" variant="primary" size="lg" loading={submitting} className="mt-1 w-full">
                {submitting ? (creating ? 'Creating workspace...' : 'Signing in...') : (creating ? 'Create workspace' : 'Sign in')}
              </Button>
            </form>

            {signup?.enabled ? (
              <p className="mt-6 text-center text-dense text-fg-muted">
                <button type="button" disabled={submitting}
                  onClick={() => { setCreating(!creating); setError(null); setForm((current) => ({ ...current, password: '' })); }}
                  className="font-medium text-brand underline-offset-4 hover:underline disabled:opacity-50">
                  {creating ? 'Already have a workspace? Sign in' : 'Create a workspace'}
                </button>
              </p>
            ) : signup?.enabled === false && new URLSearchParams(window.location.search).get('mode') === 'register' ? (
              <p className="mt-6 text-center text-dense">
                <a href="/pricing#request-access" className="font-medium text-brand underline-offset-4 hover:underline">Request access</a>
              </p>
            ) : null}
          </div>
        </div>

        <p className="text-caption text-fg-subtle">VISTAAR CRM · WhatsApp and Instagram leads, in one place.</p>
      </section>

      <AuthShowcase />
    </main>
  );
};

const BrandMark = () => (
  <div className="flex items-center gap-2.5">
    <span className="grid h-8 w-8 place-items-center rounded-[9px] text-white shadow-[var(--shadow-1)]"
      style={{ background: 'linear-gradient(150deg, oklch(0.6 0.19 262), oklch(0.47 0.21 270))' }} aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="h-4 w-4"><path d="M5 6l7 13 7-13" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /><circle cx="12" cy="5" r="1.7" fill="currentColor" /></svg>
    </span>
    <span className="text-body font-semibold tracking-[-0.01em] text-fg">Vistaar CRM</span>
  </div>
);

/**
 * The other half, on wide screens only: what the product does, shown in its own visual language
 * (the inbox's three voices) instead of a stock gradient. Illustrative and hidden from assistive
 * tech; it is not data and claims nothing about anyone's workspace.
 */
const AuthShowcase = () => (
  <aside aria-hidden="true" className="relative hidden min-w-0 items-center justify-center overflow-hidden bg-canvas px-10 lg:flex">
    <div className="pointer-events-none absolute inset-0 opacity-60 [background-image:radial-gradient(var(--line)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
    <div className="relative w-full max-w-110">
      <div className="rounded-panel border border-line bg-surface p-4 shadow-[var(--shadow-3)]">
        <div className="flex items-center gap-2.5 border-b border-line pb-3">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-surface-sunken text-fg-muted">
            <Icon name="user" size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-dense font-semibold text-fg">New enquiry</p>
            <p className="text-caption text-fg-subtle">WhatsApp · just now</p>
          </div>
          <span className="inline-flex h-5 items-center gap-1 rounded-[5px] bg-caution-soft px-1.5 text-caption font-medium text-caution">
            <span className="h-1.5 w-1.5 rounded-full bg-caution" /> Waiting
          </span>
        </div>
        <div className="space-y-2 pt-3">
          <p className="w-fit max-w-[85%] rounded-[14px] rounded-bl-[5px] bg-surface px-3 py-2 text-dense text-fg ring-1 ring-inset ring-line">
            Is the hall free on a Saturday in February? Around 300 guests.
          </p>
          <div className="ml-auto w-fit max-w-[85%] rounded-[14px] rounded-br-[5px] bg-ai-soft px-3 py-2 text-dense text-fg ring-1 ring-inset ring-[color-mix(in_oklch,var(--ai)_22%,transparent)]">
            <span className="mb-0.5 flex items-center gap-1 text-caption font-semibold text-ai"><Icon name="sparkles" size={11} /> AI reply</span>
            It is. Shall I send the menus and a quote for 300?
          </div>
          <p className="ml-auto w-fit max-w-[85%] rounded-[14px] rounded-br-[5px] bg-brand-solid px-3 py-2 text-dense text-fg-on-solid">
            I will call you this evening to confirm.
          </p>
        </div>
      </div>
      <p className="mt-8 text-heading font-semibold tracking-[-0.015em] text-fg [text-wrap:balance]">
        The AI answers first. You step in when it matters.
      </p>
      <ul className="mt-4 grid gap-2.5 text-dense text-fg-muted">
        <li className="flex items-center gap-2.5"><Icon name="inbox" size={16} className="text-brand" /> One inbox for WhatsApp and Instagram</li>
        <li className="flex items-center gap-2.5"><Icon name="kanban" size={16} className="text-brand" /> Every lead on a pipeline you define</li>
        <li className="flex items-center gap-2.5"><Icon name="alarm" size={16} className="text-brand" /> Follow-ups that do not slip</li>
      </ul>
    </div>
  </aside>
);

export default LoginPage;
