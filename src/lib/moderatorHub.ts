import { BLOCKLIST_MODERATOR_PUBKEYS } from '@/lib/artistBlocklist';

/**
 * The moderator hub (/moderator) and its account-switcher link are visible only to the
 * two Ostrify moderators. This reuses the existing moderator list, so there is one
 * source of truth for who moderates.
 */
export function isModeratorHubUser(pubkey: string | undefined): boolean {
  return !!pubkey && BLOCKLIST_MODERATOR_PUBKEYS.includes(pubkey.toLowerCase());
}
