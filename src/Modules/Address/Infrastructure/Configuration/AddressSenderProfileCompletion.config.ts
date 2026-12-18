/**
 * Process-level feature switch for completing the canonical User name while
 * creating an address. Sender names remain address snapshots regardless.
 */
export function loadAddressSenderProfileCompletionEnabled(
  value = process.env.ADDRESS_SENDER_PROFILE_COMPLETION_ENABLED,
): boolean {
  const configured = value?.trim().toLowerCase();
  if (configured === undefined || configured === '') return true;
  if (['true', '1', 'yes'].includes(configured)) return true;
  if (['false', '0', 'no'].includes(configured)) return false;
  throw new Error('ADDRESS_SENDER_PROFILE_COMPLETION_ENABLED must be a boolean (true/false, 1/0, yes/no).');
}
