import { useState } from 'react';

import { revealPhone } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError } from '../../crm/lead-panel/ui';
import { Button } from '../../crm/ui/primitives';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { type AuthValue, errorMessage } from '../types';

type Props = {
  contactId: string;
};

const RevealPhone = ({ contactId }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [phone, setPhone] = useState<string | null>(null);
  // `revealed` tracks that the audited call already happened, independently of whether it
  // returned a number. Without it a contact with no stored phone re-hits the API — and writes
  // a fresh audit entry — on every click.
  const [revealed, setRevealed] = useState(false);
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!hasPermission(permissions, PERMISSIONS.CLIENT_PII_REVEAL)) {
    return null;
  }

  // The audited call happens once per mount. Hiding afterwards is a UI affordance only — the
  // number has already left the backend, so re-showing it is not a new access to audit.
  const handleToggle = async () => {
    setCopied(false);
    setError(null);
    if (revealed) {
      setVisible((current) => !current);
      return;
    }

    setLoading(true);

    try {
      const payload = await authedRequest((token) => revealPhone({ token, contactId }));
      setPhone((payload?.data?.phone as string | null | undefined) ?? null);
      setRevealed(true);
      setVisible(true);
    } catch (revealError: unknown) {
      setError(errorMessage(revealError, 'Unable to reveal phone.'));
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!phone) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(phone);
      setCopied(true);
    } catch {
      setError('Unable to copy automatically. Select and copy the number shown.');
    }
  };

  const showing = visible && revealed;
  const missing = revealed && !phone;

  const buttonLabel = () => {
    if (loading) {
      return 'Revealing…';
    }
    if (showing) {
      return missing ? 'Hide' : 'Hide phone';
    }
    return 'Reveal phone';
  };

  // No label of its own: the host names the row ("Phone"), so it reads right both in the inbox
  // panel and in the lead record's facts list.
  return (
    <div>
      <div className="flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1">
        {showing ? (
          <p className={missing ? 'text-dense italic text-fg-subtle' : 'tnum text-dense font-medium text-fg'}>
            {missing ? 'No phone on file' : phone}
          </p>
        ) : null}
        <Button
          size="xs"
          variant={showing ? 'ghost' : 'secondary'}
          icon={showing ? 'eyeOff' : 'eye'}
          onClick={handleToggle}
          loading={loading}
          aria-pressed={showing}
          className={TAP}
        >
          {buttonLabel()}
        </Button>
        {showing && phone ? (
          <Button size="xs" variant="ghost" icon="copy" onClick={handleCopy} className={TAP}>
            Copy number
          </Button>
        ) : null}
      </div>
      {showing && missing ? (
        <p className="mt-1 text-meta text-fg-subtle">
          You can still reply to this lead in the inbox.
        </p>
      ) : null}
      {showing && !missing ? (
        <p className="mt-1 text-meta text-fg-subtle">Phone access is audited.</p>
      ) : null}
      {copied && showing ? <p role="status" className="mt-1 text-meta text-fg-subtle">Number copied.</p> : null}
      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
};

export default RevealPhone;
