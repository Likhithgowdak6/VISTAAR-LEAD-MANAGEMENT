import { useEffect, useState, type FormEvent } from 'react';
import { getWorkspace, updateWorkspace, type WorkspaceDetails } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useFeatures } from '../lib/features';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { errorMessage } from './types';
import BanquetSetup from './settings/BanquetSetup';
import WorkspacePlan from './settings/WorkspacePlan';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, ErrorState, Input, Pill } from '../crm/ui/primitives';
import { PAD, PanelFooter, SettingRow, SettingsPanel, SettingsSkeleton, StatusLine, TOUCH } from '../crm/settings/parts';

export default function WorkspaceSettings({ onNavigate }: {
  onNavigate?: (view: 'team-and-accounts' | 'ai-knowledge') => void;
}) {
  const { authedRequest, applyOrganization, permissions } = useAuth();
  // Shortcuts only to screens this person can actually open.
  const can = useFeatures();
  const knowledgeAllowed = can('ai_knowledge');
  const whatsappAllowed = can('whatsapp');
  const [workspace, setWorkspace] = useState<WorkspaceDetails | null>(null);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const payload = await authedRequest((token) => getWorkspace({ token }));
        if (!active || !payload?.data) return;
        setWorkspace(payload.data);
        setName(payload.data.name);
        setIndustry(payload.data.profile.industry ?? '');
      } catch (err) {
        if (active) setError(errorMessage(err, 'Unable to load workspace.'));
      }
    })();
    return () => { active = false; };
  }, [authedRequest]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setSaved(false); setError(null);
    try {
      const payload = await authedRequest((token) => updateWorkspace({ token, name, industry,
        timezone: workspace?.profile.timezone ?? 'Asia/Kolkata' }));
      if (payload.data) {
        setWorkspace(payload.data);
        applyOrganization?.({ id: payload.data.id, name: payload.data.name, slug: payload.data.slug,
          onboardingRequired: payload.data.plan === 'beta' && !payload.data.onboarding.businessProfile });
      }
      setSaved(true);
    } catch (err) { setError(errorMessage(err, 'Unable to save workspace.')); }
    finally { setSaving(false); }
  };

  if (!workspace && !error) {
    return (
      <SettingsPanel title="Workspace">
        <SettingsSkeleton label="Loading workspace…" />
      </SettingsPanel>
    );
  }
  if (!workspace) {
    return (
      <SettingsPanel title="Workspace">
        <div className={cx('py-4', PAD)}><ErrorState message={error ?? ''} /></div>
      </SettingsPanel>
    );
  }

  const steps = [
    { done: workspace.onboarding.businessProfile, text: 'Add your business name and industry above.', action: null },
    {
      done: workspace.onboarding.whatsappConnected,
      text: 'Connect your WhatsApp number using the QR code.',
      action: onNavigate && whatsappAllowed
        ? <Button size="sm" iconRight="arrowRight" onClick={() => onNavigate('team-and-accounts')} className={TOUCH}>Open accounts</Button>
        : null,
    },
    {
      done: workspace.onboarding.knowledgeAdded,
      text: 'Add your services, prices, and AI rules.',
      action: onNavigate && knowledgeAllowed
        ? <Button size="sm" iconRight="arrowRight" onClick={() => onNavigate('ai-knowledge')} className={TOUCH}>Open AI knowledge</Button>
        : null,
    },
  ];

  return <>
    <SettingsPanel title="Workspace" description={`Workspace: ${workspace.name}`}
      actions={<>
        <Pill icon="users" className="tnum">Team: {workspace.usage.users}{workspace.limits ? ` / ${workspace.limits.users}` : ''}</Pill>
        <Pill icon="whatsapp" className="tnum">WhatsApp: {workspace.usage.whatsappAccounts}{workspace.limits ? ` / ${workspace.limits.whatsappAccounts}` : ''}</Pill>
      </>}>
      <form onSubmit={save} aria-label="Workspace settings">
        <div className="divide-y divide-line">
          <SettingRow label="Business name" htmlFor="workspace-name">
            <Input id="workspace-name" required minLength={2} maxLength={120} value={name}
              onChange={(event) => setName(event.target.value)} className={TOUCH} />
          </SettingRow>
          <SettingRow label="Industry" htmlFor="workspace-industry">
            <Input id="workspace-industry" maxLength={100} value={industry} placeholder="Photography, events, media..."
              onChange={(event) => setIndustry(event.target.value)} className={TOUCH} />
          </SettingRow>
        </div>
        <PanelFooter status={
          error ? <StatusLine tone="negative" role="alert">{error}</StatusLine>
            : saved ? <StatusLine tone="positive" role="status">Workspace saved.</StatusLine>
              : null
        }>
          <Button type="submit" variant="primary" loading={saving} className={TOUCH}>
            {saving ? 'Saving...' : 'Save workspace'}
          </Button>
        </PanelFooter>
      </form>
    </SettingsPanel>

    {hasPermission(permissions, PERMISSIONS.CRM_STAGE_MANAGE) &&
      hasPermission(permissions, PERMISSIONS.AI_KNOWLEDGE_MANAGE) && (
        <BanquetSetup applied={workspace.salesSetup?.template === 'banquet'} onApplied={(updated) => {
          setWorkspace(updated);
          setIndustry(updated.profile.industry ?? '');
          applyOrganization?.({ id: updated.id, name: updated.name, slug: updated.slug, onboardingRequired: false });
        }} />
    )}
    <WorkspacePlan workspace={workspace} onChange={setWorkspace} />

    <SettingsPanel title="Getting started">
      <ul className="divide-y divide-line">
        {steps.map((step) => (
          <li key={step.text} className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 py-3', PAD)}>
            <Icon name={step.done ? 'checkCircle' : 'circle'} size={16}
              className={cx('shrink-0', step.done ? 'text-positive' : 'text-fg-subtle')} />
            <p className={cx('min-w-0 flex-1 text-dense', step.done ? 'text-fg-muted' : 'text-fg')}>
              <span className="font-medium">{step.done ? 'Done' : 'Next'}:</span> {step.text}
            </p>
            {step.action}
          </li>
        ))}
      </ul>
    </SettingsPanel>
  </>;
}
