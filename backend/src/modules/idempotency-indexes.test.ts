/**
 * A row with no key must not be in the unique index at all.
 *
 * Both collections used `sparse`, which looks right and is not: a compound sparse index still holds
 * a row that has any one of its fields, and every row has an organizationId. The second reminder a
 * workspace made by hand failed in production, twice, before the index itself was found to be why.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));

const { FollowUpTask } = await import('./followups/followup-task.model.js');
const { CallRecord } = await import('./calls/call-record.model.js');

describe.each([
  ['reminders', FollowUpTask],
  ['call records', CallRecord],
])('%s', (_label, model) => {
  const unique = model.schema.indexes().filter(([, options]) => options?.unique);

  it('are unique per key, among rows that have one', () => {
    expect(unique).toEqual([
      [
        { organizationId: 1, idempotencyKey: 1 },
        expect.objectContaining({
          name: 'uniq_org_idempotency_key',
          partialFilterExpression: { idempotencyKey: { $type: 'string' } },
        }),
      ],
    ]);
  });

  it('do not rely on sparse to leave the others out', () => {
    for (const [keys, options] of model.schema.indexes()) {
      expect(Boolean(options?.sparse) && Object.keys(keys).length > 1).toBe(false);
    }
  });
});
