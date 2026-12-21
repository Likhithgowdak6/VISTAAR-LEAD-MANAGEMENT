import BrandLogo from '../components/BrandLogo';
import { type FormEvent, useState } from 'react';
import { apiFetch } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ThemeToggle } from '../components/ThemeToggle';
import { errorMessage } from '../components/types';
import { btnPrimary, cx, focusRing, headingText, mutedText } from '../components/platform/kit';

const inputStyle = 'mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export default function AdminLoginPage({ denied = false }: { denied?: boolean }) {
  const { acceptSession } = useAuth();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch('/platform/login', {
        method: 'POST',
        body: {
          username: String(form.get('username')).trim().toUpperCase(),
          password: String(form.get('password')),
        },
      });
      acceptSession(result);
    } catch (err) {
      setError(errorMessage(err, 'Administrator sign-in failed.'));
    } finally {
      setBusy(false);
    }
  }

  return <main className="grid min-h-dvh place-items-center bg-slate-100 p-4 dark:bg-black">
    <section className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-8">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-sm font-semibold"><BrandLogo />Aiware Os</span>
        <ThemeToggle />
      </div>
      <h1 className={cx('text-2xl font-semibold', headingText)}>Administrator sign-in</h1>
      <p className={mutedText}>{denied
        ? 'Your current session does not have platform access. Use your administrator sign-in.'
        : 'Use ADMIN and the password for your platform operator account.'}</p>
      <form className="space-y-4" onSubmit={signIn}>
        <label className={cx('block text-sm font-medium', headingText)}>Username
          <input className={inputStyle} name="username" autoComplete="username" autoCapitalize="characters" maxLength={40} required />
        </label>
        <label className={cx('block text-sm font-medium', headingText)}>Password
          <input className={inputStyle} name="password" type="password" autoComplete="current-password" maxLength={128} required />
        </label>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
        <button type="submit" disabled={busy} className={cx(btnPrimary, 'w-full')}>
          {busy ? 'Signing in…' : 'Sign in to Admin'}
        </button>
      </form>
      <a href="/" className={cx(focusRing, 'text-sm font-medium text-blue-700 dark:text-blue-300')}>Back to Aiware Os</a>
    </section>
  </main>;
}
