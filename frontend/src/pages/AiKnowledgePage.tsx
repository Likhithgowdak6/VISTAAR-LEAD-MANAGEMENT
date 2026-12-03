import { useCallback, useEffect, useState } from 'react';

import { listAiKnowledge } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import KnowledgeDialog from '../components/ai-knowledge/KnowledgeDialog';
import KnowledgeRow from '../components/ai-knowledge/KnowledgeRow';
import { type AiKnowledge } from '../components/types';
import { Button, EmptyState, ErrorState, Skeleton } from '../crm/ui/primitives';
import { hasPermission, PERMISSIONS } from '../lib/permissions';

const AiKnowledgePage = () => {
  const { authedRequest, permissions } = useAuth();
  const [knowledge, setKnowledge] = useState<AiKnowledge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const canManage = hasPermission(permissions, PERMISSIONS.AI_KNOWLEDGE_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listAiKnowledge({ token }));
      setKnowledge(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(
        loadError instanceof Error ? loadError.message : 'Unable to load knowledge entries.',
      );
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 xl:max-w-4xl py-5 sm:px-6 sm:py-6 lg:px-8">
      <header className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-baseline gap-2 text-title font-semibold tracking-[-0.01em] text-fg">
            AI knowledge base
            {!loading ? (
              <span className="tnum text-dense font-normal text-fg-subtle">{knowledge.length}</span>
            ) : null}
          </h1>
          <p className="mt-1 max-w-[62ch] text-dense text-fg-muted">
            What the agent knows and how it must behave — prices, policies, and things it must
            never promise. It reads all of this before every reply.
          </p>
        </div>

        {canManage ? (
          <Button
            variant="primary"
            icon="plus"
            onClick={() => setDialogOpen(true)}
            className="self-start max-sm:h-10"
          >
            Tell the AI what to do
          </Button>
        ) : null}
      </header>

      {dialogOpen ? (
        <KnowledgeDialog onClose={() => setDialogOpen(false)} onSaved={load} />
      ) : null}

      {error ? (
        <div className="mb-3">
          <ErrorState message={error} onRetry={load} />
        </div>
      ) : null}

      {loading || !error || knowledge.length > 0 ? (
        <section className="overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
          {loading ? (
            <div role="status" aria-label="Loading knowledge…" className="divide-y divide-line">
              {[0, 1, 2].map((row) => (
                <div key={row} className="px-4 py-3.5">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-3.5 w-40 rounded" />
                    <Skeleton className="h-4 w-14 rounded" />
                  </div>
                  <Skeleton className="mt-2.5 h-3 w-[85%] rounded" />
                  <Skeleton className="mt-1.5 h-3 w-[60%] rounded" />
                </div>
              ))}
            </div>
          ) : null}
          {/* Not shown under a load error: "nothing here yet" would be a claim about entries the
              page never managed to read. */}
          {!loading && !error && knowledge.length === 0 ? (
            <EmptyState
              icon="book"
              compact
              title="Nothing here yet"
              body="Until you add something, the agent runs on its seven built-in safety rules alone."
            />
          ) : null}
          <ul className="divide-y divide-line">
            {knowledge.map((item) => (
              <KnowledgeRow key={item.id} knowledge={item} canManage={canManage} onChanged={load} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
};

export default AiKnowledgePage;
