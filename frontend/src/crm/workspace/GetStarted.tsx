/**
 * The first things a new workspace needs, on Home, until they are done.
 *
 * Each step is checked against what the workspace really has, never ticked by hand. The card is
 * for workspaces that cannot work yet, so it goes away by itself once the essential steps are
 * done: the optional ones (a lead source, a colleague) never keep it on an established
 * workspace's Home. A step someone has no permission for, or whose check failed, is left out
 * rather than shown as undone.
 */
import { useEffect, useState } from 'react';

import { listAccounts, listAiKnowledge, listConversations, listLeadSources, listUsers } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { hideSetupSteps, setupStepsHidden } from '../../lib/setupSteps';
import { Icon, type IconName } from '../ui/icons';
import { Button, IconButton } from '../ui/primitives';
import type { WorkspaceView } from './navigation';

interface Step {
  id: string;
  title: string;
  body: string;
  action: string;
  icon: IconName;
  optional?: boolean;
  onAction: () => void;
  check: (token: string | null) => Promise<boolean>;
}

export function GetStarted({ organizationId, canManageKnowledge, revision, onNavigate, onCreateLead }: {
  organizationId: string;
  /** Knowledge is a plan feature as well as a permission, so the shell decides it once. */
  canManageKnowledge: boolean;
  revision: number;
  onNavigate: (view: WorkspaceView) => void;
  onCreateLead?: () => void;
}) {
  const { authedRequest, permissions } = useAuth();
  const [hidden, setHidden] = useState(() => setupStepsHidden(organizationId));
  const [done, setDone] = useState<Record<string, boolean> | null>(null);

  const can = (permission: string) => hasPermission(permissions, permission);
  const steps: Step[] = [];
  if (can(PERMISSIONS.ACCOUNTS_MANAGE)) {
    steps.push({
      id: 'whatsapp', title: 'Connect your WhatsApp number', icon: 'phone', action: 'Connect',
      body: 'Customer messages arrive here and your replies go out from it.',
      onAction: () => onNavigate('team-and-accounts'),
      check: async (token) => (await listAccounts({ token })).data.some((account) => account.status === 'active'),
    });
  }
  if (canManageKnowledge) {
    steps.push({
      id: 'knowledge', title: 'Teach the AI about your business', icon: 'sparkles', action: 'Add details',
      body: 'Prices, timings and common questions, so it answers the way you would.',
      onAction: () => onNavigate('ai-knowledge'),
      check: async (token) => (await listAiKnowledge({ token })).data.some((entry) => entry.status === 'active'),
    });
  }
  if (onCreateLead) {
    steps.push({
      id: 'lead', title: 'Get your first lead', icon: 'userPlus', action: 'Add a lead',
      body: 'Add one yourself, or wait for the first message to arrive.',
      onAction: onCreateLead,
      check: async (token) => (await listConversations({ token, kind: 'lead', limit: 1 })).data.length > 0,
    });
  }
  if (can(PERMISSIONS.LEAD_SOURCES_MANAGE)) {
    steps.push({
      id: 'source', title: 'Bring in leads automatically', icon: 'plug', action: 'Add a source', optional: true,
      body: 'From Facebook and Instagram lead ads, or a Google Sheet.',
      onAction: () => onNavigate('lead-sources'),
      check: async (token) => (await listLeadSources({ token })).data.length > 0,
    });
  }
  if (can(PERMISSIONS.USERS_READ) && can(PERMISSIONS.USERS_MANAGE)) {
    steps.push({
      id: 'team', title: 'Invite your team', icon: 'users', action: 'Invite', optional: true,
      body: 'Give each person their own sign-in and share the inbox.',
      onAction: () => onNavigate('team-and-accounts'),
      check: async (token) => (await listUsers({ token, limit: 2 })).data.length > 1,
    });
  }
  const stepIds = steps.map((step) => step.id).join();

  useEffect(() => {
    if (hidden || !stepIds) return undefined;
    let active = true;
    Promise.all(steps.map(async (step): Promise<[string, boolean] | null> => {
      try { return [step.id, await authedRequest((token) => step.check(token))]; } catch { return null; }
    })).then((results) => {
      if (active) setDone(Object.fromEntries(results.filter((result) => result !== null)));
    });
    return () => { active = false; };
    // `steps` is rebuilt every render; which steps exist is what decides a new check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authedRequest, hidden, stepIds, revision]);

  if (hidden || !done) return null;
  const known = steps.filter((step) => step.id in done);
  if (!known.some((step) => !step.optional && !done[step.id])) return null;

  const completed = known.filter((step) => done[step.id]).length;
  const next = known.find((step) => !done[step.id]);

  const hide = () => {
    setHidden(true);
    hideSetupSteps(organizationId);
  };

  return (
    <section aria-labelledby="get-started-title" className="anim-rise mt-5 overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)] sm:mt-7">
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id="get-started-title" className="text-heading font-semibold text-fg">Get set up</h2>
          <p className="mt-0.5 text-meta text-fg-muted">{completed} of {known.length} done</p>
        </div>
        <IconButton icon="x" label="Hide setup steps" size="sm" onClick={hide} />
      </header>
      <ol className="divide-y divide-line">
        {known.map((step) => {
          const isDone = done[step.id];
          return (
            <li key={step.id} className="flex items-start gap-3 px-4 py-3 sm:items-center">
              <span className={isDone ? 'grid h-8 w-8 shrink-0 place-items-center rounded-full bg-positive-soft text-positive' : 'grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-active text-fg-muted'}>
                <Icon name={isDone ? 'check' : step.icon} size={16} />
              </span>
              {/* On a phone the button sits under its own words, in line for every step. */}
              <div className="flex min-w-0 flex-1 flex-col items-start gap-2 self-center sm:flex-row sm:items-center sm:gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-dense font-medium text-fg">
                    {step.title}
                    {step.optional && !isDone ? <span className="font-normal text-fg-subtle"> (optional)</span> : null}
                    {isDone ? <span className="sr-only"> (done)</span> : null}
                  </p>
                  {!isDone ? <p className="text-meta text-fg-muted">{step.body}</p> : null}
                </div>
                {!isDone ? (
                  <Button size="sm" variant={step === next ? 'primary' : 'secondary'} onClick={step.onAction}>{step.action}</Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
