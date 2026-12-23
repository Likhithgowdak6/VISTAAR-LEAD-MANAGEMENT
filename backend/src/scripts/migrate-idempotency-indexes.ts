/**
 * One-off index migration for reminders and call records.
 *
 * Both had a unique index on `(organizationId, idempotencyKey)` marked `sparse`, on the belief that
 * sparse leaves out rows with no key. It does not here: a COMPOUND sparse index leaves a row out
 * only when it has none of the indexed fields, and every row has an organizationId. So a workspace
 * could hold one reminder made by hand, ever, and adding a second returned "Internal server error".
 *
 * The models now declare a partial index that covers only rows with a key. The new one is built
 * first and the old one dropped after, so duplicate protection never lapses. Safe to run twice.
 *
 *   npm run migrate:idempotency-indexes            # report only
 *   npm run migrate:idempotency-indexes -- --apply # build the new indexes, drop the old ones
 */
import { type Model } from 'mongoose';

import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { CallRecord } from '../modules/calls/call-record.model.js';
import { FollowUpTask } from '../modules/followups/followup-task.model.js';

const LEGACY_INDEX_NAME = 'organizationId_1_idempotencyKey_1';
const apply = process.argv.includes('--apply');

const migrate = async (model: Model<unknown>): Promise<void> => {
  const { collection } = model;

  if (apply) {
    await model.createIndexes();
  }

  const indexes = await collection.indexes();
  const legacy = indexes.find((index) => index.name === LEGACY_INDEX_NAME && index.sparse);
  const replacement = indexes.find(
    (index) => index.unique && index.partialFilterExpression?.idempotencyKey,
  );

  if (apply && legacy && replacement) {
    await collection.dropIndex(LEGACY_INDEX_NAME);
  }

  console.log(
    `${collection.name}: new index ${replacement ? 'present' : 'missing'}, old index ` +
      `${legacy ? (apply && replacement ? 'dropped' : 'still there') : 'already gone'}.`,
  );
};

const run = async (): Promise<void> => {
  await connectDatabase();
  await migrate(FollowUpTask as Model<unknown>);
  await migrate(CallRecord as Model<unknown>);
  await disconnectDatabase();
};

run().catch(async (error: unknown) => {
  const err = error as { name?: string; message?: string };
  console.error('Idempotency index migration failed.', { name: err?.name, message: err?.message });
  await disconnectDatabase().catch(() => {});
  process.exitCode = 1;
});
