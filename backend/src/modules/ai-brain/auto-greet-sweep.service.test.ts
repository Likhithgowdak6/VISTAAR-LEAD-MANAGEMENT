/**
 * The auto-greet sweep — the only path where this system speaks to someone who never messaged it.
 *
 * What is checked is the pacing and the escape hatches, because the failure here is not a bad
 * message, it is a banned WhatsApp number and every conversation on it gone with it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const { createAutoGreetSweepService } = await import('./auto-greet-sweep.service.js');

const NOW = new Date('2026-09-12T10:00:00.000Z');

// The three nullable fields are annotated rather than inferred: a hand-added lead sets
// leadSourceId to null and manualOutreachApprovedAt to a date, and TypeScript would otherwise
// narrow them to the literal types of the defaults and reject those overrides.
const conversation = (id: string) => ({
  _id: { toString: () => id },
  organizationId: 'org-1',
  leadSourceId: 'src-1' as string | null,
  aiCategory: 'wedding',
  manualOutreachApprovedAt: null as Date | null,
  manualOriginNote: null as string | null,
});

const deps = (due: ReturnType<typeof conversation>[] = []) => ({
  config: { LEAD_AUTO_GREET_MAX_PER_TICK: 5, LEAD_AUTO_GREET_SPACING_MS: 20000 } as never,
  findConversationsDueForAutoGreet: vi.fn().mockResolvedValue(due),
  claimAutoGreet: vi.fn().mockImplementation(({ conversationId }) => ({ _id: conversationId })),
  releaseAutoGreetClaim: vi.fn().mockResolvedValue(null),
  findLeadSourceById: vi
    .fn()
    .mockResolvedValue({ name: 'Wedding Genie', autoGreetEnabled: true }),
  greetImportedLead: vi.fn().mockResolvedValue(undefined),
  delay: vi.fn().mockResolvedValue(undefined),
  logger: { info: vi.fn(), error: vi.fn() },
  now: () => NOW,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('pacing', () => {
  it('asks for no more than the per-sweep budget', async () => {
    const d = deps();

    await createAutoGreetSweepService(d).run();

    // The cap is applied in the query, not after: fetching 200 and greeting 5 would still walk
    // 200 documents every minute for nothing.
    expect(d.findConversationsDueForAutoGreet).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 5, dueBefore: NOW }),
    );
  });

  it('waits between sends, but not after the last one', async () => {
    const d = deps([conversation('c1'), conversation('c2')]);

    await createAutoGreetSweepService(d).run();

    expect(d.greetImportedLead).toHaveBeenCalledTimes(2);
    // Five messages in five seconds reads as a bot. One trailing pause would just delay the tick.
    expect(d.delay).toHaveBeenCalledTimes(1);
    expect(d.delay).toHaveBeenCalledWith(20000);
  });

  it('does nothing, quietly, when nothing is due', async () => {
    const d = deps();

    await createAutoGreetSweepService(d).run();

    expect(d.claimAutoGreet).not.toHaveBeenCalled();
    expect(d.logger.info).not.toHaveBeenCalled();
  });
});

describe('changing your mind during the pause', () => {
  it('skips a lead whose source was switched off while it waited', async () => {
    const d = deps([conversation('c1')]);
    d.findLeadSourceById.mockResolvedValue({ name: 'Wedding Genie', autoGreetEnabled: false });

    await createAutoGreetSweepService(d).run();

    // The whole point of a delay is that it is a window in which the owner can still stop it.
    expect(d.greetImportedLead).not.toHaveBeenCalled();
  });

  it('skips a lead whose source has since been deleted', async () => {
    const d = deps([conversation('c1')]);
    d.findLeadSourceById.mockResolvedValue(null);

    await createAutoGreetSweepService(d).run();

    // This used to greet. It was changed when the gate was rewritten as "what says we MAY message
    // first" rather than "what says we may not": the old shape needed a lead source to exist in
    // order to refuse anything, so a missing one fell straight through.
    //
    // A deleted source is the absence of evidence of consent, not evidence of consent - and
    // deleting the whole source is a louder change of mind than flicking its toggle off, which
    // the test above already honours. The two outcomes are not symmetrical either: a greeting
    // dropped leaves the lead sitting in the inbox for the owner to message himself, while a
    // greeting sent to someone whose form he just deleted cannot be taken back.
    expect(d.greetImportedLead).not.toHaveBeenCalled();
  });

  it('refuses to greet a hand-added lead nobody approved', async () => {
    const d = deps([{ ...conversation('c1'), leadSourceId: null, manualOutreachApprovedAt: null }]);

    await createAutoGreetSweepService(d).run();

    // The regression this pins: the gate used to read `if (leadSource && ...)`, and a manually
    // added lead has no lead source at all - so the check was skipped entirely and the greeting
    // fired unconditionally. Cold outbound was permanently on, and invisible, for exactly the
    // leads where a person typed the number in by hand.
    expect(d.findLeadSourceById).not.toHaveBeenCalled();
    expect(d.greetImportedLead).not.toHaveBeenCalled();
  });

  it('greets a hand-added lead the owner did approve, without claiming a form', async () => {
    const d = deps([
      {
        ...conversation('c1'),
        leadSourceId: null,
        manualOutreachApprovedAt: new Date('2026-09-21T09:00:00.000Z'),
        manualOriginNote: 'met at the wedding expo',
      },
    ]);

    await createAutoGreetSweepService(d).run();

    expect(d.greetImportedLead).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'manual', originNote: 'met at the wedding expo' }),
    );
  });
});

describe('claims', () => {
  it('greets only what it successfully claimed', async () => {
    const d = deps([conversation('c1'), conversation('c2')]);
    d.claimAutoGreet.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'c2' });

    await createAutoGreetSweepService(d).run();

    // Another sweep got there first. Two "hi, you filled our form" messages is the worst possible
    // first impression.
    expect(d.greetImportedLead).toHaveBeenCalledTimes(1);
  });

  it('hands the claim back when the send fails', async () => {
    const d = deps([conversation('c1')]);
    d.greetImportedLead.mockRejectedValue(new Error('no session'));

    await createAutoGreetSweepService(d).run();

    // At-least-once on purpose: an unsent greeting is a lead who heard nothing while the owner
    // was told the AI had it.
    expect(d.releaseAutoGreetClaim).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1' }),
    );
    expect(d.logger.error).toHaveBeenCalled();
  });

  it('carries on to the next lead after one fails', async () => {
    const d = deps([conversation('c1'), conversation('c2')]);
    d.greetImportedLead.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(undefined);

    await createAutoGreetSweepService(d).run();

    expect(d.greetImportedLead).toHaveBeenCalledTimes(2);
  });
});

/**
 * Follow-ups locked in Admin, then unlocked. Driven against a small in-memory store that honours
 * the same contract as the repository (due filter, $nin exclusion, compare-and-set claim), so the
 * assertions are about what is left in the store as well as what was called.
 */
describe('Follow-ups lock and unlock', () => {
  type Row = {
    _id: { toString: () => string };
    organizationId: string;
    whatsappAccountId: string;
    leadSourceId: string | null;
    aiCategory: string;
    manualOutreachApprovedAt: Date | null;
    manualOriginNote: string | null;
    autoGreetDueAt: Date | null;
    autoGreetSentAt: Date | null;
    autoGreetSkippedReason: string | null;
  };

  const row = (id: string, organizationId: string, dueAt: Date): Row => ({
    ...conversation(id),
    organizationId,
    whatsappAccountId: `wa-${organizationId}`,
    autoGreetDueAt: dueAt,
    autoGreetSentAt: null,
    autoGreetSkippedReason: null,
  });

  const store = (rows: Row[], { maxPerSweep = 5 }: { maxPerSweep?: number } = {}) => {
    const locked = new Set<string>();
    let clock = NOW;
    const byId = (id: unknown) => rows.find((r) => r._id.toString() === String(id))!;

    const d = {
      config: { LEAD_AUTO_GREET_MAX_PER_TICK: maxPerSweep, LEAD_AUTO_GREET_SPACING_MS: 20000 } as never,
      featureEnabled: vi.fn(
        async (organizationId: unknown, _key: 'ai_followups') => !locked.has(String(organizationId)),
      ),
      findConversationsDueForAutoGreet: vi.fn(
        async ({
          dueBefore,
          limit,
          excludeOrganizationIds = [],
        }: {
          dueBefore: Date;
          limit: number;
          excludeOrganizationIds?: unknown[];
        }) =>
          rows
            .filter(
              (r) =>
                r.autoGreetDueAt !== null &&
                r.autoGreetDueAt <= dueBefore &&
                r.autoGreetSentAt === null &&
                !excludeOrganizationIds.map(String).includes(r.organizationId),
            )
            .sort((a, b) => a.autoGreetDueAt!.getTime() - b.autoGreetDueAt!.getTime())
            .slice(0, limit),
      ),
      claimAutoGreet: vi.fn(async ({ conversationId }: { conversationId: unknown }) => {
        const r = byId(conversationId);
        if (r.autoGreetSentAt !== null) return null;
        r.autoGreetSentAt = clock;
        return r;
      }),
      releaseAutoGreetClaim: vi.fn(async ({ conversationId }: { conversationId: unknown }) => {
        byId(conversationId).autoGreetSentAt = null;
        return null;
      }),
      markAutoGreetSkipped: vi.fn(
        async ({ conversationId, reason }: { conversationId: unknown; reason: string }) => {
          byId(conversationId).autoGreetSkippedReason = reason;
          return null;
        },
      ),
      createActivity: vi.fn().mockResolvedValue([]),
      findLeadSourceById: vi.fn().mockResolvedValue({ name: 'Wedding Genie', autoGreetEnabled: true }),
      // Stands in for the brain call AND the enqueue: nothing reaches the AI provider, the credit
      // ledger or the outbound queue without passing through here.
      greetImportedLead: vi.fn().mockResolvedValue(undefined),
      delay: vi.fn().mockResolvedValue(undefined),
      logger: { info: vi.fn(), error: vi.fn() },
      now: () => clock,
    };

    return {
      d,
      rows,
      locked,
      at: (date: Date) => {
        clock = date;
      },
      sweep: () => createAutoGreetSweepService(d as never).run(),
      greeted: () =>
        d.greetImportedLead.mock.calls.map(([p]) => String((p as unknown as { conversation: Row }).conversation._id)),
    };
  };

  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

  it('queues -> lock -> nothing claimed, sent or charged -> unlock -> exactly one greeting', async () => {
    const dueAt = minutes(-1);
    const s = store([row('g1', 'org-1', dueAt)]);
    s.locked.add('org-1');

    // Several ticks while locked: the sweep runs every minute.
    for (const n of [0, 1, 2, 3]) {
      s.at(minutes(n));
      await s.sweep();
    }

    expect(s.d.claimAutoGreet).not.toHaveBeenCalled();
    expect(s.d.greetImportedLead).not.toHaveBeenCalled();
    // No timeline row per tick, and the due fields are untouched so the schedule resumes.
    expect(s.d.createActivity).not.toHaveBeenCalled();
    expect(s.d.markAutoGreetSkipped).not.toHaveBeenCalled();
    expect(s.rows[0]).toMatchObject({ autoGreetDueAt: dueAt, autoGreetSentAt: null, autoGreetSkippedReason: null });

    s.locked.delete('org-1');
    s.at(minutes(5));
    await s.sweep();
    s.at(minutes(6));
    await s.sweep();

    expect(s.greeted()).toEqual(['g1']);
    expect(s.d.createActivity).not.toHaveBeenCalled();
  });

  it('reads the entitlement once per workspace per sweep before claiming', async () => {
    const s = store([row('g1', 'org-1', minutes(-3)), row('g2', 'org-1', minutes(-2))]);
    s.locked.add('org-1');

    await s.sweep();

    expect(s.d.featureEnabled).toHaveBeenCalledTimes(1);
    expect(s.d.featureEnabled).toHaveBeenCalledWith('org-1', 'ai_followups');
  });

  it('hands the claim back when the lock lands between the claim and the AI call', async () => {
    const s = store([row('g1', 'org-1', minutes(-1))]);
    // First read (before the claim) says entitled; the fresh read just before the brain says locked.
    s.d.featureEnabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await s.sweep();

    expect(s.d.claimAutoGreet).toHaveBeenCalledTimes(1);
    expect(s.d.releaseAutoGreetClaim).toHaveBeenCalledTimes(1);
    expect(s.d.greetImportedLead).not.toHaveBeenCalled();
    expect(s.d.createActivity).not.toHaveBeenCalled();
    expect(s.rows[0]!.autoGreetSentAt).toBeNull();

    // Unlocked (the fake falls back to the empty lock set): it goes out once, on the next tick.
    s.at(minutes(1));
    await s.sweep();
    await s.sweep();
    expect(s.greeted()).toEqual(['g1']);
  });

  it('does not let a locked workspace at the head of the queue starve the others', async () => {
    const s = store(
      [
        row('l1', 'org-locked', minutes(-30)),
        row('l2', 'org-locked', minutes(-29)),
        row('l3', 'org-locked', minutes(-28)),
        row('b1', 'org-2', minutes(-5)),
        row('b2', 'org-2', minutes(-4)),
      ],
      { maxPerSweep: 2 },
    );
    s.locked.add('org-locked');

    await s.sweep();

    expect(s.greeted()).toEqual(['b1', 'b2']);
    expect(s.d.findConversationsDueForAutoGreet).toHaveBeenLastCalledWith(
      expect.objectContaining({ excludeOrganizationIds: ['org-locked'] }),
    );
    expect(s.d.claimAutoGreet).not.toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-locked' }),
    );
  });

  it('keeps the per-sweep budget and the spacing after an unlock', async () => {
    const s = store(
      [1, 2, 3, 4, 5, 6, 7].map((n) => row(`g${n}`, 'org-1', minutes(-60 + n))),
      { maxPerSweep: 5 },
    );
    s.locked.add('org-1');
    await s.sweep();
    s.locked.delete('org-1');

    await s.sweep();

    // A backlog stays a backlog: five now, paced, the rest on the next tick.
    expect(s.greeted()).toEqual(['g1', 'g2', 'g3', 'g4', 'g5']);
    expect(s.d.delay).toHaveBeenCalledTimes(4);

    await s.sweep();
    expect(s.greeted()).toEqual(['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7']);
  });

  it('closes out a greeting that went stale while locked, with no AI call, instead of sending it', async () => {
    const s = store([row('old', 'org-1', minutes(-60)), row('fresh', 'org-1', minutes(-1))]);
    s.locked.add('org-1');
    await s.sweep();

    // Unlocked 13 hours later: both are now more than 12h late - nothing stale may burst out.
    s.locked.delete('org-1');
    s.at(new Date(NOW.getTime() + 13 * 60 * 60 * 1000));
    await s.sweep();

    expect(s.d.greetImportedLead).not.toHaveBeenCalled();
    expect(s.d.markAutoGreetSkipped).toHaveBeenCalledTimes(2);
    expect(s.rows.map((r) => r.autoGreetSkippedReason)).toEqual(['too_late', 'too_late']);
    expect(s.d.createActivity).toHaveBeenCalledTimes(2);
    expect(s.d.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ai_brain.auto_greet_skipped',
        metadata: expect.objectContaining({ reason: 'too_late' }),
      }),
    );

    // Closed for good: the next tick does nothing at all.
    await s.sweep();
    expect(s.d.greetImportedLead).not.toHaveBeenCalled();
    expect(s.d.createActivity).toHaveBeenCalledTimes(2);
  });

  it('still sends a greeting that is late but inside the 12-hour window', async () => {
    const s = store([row('g1', 'org-1', minutes(-1))]);
    s.at(new Date(minutes(-1).getTime() + 11 * 60 * 60 * 1000));

    await s.sweep();

    expect(s.greeted()).toEqual(['g1']);
    expect(s.d.markAutoGreetSkipped).not.toHaveBeenCalled();
  });

  it('sees a lock that lands during the spacing pause and hands the claim back', async () => {
    const s = store([row('g1', 'org-1', minutes(-3)), row('g2', 'org-1', minutes(-2))]);
    // The pause before the second greeting is when Admin locks Follow-ups. The fresh entitlement
    // read must come after it, as the last thing before the brain is called.
    s.d.delay.mockImplementation(async () => {
      s.locked.add('org-1');
    });

    await s.sweep();

    expect(s.d.delay).toHaveBeenCalledTimes(1);
    expect(s.greeted()).toEqual(['g1']);
    expect(s.d.releaseAutoGreetClaim).toHaveBeenCalledTimes(1);
    expect(s.d.releaseAutoGreetClaim).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: s.rows[1]!._id, organizationId: 'org-1' }),
    );
    expect(s.d.createActivity).not.toHaveBeenCalled();
    expect(s.d.markAutoGreetSkipped).not.toHaveBeenCalled();
    // Left due and unclaimed, so it goes out on the normal schedule after an unlock.
    expect(s.rows[1]).toMatchObject({ autoGreetSentAt: null, autoGreetSkippedReason: null });
  });

  it('does not let too-late close-outs use up the per-sweep budget', async () => {
    const later = new Date(NOW.getTime() + 13 * 60 * 60 * 1000);
    const s = store(
      [
        row('s1', 'org-1', minutes(-60)),
        row('s2', 'org-1', minutes(-59)),
        row('s3', 'org-1', minutes(-58)),
        // Due well inside the 12-hour window at `later`.
        row('fresh', 'org-1', new Date(later.getTime() - 60_000)),
      ],
      { maxPerSweep: 2 },
    );
    s.at(later);

    await s.sweep();

    // Three stale rows ahead of it in the queue and a budget of two: the fresh lead is still
    // greeted in this same sweep, as crm-api does.
    expect(s.rows.slice(0, 3).map((r) => r.autoGreetSkippedReason)).toEqual(['too_late', 'too_late', 'too_late']);
    expect(s.d.createActivity).toHaveBeenCalledTimes(3);
    expect(s.greeted()).toEqual(['fresh']);
  });
});
