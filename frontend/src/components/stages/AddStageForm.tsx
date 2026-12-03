import { type FormEvent, useState } from 'react';

import { createStage } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Field, Input } from '../../crm/ui/primitives';
import { ColorField } from '../../crm/workspace-admin/ColorField';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { type AuthValue, errorMessage } from '../types';

// Starts on the key light rather than a generic blue: the swatch is the one control whose value
// is a literal colour, so an off-palette default is the one thing on screen that cannot inherit
// the theme.
const DEFAULT_COLOR = '#ff9e4a';

type Props = {
  onCreated?: () => void;
};

const AddStageForm = ({ onCreated }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [label, setLabel] = useState('');
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || label.trim() === '') {
      return;
    }
    setSaving(true);
    setError(null);

    try {
      await authedRequest((token) =>
        createStage({ token, label: label.trim(), color, key: undefined }),
      );
      setLabel('');
      setColor(DEFAULT_COLOR);
      onCreated?.();
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to add stage.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Add a stage"
      className="border-b border-line bg-surface-sunken/40 px-4 py-3"
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[12rem] flex-1">
          <Field label="Name" htmlFor="stage-label">
            <Input
              id="stage-label"
              required
              placeholder="Hot Lead"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className={TOUCH}
            />
          </Field>
        </div>
        <ColorField id="stage-color" value={color} onChange={setColor} />
        <Button
          type="submit"
          variant="primary"
          icon="plus"
          disabled={saving || label.trim() === ''}
          className={TOUCH}
        >
          {saving ? 'Adding…' : 'Add stage'}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="mt-2 text-meta text-negative">
          {error}
        </p>
      ) : null}
    </form>
  );
};

export default AddStageForm;
