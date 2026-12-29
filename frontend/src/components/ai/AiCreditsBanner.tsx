/**
 * One strip above the current screen, for the AI states a person has to know about now. At most
 * one message shows, in this order:
 *
 *   1. The result of a credit purchase they just came back from.
 *   2. AI is paused (out of credits, the automation limit, or the workspace's own key is missing
 *      or rejected) - with "Buy credits" and "Use my API key" for an admin, and who to ask for
 *      everyone else. Writing and sending messages by hand is never affected, and it says so.
 *   3. The balance is low.
 *   4. The first-run card: one suggested first action (Draft a reply), with its price, on the
 *      screens where it can be taken. It changes no automation setting.
 *
 * Hiding this is not a control: the server refuses paused work whatever the screen shows.
 */
import { useState } from 'react';

import { canBuyCredits, dismissAiOnboarding, formatCredits, pauseCopy } from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon, type IconName } from '../../crm/ui/icons';
import { Button, IconButton } from '../../crm/ui/primitives';
import { creditPrice, useAiCredits } from '../../lib/ai-credits';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';

type Tone = 'positive' | 'caution' | 'negative' | 'ai' | 'neutral';

const TONE: Record<Tone, { box: string; icon: string }> = {
  positive: { box: 'bg-positive-soft', icon: 'text-positive' },
  caution: { box: 'bg-caution-soft', icon: 'text-caution' },
  negative: { box: 'bg-negative-soft', icon: 'text-negative' },
  ai: { box: 'bg-ai-soft', icon: 'text-ai' },
  neutral: { box: 'bg-surface-sunken', icon: 'text-fg-muted' },
};

const Strip = ({ tone, icon, title, children, actions, onDismiss, compact, role = 'status' }: {
  tone: Tone; icon: IconName; title: string; children?: React.ReactNode; actions?: React.ReactNode;
  onDismiss?: () => void; compact?: boolean; role?: 'status' | 'alert';
}) => compact ? (
  <div className={cx('flex shrink-0 items-start gap-2 border-b border-line px-3 py-1', TONE[tone].box)}>
    <details className="min-w-0 flex-1">
      <summary className="cursor-pointer py-2 text-dense font-medium text-fg">
        <span role={role}>{title}</span>
      </summary>
      <div className="max-h-[30dvh] overflow-y-auto overscroll-contain pb-2">
        <p className="text-dense text-fg-muted">{children}</p>
        {actions ? <div className="mt-2 flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </details>
    {onDismiss ? <IconButton icon="x" label="Dismiss" size="sm" onClick={onDismiss} /> : null}
  </div>
) : (
  <div role={role} className={cx('anim-fade flex shrink-0 items-start gap-3 border-b border-line px-4 py-2.5 sm:px-5', TONE[tone].box)}>
    <Icon name={icon} size={16} className={cx('mt-0.5 shrink-0', TONE[tone].icon)} />
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-72 text-dense">
        <p className="font-medium text-fg">{title}</p>
        {children ? <div className="mt-0.5 max-w-[75ch] text-fg-muted">{children}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
    {onDismiss ? <IconButton icon="x" label="Dismiss" size="sm" onClick={onDismiss} /> : null}
  </div>
);

const LOW_DISMISSED = 'vistaar.ai.lowBalanceDismissed';

export default function AiCreditsBanner({ view, onOpenInbox, compact = false }: {
  view: string;
  onOpenInbox?: () => void;
  compact?: boolean;
}) {
  const { authedRequest, permissions } = useAuth();
  const { summary, canManage, openSettings, topup, clearTopup, reload } = useAiCredits();
  const canDraft = hasPermission(permissions, PERMISSIONS.AI_GENERATE);
  // Dismissed for this browser session only: the next visit shows it again if it still applies.
  const [lowDismissed, setLowDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(LOW_DISMISSED) === '1';
    } catch {
      return false;
    }
  });
  const [onboardingHidden, setOnboardingHidden] = useState(false);

  if (topup && canManage) {
    const order = topup.order;
    if (topup.error) {
      return (
        <Strip tone="negative" icon="alertCircle" role="alert" title="We could not check your payment yet" onDismiss={clearTopup}>
          {topup.error} If you paid, the credits are added automatically once Razorpay confirms it.
        </Strip>
      );
    }
    if (!order || (order.status === 'pending' && topup.checking)) {
      return <Strip tone="neutral" icon="clock" title="Checking your payment with Razorpay…" />;
    }
    if (order.status === 'paid') {
      return (
        <Strip tone="positive" icon="checkCircle" title={`Payment confirmed. ${formatCredits(order.credits)} added.`} onDismiss={clearTopup}
          actions={<Button size="sm" variant="ghost" onClick={() => { clearTopup(); openSettings('history'); }}>View credit history</Button>} />
      );
    }
    if (order.status === 'pending') {
      return (
        <Strip tone="neutral" icon="clock" title="Razorpay has not confirmed this payment yet" onDismiss={clearTopup}>
          Credits are added automatically as soon as it does, usually within a few minutes. You do not need to pay again.
        </Strip>
      );
    }
    return (
      <Strip tone="caution" icon="alert" title="That payment was not completed" onDismiss={clearTopup}>
        No credits were added. You can start a new purchase from Settings.
      </Strip>
    );
  }

  if (!summary) return null;

  if (summary.paused) {
    const copy = pauseCopy(summary.paused, summary);
    const buy = canBuyCredits(summary);
    const keyProblem = summary.paused === 'key_missing' || summary.paused === 'key_invalid';
    const actions = canManage ? (
      keyProblem ? (
        <>
          <Button size="sm" variant="primary" icon="key" onClick={() => openSettings('key')}>
            {summary.paused === 'key_missing' ? 'Connect a key' : 'Replace the key'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => openSettings('credits')}>Use Aiware Credits</Button>
        </>
      ) : (
        <>
          {buy ? <Button size="sm" variant="primary" icon="zap" onClick={() => openSettings('credits')}>Buy credits</Button> : null}
          <Button size="sm" variant={buy ? 'secondary' : 'primary'} icon="key" onClick={() => openSettings('key')}>Use my API key</Button>
          {summary.paused === 'automation_limit'
            ? <Button size="sm" variant="ghost" onClick={() => openSettings('limit')}>Change the limit</Button> : null}
        </>
      )
    ) : null;
    return (
      <Strip tone={summary.paused === 'automation_limit' ? 'caution' : 'negative'} icon="pause" compact={compact} role="alert" title={copy.title} actions={actions}>
        {copy.body}
        {canManage ? null : buy ? ' Ask a workspace admin to buy credits or connect an API key.' : ' Ask a workspace admin to connect an API key.'}
      </Strip>
    );
  }

  if (summary.lowBalance && canManage && !lowDismissed) {
    return (
      <Strip tone="caution" icon="alert" compact={compact} title={`Only ${formatCredits(summary.balance.total)} left`}
        onDismiss={() => {
          setLowDismissed(true);
          try { sessionStorage.setItem(LOW_DISMISSED, '1'); } catch { /* private mode */ }
        }}
        actions={(
          <>
            {canBuyCredits(summary)
              ? <Button size="sm" variant="primary" icon="zap" onClick={() => openSettings('credits')}>Buy credits</Button> : null}
            <Button size="sm" variant={canBuyCredits(summary) ? 'ghost' : 'primary'} icon="key" onClick={() => openSettings('key')}>Use my API key</Button>
          </>
        )}>
        AI that uses Aiware Credits pauses when the balance runs out{canBuyCredits(summary) ? '' : '; connect your own API key to keep going'}. Writing replies yourself always keeps working.
      </Strip>
    );
  }

  const firstActionScreen = view === 'inbox' || view === 'leads' || view === 'overview';
  if (summary.onboarding.show && canDraft && !onboardingHidden && firstActionScreen) {
    const price = creditPrice(summary, summary.onboarding.suggestedFeature) ?? 1;
    const dismiss = () => {
      setOnboardingHidden(true);
      void authedRequest((token) => dismissAiOnboarding(token)).then(() => reload()).catch(() => undefined);
    };
    return (
      <Strip tone="ai" icon="sparkles" compact={compact}
        title={summary.balance.free > 0 ? `You have ${formatCredits(summary.balance.free)} to try the AI` : 'Try the AI on a real conversation'}
        onDismiss={dismiss}
        actions={view === 'inbox' ? null : (
          <Button size="sm" variant="primary" icon="inbox" onClick={onOpenInbox}>Open the inbox</Button>
        )}>
        Start with one: open a conversation and press <span className="font-medium text-fg">Draft a reply</span>.
        It costs {formatCredits(price)}, and you read and edit the draft before anything is sent.
        Trying it changes nothing about automatic replies.
      </Strip>
    );
  }

  return null;
}
