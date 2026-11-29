import mongoose, { Types } from 'mongoose';
import { type ObjectIdLike } from '../../types/common.js';

export const BANQUET_FIELDS = ['event_date', 'guest_count', 'city', 'timing'] as const;
export const BANQUET_SERVICE_BRIEF =
  'Banquet venue booking. Qualify the event date, guest count, city and timing, then hand over for availability or a quote.';
export const BANQUET_FOLLOW_UP_HOURS = [24, 72, 168] as const;

export async function banquetAppliedAt(organizationId: ObjectIdLike): Promise<Date | null> {
  const id = String(organizationId);
  if (!/^[0-9a-f]{24}$/i.test(id)) return null;
  const org = await mongoose.connection.db?.collection('organizations').findOne(
    { _id: new Types.ObjectId(id), 'salesSetup.template': 'banquet' },
    { projection: { 'salesSetup.appliedAt': 1 } },
  );
  const applied = org?.salesSetup?.appliedAt;
  return applied instanceof Date ? applied : null;
}
