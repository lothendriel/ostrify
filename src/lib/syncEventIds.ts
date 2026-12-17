/** Last remote event whose encrypted payload this device decoded, per account and feature. */
const HEX = /^[0-9a-f]{64}$/;
const PREFIX = 'ostrify:last-synced-event:v1:';

export type SyncedFeature = 'holiday-themes' | 'radio-favorites' | 'audiobook-library';

function key(pubkey: string, feature: SyncedFeature): string {
  return `${PREFIX}${feature}:${pubkey}`;
}

export function lastSyncedEventId(pubkey: string, feature: SyncedFeature): string | null {
  try {
    const value = localStorage.getItem(key(pubkey, feature));
    return value && HEX.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** Only record an ID once its content was decoded and merged; failures stay retryable. */
export function rememberSyncedEventId(pubkey: string, feature: SyncedFeature, eventId: string): void {
  if (!HEX.test(eventId)) return;
  try {
    localStorage.setItem(key(pubkey, feature), eventId);
  } catch {
    // Storage is optional; a later sync may decrypt the same event once more.
  }
}
