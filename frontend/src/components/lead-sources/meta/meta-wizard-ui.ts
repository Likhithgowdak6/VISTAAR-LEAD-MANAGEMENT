/**
 * Helpers the wizard's steps share.
 *
 * The steps used to share hand-written class strings from here, so six files could not drift into
 * six slightly different inputs. They now use the CRM primitives (Field, Input, Select, Button)
 * and the small pieces in src/crm/lead-sources/ui.tsx instead, which gives the same guarantee
 * and follows both themes.
 */

/** `event_date` -> `Event date`. The stored keys are snake_case; people are not. */
export const prettyFactKey = (key: string): string => {
  const spaced = key.replace(/_/g, ' ');

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
