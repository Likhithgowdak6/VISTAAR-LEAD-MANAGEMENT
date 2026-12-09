import mongoose, { type Model, type Types } from 'mongoose';

import {
  FOLLOWUP_PRIORITIES,
  FOLLOWUP_PRIORITY_VALUES,
  type FollowupPriority,
} from '../../constants/followup-priorities.js';
import {
  FOLLOWUP_STATUSES,
  FOLLOWUP_STATUS_VALUES,
  type FollowupStatus,
} from '../../constants/followup-statuses.js';
import {
  REMINDER_DELIVERY_STATUS_VALUES,
  REMINDER_DELIVERY_STATUSES,
  REMINDER_SOURCE_VALUES,
  REMINDER_SOURCES,
  type ReminderDeliveryStatus,
  type ReminderSource,
} from '../../constants/reminder-channels.js';
import {
  FOLLOWUP_TYPES,
  FOLLOWUP_TYPE_VALUES,
  type FollowupType,
} from '../../constants/followup-types.js';

/** One channel's independent delivery record. See constants/reminder-channels.ts. */
export interface ReminderChannelDelivery {
  status: ReminderDeliveryStatus;
  attempts: number;
  deliveredAt: Date | null;
  error: string | null;
}

export interface FollowUpTaskDocument {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  whatsappAccountId: Types.ObjectId | null;
  conversationId: Types.ObjectId | null;
  assignedTo: Types.ObjectId;
  createdBy: Types.ObjectId;
  type: FollowupType;
  note: string | null;
  dueAt: Date;
  priority: FollowupPriority;
  status: FollowupStatus;
  queueJobId: string | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  deletedAt?: Date | null;
  missedAt: Date | null;
  lastNotificationAt: Date | null;
  /**
   * When the owner's HANDSETS were pushed about this reminder, as distinct from when WhatsApp
   * was. Separate because the two channels retry independently: a WhatsApp send that comes
   * back retryable deliberately leaves `lastNotificationAt` unset so the next sweep tries
   * again, and reusing that field for push would buzz every device on every retry.
   */
  pushNotifiedAt: Date | null;

  /** When the handset was asked to create a Clock alarm - see the schema below. */
  clockAlarmArmedAt: Date | null;

  // Reminder fields - see the schema below for why each exists.
  title: string | null;
  timezone: string | null;
  source: ReminderSource;
  sourceMessageId: string | null;
  sourceQuote: string | null;
  idempotencyKey: string | null;
  deliveryClaimedAt: Date | null;
  whatsappDelivery: ReminderChannelDelivery;
  androidDelivery: ReminderChannelDelivery & { syncedAt: Date | null };
  version: number;

  createdAt: Date;
  updatedAt: Date;
}

const followUpTaskSchema = new mongoose.Schema<FollowUpTaskDocument>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },

    // OPTIONAL SINCE REMINDERS. A lead follow-up has both; a personal reminder ("remind me at
    // 5 to review the campaign") has neither, because it is not about anybody. Required would
    // have forced a second, parallel model for the same lifecycle - due date, claim, deliver,
    // complete - which is exactly the duplication worth avoiding. Every query in the repository
    // already scopes by organizationId, so nothing depends on these being present.
    whatsappAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WhatsAppAccount',
      default: null,
      index: true,
    },

    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      default: null,
      index: true,
    },

    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    type: {
      type: String,
      required: true,
      enum: FOLLOWUP_TYPE_VALUES,
      default: FOLLOWUP_TYPES.CUSTOM,
    },

    note: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },

    dueAt: {
      type: Date,
      required: true,
    },

    priority: {
      type: String,
      required: true,
      enum: FOLLOWUP_PRIORITY_VALUES,
      default: FOLLOWUP_PRIORITIES.NORMAL,
    },

    status: {
      type: String,
      required: true,
      enum: FOLLOWUP_STATUS_VALUES,
      default: FOLLOWUP_STATUSES.PENDING,
    },

    queueJobId: {
      type: String,
      trim: true,
      maxlength: 255,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    deletedAt: {
      type: Date,
      default: null,
    },

    missedAt: {
      type: Date,
      default: null,
    },

    lastNotificationAt: {
      type: Date,
      default: null,
    },

    pushNotifiedAt: {
      type: Date,
      default: null,
    },

    /**
     * When the handset was asked to put this reminder into the phone's Clock app.
     *
     * ITS OWN STAMP, NOT `pushNotifiedAt`. The two messages are different things sent at
     * different times: the clock-arm message goes out up to 24 hours EARLY, because
     * ACTION_SET_ALARM takes an hour and a minute with no date and the Clock app fires at the
     * next occurrence of that time - so arming it any earlier would ring a day too soon. The
     * reminder push goes out when the reminder is actually due. Sharing one stamp would make
     * each suppress the other.
     *
     * STAMPED ON DISPATCH, NOT ON ARRIVAL. The server cannot know whether the Clock app
     * accepted it - the handset may lack the overlay permission, or have no clock app at all.
     * This records that we asked, which is the only thing this side can honestly claim, and is
     * what stops the sweep asking again every five seconds.
     */
    clockAlarmArmedAt: {
      type: Date,
      default: null,
    },

    // ---- Reminder fields -------------------------------------------------
    //
    // A follow-up task and a reminder are the same object: something due at a time, that
    // somebody has to be told about. Everything below is what the task model lacked to be
    // useful as a reminder - a title to show, a timezone the due time means something in, who
    // asked for it, and whether each delivery channel actually worked.

    /** Shown as the headline. `note` stays the long-form description. */
    title: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },

    /**
     * The IANA zone the due time was computed in - never the server's, which runs UTC.
     *
     * Stored per reminder rather than read from config at delivery time because the answer must
     * not move: "tomorrow at 5 PM" resolved against Asia/Kolkata is a fixed instant, and it has
     * to stay that instant even if the organisation's timezone is changed next week.
     */
    timezone: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },

    source: {
      type: String,
      required: true,
      enum: REMINDER_SOURCE_VALUES,
      default: REMINDER_SOURCES.MANUAL,
    },

    /** The inbound WhatsApp message this was extracted from, when it was extracted at all. */
    sourceMessageId: {
      type: String,
      trim: true,
      maxlength: 255,
      default: null,
    },

    /**
     * The lead's own words, kept so the owner can see WHY they are being reminded.
     *
     * "Rahul asked to be contacted" is only trustworthy if the sentence behind it survives. A
     * short quote, not the transcript.
     */
    sourceQuote: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    /**
     * Duplicate protection, and the reason a retried webhook or a repeated burst cannot create
     * two reminders for one sentence. Sparse+unique: most rows (manual ones) have no key, and a
     * plain unique index would collide on the second null.
     */
    /**
     * NO `default: null`, and that absence is load-bearing.
     *
     * The unique index below is sparse, and sparse skips documents where the field is ABSENT -
     * not those where it is null. Defaulting to null therefore put every manually-created
     * reminder into the index under the same key, and the second one in an organisation failed
     * with E11000. Leaving it undefined keeps them out of the index entirely, which is what
     * sparse was chosen for.
     */
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 255,
    },

    // ---- Delivery ---------------------------------------------------------
    //
    // Two channels, two independent records. See constants/reminder-channels.ts for why these
    // cannot be collapsed into one status: a WhatsApp send failing says nothing about whether
    // the handset rang, and the owner needs to know which of the two reached them.

    /** Claim/lease stamp. Non-null means a worker has taken this reminder and is delivering it. */
    deliveryClaimedAt: {
      type: Date,
      default: null,
    },

    whatsappDelivery: {
      status: {
        type: String,
        enum: REMINDER_DELIVERY_STATUS_VALUES,
        default: REMINDER_DELIVERY_STATUSES.PENDING,
      },
      attempts: { type: Number, default: 0, min: 0 },
      deliveredAt: { type: Date, default: null },
      error: { type: String, trim: true, maxlength: 500, default: null },
    },

    androidDelivery: {
      status: {
        type: String,
        enum: REMINDER_DELIVERY_STATUS_VALUES,
        default: REMINDER_DELIVERY_STATUSES.PENDING,
      },
      attempts: { type: Number, default: 0, min: 0 },
      /** Written by the DEVICE when it confirms it scheduled or fired the local alarm. */
      deliveredAt: { type: Date, default: null },
      /** When the handset last pulled this reminder down. Null = it has never seen it. */
      syncedAt: { type: Date, default: null },
      error: { type: String, trim: true, maxlength: 500, default: null },
    },

    /**
     * Bumped on every change that affects the device alarm - time, title, cancellation.
     *
     * This is what stops the app stacking duplicate alarms. The handset keeps the version it
     * scheduled; on sync it reschedules only when the server's number is higher, so re-syncing
     * the same reminder ten times is a no-op, and a rescheduled reminder is cancelled and
     * re-armed exactly once.
     */
    version: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
    },
  },
  {
    timestamps: true,
  },
);

followUpTaskSchema.index({
  organizationId: 1,
  assignedTo: 1,
  status: 1,
  dueAt: 1,
});

followUpTaskSchema.index({
  organizationId: 1,
  conversationId: 1,
  status: 1,
  dueAt: 1,
});

followUpTaskSchema.index({
  organizationId: 1,
  whatsappAccountId: 1,
  status: 1,
  dueAt: 1,
});

/**
 * THE SCHEDULER'S INDEX. Every sweep asks the same question - "what is pending, due, and not
 * already claimed?" - across all organisations, so this one is deliberately NOT org-scoped
 * like the three above. Without it the sweep is a collection scan every interval, forever.
 */
followUpTaskSchema.index({
  status: 1,
  dueAt: 1,
  deliveryClaimedAt: 1,
});

/**
 * The Clock-alarm sweep's index: "what is pending, falls due in the next day, and has not been
 * handed to a handset's Clock app yet?"
 *
 * ITS OWN INDEX RATHER THAN THE SCHEDULER'S. `{status, dueAt, deliveryClaimedAt}` above would
 * serve the status and dueAt part, then load every pending task in the next 24 hours and
 * discard the armed ones in memory. `clockAlarmArmedAt` is the selective term here - once a
 * reminder has been armed it stays armed - and this sweep runs on the same five-second tick as
 * everything else, so the discarded work would be repeated 17,280 times a day.
 */
followUpTaskSchema.index({
  status: 1,
  clockAlarmArmedAt: 1,
  dueAt: 1,
});

/**
 * Duplicate protection for extracted reminders. Sparse because manual reminders carry no key
 * and a plain unique index would collide on the second null.
 */
followUpTaskSchema.index(
  { organizationId: 1, idempotencyKey: 1 },
  { unique: true, sparse: true },
);

/** The handset's sync query: "everything of mine that changed since I last looked." */
followUpTaskSchema.index({
  organizationId: 1,
  assignedTo: 1,
  updatedAt: -1,
});

export const FollowUpTask: Model<FollowUpTaskDocument> =
  (mongoose.models.FollowUpTask as Model<FollowUpTaskDocument> | undefined) ??
  mongoose.model<FollowUpTaskDocument>('FollowUpTask', followUpTaskSchema);
