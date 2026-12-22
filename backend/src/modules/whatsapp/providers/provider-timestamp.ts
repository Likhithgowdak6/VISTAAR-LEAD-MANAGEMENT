/**
 * WhatsApp timestamps arrive as seconds (a number, a Long, or a string from the Cloud API).
 * Converted to a Date, or null when unusable.
 */
export const resolveProviderTimestamp = (timestamp: unknown): Date | null => {
  if (timestamp === null || timestamp === undefined) {
    return null;
  }

  const seconds = Number(timestamp);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }

  return new Date(seconds * 1000);
};
