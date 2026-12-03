import { CheckOption } from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Field, Input, Select } from '../../../crm/ui/primitives';
import ToggleSwitch from '../../ToggleSwitch';
import { mergeStages } from '../../../lib/stages';
import {
  type MetaWizardSettings,
  type Stage,
  type Tag,
  type User,
  type WhatsAppAccount,
} from './meta-wizard-types';

type Props = {
  settings: MetaWizardSettings;
  accounts: readonly WhatsAppAccount[];
  stages: readonly Stage[];
  tags: readonly Tag[];
  users: readonly User[];
  onChange: (patch: Partial<MetaWizardSettings>) => void;
};

/**
 * Step 5. What happens to a lead the moment it lands.
 *
 * Auto-greeting starts OFF and is separated from everything else on the screen. Every other
 * setting here decides how a lead is filed; that one decides whether the studio sends a WhatsApp
 * to a stranger, which is a different kind of decision and should not be reachable by tabbing
 * past a stage picker.
 */
const MetaSettingsStep = ({ settings, accounts, stages, tags, users, onChange }: Props) => {
  // `new` is what a lead gets with no default set, so it is the empty option rather than a
  // second entry that means the same thing.
  const stageOptions = mergeStages(stages.filter((stage) => stage.status === 'active')).filter(
    (stage) => stage.key !== 'new',
  );
  const assignableUsers = users.filter((user) => user.status === 'active');

  const toggleTag = (tagId: string) => {
    const has = settings.defaultTagIds.includes(tagId);

    onChange({
      defaultTagIds: has
        ? settings.defaultTagIds.filter((id) => id !== tagId)
        : [...settings.defaultTagIds, tagId],
    });
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-4">
        <Field
          label="Lead source name"
          htmlFor="meta-wizard-name"
          hint="Only you see this. It labels the leads in your inbox."
        >
          <Input
            id="meta-wizard-name"
            value={settings.name}
            onChange={(event) => onChange({ name: event.target.value })}
            placeholder="Facebook wedding leads"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-[1fr_calc(var(--spacing)*32)]">
          <Field label="WhatsApp number for new leads" htmlFor="meta-wizard-account">
            <Select
              id="meta-wizard-account"
              value={settings.whatsappAccountId}
              onChange={(event) => onChange({ whatsappAccountId: event.target.value })}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Country code" htmlFor="meta-wizard-country">
            <Input
              id="meta-wizard-country"
              inputMode="numeric"
              value={settings.defaultCountryCode}
              onChange={(event) => onChange({ defaultCountryCode: event.target.value })}
              className="tnum"
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Starting stage" htmlFor="meta-wizard-stage">
            <Select
              id="meta-wizard-stage"
              value={settings.defaultStage ?? ''}
              onChange={(event) => onChange({ defaultStage: event.target.value || null })}
            >
              <option value="">New (default)</option>
              {stageOptions.map((stage) => (
                <option key={stage.key} value={stage.key}>
                  {stage.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Assign to" htmlFor="meta-wizard-assignee">
            <Select
              id="meta-wizard-assignee"
              value={settings.defaultAssigneeId ?? ''}
              onChange={(event) => onChange({ defaultAssigneeId: event.target.value || null })}
            >
              {/* Unassigned is the default on purpose: an unassigned lead is visible to the whole
                  team, where one assigned to someone on leave is not. */}
              <option value="">Nobody — leave it for the team</option>
              {assignableUsers.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div role="group" aria-labelledby="meta-wizard-tags-label" className="grid gap-1.5">
          <span id="meta-wizard-tags-label" className="text-meta font-medium text-fg-muted">
            Tags on every lead from this form
          </span>
          {tags.length === 0 ? (
            <p className="text-meta text-fg-subtle">No tags yet — you can add some on the Tags page.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => {
                const selected = settings.defaultTagIds.includes(tag.id);

                return (
                  <button
                    key={tag.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleTag(tag.id)}
                    className={cx(
                      'pressable inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-meta font-medium max-sm:h-10 max-sm:px-3.5',
                      selected
                        ? 'border-brand bg-brand-soft text-brand-fg'
                        : 'border-line-strong bg-surface text-fg-muted hover:bg-surface-hover hover:text-fg',
                    )}
                  >
                    {selected ? <Icon name="check" size={12} strokeWidth={2.25} /> : null}
                    {tag.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-3 border-t border-line pt-4">
        <CheckOption
          checked={settings.importExisting}
          onChange={(next) => onChange({ importExisting: next })}
          label="Import every lead this form has ever collected."
          hint="Off by default — otherwise only leads submitted from now on are imported."
        />
        <CheckOption
          checked={settings.aiContextEnabled}
          onChange={(next) => onChange({ aiContextEnabled: next })}
          label="Let AI drafts use the form answers."
          hint="Sends answers like event type and date to the AI provider. Name, email and phone are never included."
        />
      </div>

      <div
        className={cx(
          'rounded-card border p-3.5 transition-colors duration-150',
          settings.autoGreetEnabled ? 'border-caution/40 bg-caution-soft' : 'border-line bg-surface',
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-dense font-medium text-fg">AI messages new leads first</p>
            <p className="mt-0.5 text-meta text-fg-muted">
              Sends a WhatsApp about 5 minutes after someone fills this form, before anyone on
              your team has looked at it. Leave this off until you have read a few leads and are
              happy with what the AI would say.
            </p>
          </div>
          <ToggleSwitch
            tone="ai"
            checked={settings.autoGreetEnabled}
            onChange={(next) => onChange({ autoGreetEnabled: next })}
            label="AI messages new leads first"
          />
        </div>
      </div>
    </div>
  );
};

export default MetaSettingsStep;
