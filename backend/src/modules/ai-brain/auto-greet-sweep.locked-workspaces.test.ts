/**
 * More locked workspaces than the re-query backstop must not hide an entitled lead. crm-api hit
 * this with a fixed page size; here each re-query widens the page by the rows already seen, so
 * every locked workspace found is excluded in far fewer queries than the backstop allows.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const { createAutoGreetSweepService } = await import('./auto-greet-sweep.service.js');

const NOW = new Date('2026-09-12T10:00:00.000Z');

type Row = {
  _id: { toString: () => string };
  organizationId: string;
  whatsappAccountId: string;
  leadSourceId: string | null;
  aiCategory: string;
  manualOutreachApprovedAt: Date | null;
  manualOriginNote: string | null;
  autoGreetDueAt: Date;
  autoGreetSentAt: Date | null;
};

const row = (id: string, organizationId: string, minutesAgo: number): Row => ({
  _id: { toString: () => id },
  organizationId,
  whatsappAccountId: `wa-${organizationId}`,
  leadSourceId: 'src-1',
  aiCategory: 'wedding',
  manualOutreachApprovedAt: null,
  manualOriginNote: null,
  autoGreetDueAt: new Date(NOW.getTime() - minutesAgo * 60_000),
  autoGreetSentAt: null,
});

const sweepOver = (rows: Row[], locked: Set<string>) => {
  const byId = (id: unknown) => rows.find((r) => r._id.toString() === String(id))!;
  const d = {
    config: { LEAD_AUTO_GREET_MAX_PER_TICK: 5, LEAD_AUTO_GREET_SPACING_MS: 20000 } as never,
    featureEnabled: vi.fn(async (organizationId: unknown) => !locked.has(String(organizationId))),
    findConversationsDueForAutoGreet: vi.fn(
      async ({ limit, excludeOrganizationIds = [] }: { limit: number; excludeOrganizationIds?: unknown[] }) =>
        rows
          .filter((r) => r.autoGreetSentAt === null && !excludeOrganizationIds.map(String).includes(r.organizationId))
          .sort((a, b) => a.autoGreetDueAt.getTime() - b.autoGreetDueAt.getTime())
          .slice(0, limit),
    ),
    claimAutoGreet: vi.fn(async ({ conversationId }: { conversationId: unknown }) => {
      const r = byId(conversationId);
      if (r.autoGreetSentAt !== null) return null;
      r.autoGreetSentAt = NOW;
      return r;
    }),
    releaseAutoGreetClaim: vi.fn(async ({ conversationId }: { conversationId: unknown }) => {
      byId(conversationId).autoGreetSentAt = null;
      return null;
    }),
    markAutoGreetSkipped: vi.fn().mockResolvedValue(null),
    createActivity: vi.fn().mockResolvedValue([]),
    findLeadSourceById: vi.fn().mockResolvedValue({ name: 'Wedding Genie', autoGreetEnabled: true }),
    greetImportedLead: vi.fn().mockResolvedValue(undefined),
    delay: vi.fn().mockResolvedValue(undefined),
    logger: { info: vi.fn(), error: vi.fn() },
    now: () => NOW,
  };
  return { d, run: () => createAutoGreetSweepService(d as never).run() };
};

describe('auto-greet with many locked workspaces at the head of the queue', () => {
  it('greets the entitled lead behind 25 locked workspaces in one sweep, touching none of theirs', async () => {
    const locked = new Set<string>();
    const rows: Row[] = [];
    for (let w = 0; w < 25; w += 1) {
      locked.add(`org-locked-${w}`);
      for (let i = 0; i < 5; i += 1) rows.push(row(`l${w}-${i}`, `org-locked-${w}`, 120 + w * 5 + i));
    }
    rows.push(row('open-1', 'org-open', 5));
    const s = sweepOver(rows, locked);

    await s.run();

    expect(s.d.greetImportedLead).toHaveBeenCalledTimes(1);
    expect(String((s.d.greetImportedLead.mock.calls[0]![0] as { conversation: Row }).conversation._id)).toBe('open-1');
    expect(s.d.claimAutoGreet).toHaveBeenCalledTimes(1);
    expect(rows.filter((r) => r.organizationId !== 'org-open' && r.autoGreetSentAt !== null)).toHaveLength(0);
    expect(s.d.markAutoGreetSkipped).not.toHaveBeenCalled();
    expect(s.d.createActivity).not.toHaveBeenCalled();
  });

  it('still greets when each locked workspace fills a whole page on its own', async () => {
    // One workspace per page is the worst case for the exclusion loop: 30 of them, 400 rows each.
    const locked = new Set<string>();
    const rows: Row[] = [];
    for (let w = 0; w < 30; w += 1) {
      locked.add(`org-locked-${w}`);
      for (let i = 0; i < 400; i += 1) rows.push(row(`l${w}-${i}`, `org-locked-${w}`, 100_000 - w * 1000 - i));
    }
    rows.push(row('open-1', 'org-open', 5));
    const s = sweepOver(rows, locked);

    await s.run();

    expect(s.d.greetImportedLead).toHaveBeenCalledTimes(1);
    expect(rows.filter((r) => r.organizationId !== 'org-open' && r.autoGreetSentAt !== null)).toHaveLength(0);
  });
});
