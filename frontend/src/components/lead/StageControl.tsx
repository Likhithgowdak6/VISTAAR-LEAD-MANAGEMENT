import { type ChangeEvent, useCallback, useEffect, useState } from 'react';

import { changeStage, listStages } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { describeStage } from '../../crm/leads/model';
import { TAP_SELECT } from '../../crm/lead-panel/tap';
import { PropRow } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Select } from '../../crm/ui/primitives';
import { BUILTIN_STAGES, mergeStages } from '../../lib/stages';
import { type AuthValue, errorMessage, type StageOption } from '../types';

type Props = {
  conversationId: string;
  stage?: string | null;
  onStageChange?: (stage: string) => void;
};

const StageControl = ({ conversationId, stage, onStageChange }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [stages, setStages] = useState<StageOption[]>(mergeStages());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStages = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listStages({ token, status: 'active' }));
      setStages(mergeStages(payload.data ?? []));
    } catch {
      // Falls back to the built-ins only; the picker still works, just without custom stages.
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadStages();
  }, [loadStages]);

  // The conversation's current stage might have since been archived — keep it selectable so the
  // dropdown doesn't silently fall back to a different value out from under the user.
  const options: StageOption[] =
    stage && !stages.some((option) => option.key === stage)
      ? [...stages, { key: stage, label: stage, color: null, status: 'active' }]
      : stages;

  const handleChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextStage = event.target.value;
    setSaving(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        changeStage({ token, conversationId, stage: nextStage }),
      );
      if (!payload.data?.stage) throw new Error('Stage change was not confirmed.');
      onStageChange?.(payload.data.stage);
    } catch (changeError: unknown) {
      setError(errorMessage(changeError, 'Unable to change stage.'));
    } finally {
      setSaving(false);
    }
  };

  const value = stage ?? (BUILTIN_STAGES[0] as { key: string }).key;

  return (
    <PropRow label="Stage" htmlFor="lead-stage" error={error} hint={saving ? 'Saving stage…' : undefined}>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: describeStage(options, value).color }} />
        <Select id="lead-stage" value={value} onChange={handleChange} disabled={saving} className={cx('min-w-0 flex-1', TAP_SELECT)}>
          {options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
    </PropRow>
  );
};

export default StageControl;
