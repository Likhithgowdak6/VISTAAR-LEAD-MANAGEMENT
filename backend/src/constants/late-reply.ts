/**
 * When it is too late for an automatic answer.
 *
 * A number that was disconnected gets everything it missed in one go when it comes back. Those
 * messages belong in the inbox, but answering them hours after they were written reads as a fault,
 * so they are left for a person. Long enough to cover the retries in inbound-turn.service.ts.
 */
export const LATE_REPLY_AFTER_MS = 30 * 60 * 1000;

/** No known time means it is treated as new: that is how a live message without one arrives. */
export const isTooLateToAnswer = (sentAt: Date | null | undefined, now: Date): boolean =>
  Boolean(sentAt) && now.getTime() - sentAt!.getTime() > LATE_REPLY_AFTER_MS;

/** Only for an order the owner would otherwise believe had been carried out. */
export const OWNER_ORDER_TOO_LATE =
  "This reached me late, so I haven't done it. Please send it again if you still need it.";
