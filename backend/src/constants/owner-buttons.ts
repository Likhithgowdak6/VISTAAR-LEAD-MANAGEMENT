/**
 * What a button on an owner message sends back. Each id is the answer the owner could have typed,
 * so a tap and a typed reply take the same path. crm-api sends the same ids
 * (crm-api/app/owner_approval_card.py, payment_followup.py).
 */
export const OWNER_BUTTON_IDS: ReadonlySet<string> = new Set([
  '1',
  '2',
  '3',
  'send',
  'skip',
  'received',
  'pending',
]);
