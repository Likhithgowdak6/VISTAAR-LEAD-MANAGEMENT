import { type FormEvent, useState } from 'react';

import { createTag } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Field, Input } from '../../crm/ui/primitives';
import { ColorField } from '../../crm/workspace-admin/ColorField';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { type AuthValue, errorMessage } from '../types';

// The cool fill, so a new tag is on-palette and still distinguishable at a glance from a new
// stage, which defaults to the warm key.
const DEFAULT_COLOR = '#4fd1c5';

type Props = {
  onCreated?: () => void;
};

const AddTagForm = ({ onCreated }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [name, setName] = useState('');
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || name.trim() === '') {
      return;
    }
    setSaving(true);
    setError(null);

    try {
      // The server derives the slug from the name when one is not supplied.
      await authedRequest((token) =>
        createTag({
          token,
          name: name.trim(),
          color,
          description: description.trim() || undefined,
          slug: undefined,
        }),
      );
      setName('');
      setColor(DEFAULT_COLOR);
      setDescription('');
      onCreated?.();
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to add tag.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Add a tag"
      className="border-b border-line bg-surface-sunken/40 px-4 py-3"
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[12rem] flex-1">
          <Field label="Name" htmlFor="tag-name">
            <Input
              id="tag-name"
              required
              placeholder="Budget 50L+"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={TOUCH}
            />
          </Field>
        </div>
        <ColorField id="tag-color" value={color} onChange={setColor} />
      </div>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-[12rem] flex-1">
          <Field label="Description" htmlFor="tag-description" optional>
            <Input
              id="tag-description"
              placeholder="When to use this tag"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              className={TOUCH}
            />
          </Field>
        </div>
        <Button
          type="submit"
          variant="primary"
          icon="plus"
          disabled={saving || name.trim() === ''}
          className={TOUCH}
        >
          {saving ? 'Adding…' : 'Add tag'}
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

export default AddTagForm;
