import { useCallback, useEffect, useState } from 'react';

import { listStages } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import AddStageForm from '../components/stages/AddStageForm';
import StageRow from '../components/stages/StageRow';
import { type Stage } from '../components/types';
import { describeStage } from '../crm/leads/model';
import { EmptyState, ErrorState, Section, StageMark } from '../crm/ui/primitives';
import { AdminPage, ListSkeleton } from '../crm/workspace-admin/layout';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { BUILTIN_STAGES, mergeStages } from '../lib/stages';

interface StagesPageProps {
  embedded?: boolean;
}

const StagesPage = ({ embedded = false }: StagesPageProps) => {
  const { authedRequest, permissions } = useAuth();
  const [stages, setStages] = useState<Stage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.CRM_STAGE_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listStages({ token }));
      setStages(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load stages.');
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  // The same pipeline order and colours the lead screens use, so a stage looks the same here as
  // it does on a lead. Presentation only.
  const merged = mergeStages(stages);

  const content = (
    <div className="space-y-5">
      <Section
        title="Built-in stages"
        description="Permanent. Every workspace has these seven."
      >
        <ol className="divide-y divide-line">
          {BUILTIN_STAGES.map((stage) => {
            const mark = describeStage(merged, stage.key);
            return (
              <li key={stage.key} className="flex min-h-11 items-center gap-3 px-4 py-2">
                <StageMark name={stage.label} index={mark.index} total={mark.total} color={mark.color} />
                {mark.terminal ? (
                  <span className="ml-auto text-meta text-fg-subtle">End state</span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </Section>

      <Section
        title="Custom stages"
        description="Once added, everyone can pick them on a lead."
        actions={!loading && !error ? <span className="tnum text-meta text-fg-subtle">{stages.length}</span> : null}
      >
        {canManage ? <AddStageForm onCreated={load} /> : null}
        {loading ? <ListSkeleton rows={2} label="Loading stages…" /> : null}
        {error ? (
          <div className="px-4 py-3">
            <ErrorState message={error} onRetry={load} />
          </div>
        ) : null}
        {!loading && !error && stages.length === 0 ? (
          <EmptyState
            compact
            icon="kanban"
            title="No custom stages yet"
            body={canManage ? 'Add one above, such as a site visit between proposal and booking.' : 'An admin can add custom stages.'}
          />
        ) : null}
        {stages.length > 0 ? (
          <ul className="divide-y divide-line">
            {stages.map((stage) => {
              const mark = describeStage(merged, stage.key);
              return (
                <StageRow
                  key={stage.id}
                  stage={stage}
                  canManage={canManage}
                  onChanged={load}
                  pipeline={{ index: mark.index, total: mark.total, color: mark.color }}
                />
              );
            })}
          </ul>
        ) : null}
      </Section>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <AdminPage
      title="Lead stages"
      description="The 7 built-in stages (New, Contacted, Qualified, Proposal, Won, Lost, Closed) are permanent. Add custom stages here — once added, everyone can pick them on a lead."
    >
      {content}
    </AdminPage>
  );
};

export default StagesPage;
