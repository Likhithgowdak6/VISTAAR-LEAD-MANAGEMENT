import { LoadingLine } from '../../../crm/lead-sources/ui';
import { Icon } from '../../../crm/ui/icons';
import { ErrorState, Select } from '../../../crm/ui/primitives';
import {
  type FieldChoice,
  type MetaFieldKey,
  type MetaFormField,
} from './meta-wizard-types';
import { prettyFactKey } from './meta-wizard-ui';

type Props = {
  loading: boolean;
  fields: readonly MetaFormField[];
  fieldKeys: readonly MetaFieldKey[];
  choices: Readonly<Record<string, FieldChoice>>;
  error: string | null;
  onChange: (metaKey: string, choice: FieldChoice) => void;
  onRetry: () => void;
};

/** The two non-fact options. Prefixed so they can never collide with a real fact key. */
const EXTRA = '__extra__';
const IGNORE = '__ignore__';

const selectValueFor = (choice: FieldChoice | undefined): string => {
  if (!choice || choice.mode === 'extra') {
    return EXTRA;
  }

  return choice.mode === 'ignore' ? IGNORE : (choice.factKey ?? EXTRA);
};

const choiceFromValue = (value: string): FieldChoice => {
  if (value === IGNORE) {
    return { mode: 'ignore', factKey: null };
  }

  if (value === EXTRA) {
    return { mode: 'extra', factKey: null };
  }

  return { mode: 'fact', factKey: value };
};

/**
 * Step 4. Confirm what each question means.
 *
 * A REVIEW, NOT DATA ENTRY. The importer's own rules have already chosen for every question, and
 * on a typical form they get all of them right; the job here is to disagree where they are wrong.
 * So each row arrives pre-answered and the page is readable top to bottom without touching
 * anything.
 *
 * Name, email and phone are shown but locked. They are not facts — they are the lead's identity,
 * they are read from Meta's own standard columns rather than from the question list, and they
 * are deliberately never sent to the AI. Offering to remap them would imply a control that does
 * not exist.
 */
const MetaMappingStep = ({
  loading,
  fields,
  fieldKeys,
  choices,
  error,
  onChange,
  onRetry,
}: Props) => {
  if (loading) {
    return <LoadingLine label="Reading the form’s questions…" className="py-6" />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={onRetry} />;
  }

  const contactKeys = new Set(fieldKeys.filter((entry) => entry.isContact).map((entry) => entry.key));
  const factOptions = fieldKeys.filter((entry) => !entry.isContact);

  const questionFields = fields.filter(
    (field) => !(field.suggestedFactKey && contactKeys.has(field.suggestedFactKey)),
  );
  const contactFields = fields.filter(
    (field) => field.suggestedFactKey && contactKeys.has(field.suggestedFactKey),
  );

  // Two questions pointed at one key is legal but lossy: the first answer wins and the second is
  // kept as free text instead. Worth saying here, where it can still be changed.
  const usedKeys = questionFields
    .map((field) => choices[field.key])
    .filter((choice): choice is FieldChoice => choice?.mode === 'fact')
    .map((choice) => choice.factKey);
  const duplicateKeys = new Set(
    usedKeys.filter((key, index) => key !== null && usedKeys.indexOf(key) !== index),
  );

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-body font-semibold text-fg">Check the questions</h3>
        <p className="mt-0.5 text-dense text-fg-muted">
          Aiware Os has read the form and filled these in. Change anything it got wrong.
        </p>
      </div>

      <ul className="divide-y divide-line rounded-card border border-line bg-surface">
        {questionFields.map((field) => {
          const choice = choices[field.key];
          const value = selectValueFor(choice);
          const isDuplicate = choice?.mode === 'fact' && duplicateKeys.has(choice.factKey);
          const selectId = `meta-map-${field.key}`;

          return (
            <li key={field.key} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_calc(var(--spacing)*56)] sm:items-start sm:gap-4">
              <div className="min-w-0">
                <label htmlFor={selectId} className="block text-dense font-medium text-fg">
                  {field.label}
                </label>
                <p className="mt-0.5 truncate font-code text-caption text-fg-subtle">{field.key}</p>
              </div>

              <div className="min-w-0">
                <Select
                  id={selectId}
                  value={value}
                  onChange={(event) => onChange(field.key, choiceFromValue(event.target.value))}
                >
                  {factOptions.map((option) => (
                    <option key={option.key} value={option.key}>
                      {prettyFactKey(option.key)}
                    </option>
                  ))}
                  <option value={EXTRA}>Keep as extra detail</option>
                  <option value={IGNORE}>Ignore this answer</option>
                </Select>

                {field.suggestedFactKey && choice?.factKey !== field.suggestedFactKey ? (
                  <p className="mt-1 text-meta text-fg-subtle">
                    Aiware Os suggested {prettyFactKey(field.suggestedFactKey)}.
                  </p>
                ) : null}

                {isDuplicate ? (
                  <p className="mt-1 flex items-start gap-1 text-meta text-caution">
                    <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
                    Another question is already using this. Only the first answer is stored under it
                    — the rest are kept as extra detail.
                  </p>
                ) : null}

                {choice?.mode === 'ignore' ? (
                  <p className="mt-1 text-meta text-fg-muted">
                    This answer won&apos;t be saved at all.
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      {contactFields.length > 0 ? (
        <div className="rounded-card bg-surface-sunken px-3 py-3 ring-1 ring-inset ring-line">
          <p className="flex items-center gap-1.5 text-dense font-medium text-fg">
            <Icon name="lock" size={14} className="text-fg-subtle" />
            Saved to the contact record
          </p>
          <p className="mt-0.5 text-meta text-fg-muted">
            Read from Meta&apos;s own fields, and never sent to the AI.
          </p>
          <ul className="mt-2 divide-y divide-line">
            {contactFields.map((field) => (
              <li key={field.key} className="flex items-center justify-between gap-3 py-1.5 text-dense">
                <span className="truncate text-fg">{field.label}</span>
                <span className="shrink-0 font-code text-meta text-fg-muted">
                  {field.suggestedFactKey}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
};

export default MetaMappingStep;
