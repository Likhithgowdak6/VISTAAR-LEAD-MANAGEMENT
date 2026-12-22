import { type ChangeEvent, useCallback, useEffect, useState } from 'react';

import { changeAiCategory, listAiCategories } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP_SELECT } from '../../crm/lead-panel/tap';
import { PropRow } from '../../crm/lead-panel/ui';
import { Button, Select } from '../../crm/ui/primitives';
import { type AuthValue, errorMessage } from '../types';

type Props = {
  conversationId: string;
  /** The backend's `aiCategory` - a playbook key like `birthday`, or `unknown`/absent. */
  aiCategory?: string | null;
  onCategoryChange?: (aiCategory: string) => void;
};

/** `half_saree` -> `Half saree`. The keys are snake_case; nobody wants to read that. */
const labelFor = (key: string): string => {
  const spaced = key.replace(/_/g, ' ');

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const UNKNOWN = 'unknown';

/**
 * Which service playbook this enquiry is handled under, and the only way to correct it.
 *
 * Not cosmetic: the category decides which questions the AI asks, which brief it reads, and which
 * proposal template gets rendered (see the backend's ai-brain/category-playbooks.ts). The model
 * classifies once and then deliberately refuses to change its own mind - that stops it swapping
 * the playbook mid-conversation, but it also means a bad first guess sticks forever unless a
 * person can intervene. This is that intervention.
 *
 * `unknown` is shown rather than hidden, deliberately. A conversation the AI has not classified is
 * running on the generic fallback, and that is exactly what an owner would want to notice on a lead
 * that has been talking for a while - hiding it would make the generic case indistinguishable from
 * a correctly classified one.
 */
const ServiceSection = ({ conversationId, aiCategory, onCategoryChange }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const category = (aiCategory ?? '').trim() || UNKNOWN;

  const [categories, setCategories] = useState<string[]>([category]);
  const [catalogError, setCatalogError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCategories = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listAiCategories({ token }));
      setCategories(payload.data ?? []);
      setCatalogError(false);
    } catch {
      setCatalogError(true);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadCategories();
  }, [loadCategories]);

  // A category stored by an older build might not be in the table any more - keep it selectable
  // so the dropdown never silently shows a different service than the one in the database.
  const options = categories.includes(category) ? categories : [...categories, category];

  const handleChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const next = event.target.value;
    setSaving(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        changeAiCategory({ token, conversationId, aiCategory: next }),
      );
      if (!payload.data?.aiCategory) throw new Error('Service change was not confirmed.');
      onCategoryChange?.(payload.data.aiCategory);
    } catch (changeError: unknown) {
      setError(errorMessage(changeError, 'Unable to change the service.'));
    } finally {
      setSaving(false);
    }
  };

  const unclassified = category === UNKNOWN;

  return (
    <PropRow
      label="Service"
      htmlFor="lead-service"
      error={error}
      hint={
        saving ? 'Saving service…' : unclassified
          ? 'Using the general playbook until the lead says what the occasion is. Set it yourself to steer the AI’s questions now.'
          : 'Decides which questions the AI asks and which brief it follows.'
      }
    >
      <Select id="lead-service" value={category} onChange={handleChange} disabled={saving} className={TAP_SELECT}>
        {options.map((key) => (
          <option key={key} value={key}>
            {key === UNKNOWN ? 'Not identified yet' : labelFor(key)}
          </option>
        ))}
      </Select>
      {catalogError ? (
        <Button size="xs" variant="secondary" onClick={loadCategories} className="mt-1">
          Retry loading services
        </Button>
      ) : null}
    </PropRow>
  );
};

export default ServiceSection;
