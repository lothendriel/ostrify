import { describe, it, expect } from 'vitest';
import { isModeratorHubUser } from '@/lib/moderatorHub';
import { BLOCKLIST_MODERATOR_PUBKEYS, isBlocklistModerator } from '@/lib/artistBlocklist';
import { CHAT_MODERATOR_PUBKEYS } from '@/lib/chatModeration';
import { SIGNER_LOG_ALLOWED_PUBKEYS } from '@/lib/signerDebug';
import { AUDIO_CATALOG_CAPTURE_ALLOWED_PUBKEYS } from '@/lib/audioCatalogCapture';
import { USAGE_MODERATOR_PUBKEYS } from '@/lib/usageProtocol';

const MOD_A = '0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed';
const MOD_B = '266872954d8054eef7af09b06bc0b950f73da500553e192aa700532a4d94119a';
const STRANGER = '1'.repeat(64);

describe('moderator hub access', () => {
  it('allows exactly the two moderators', () => {
    expect(isModeratorHubUser(MOD_A)).toBe(true);
    expect(isModeratorHubUser(MOD_B)).toBe(true);
    expect(BLOCKLIST_MODERATOR_PUBKEYS).toHaveLength(2);
  });

  it('denies everyone else, including no user', () => {
    expect(isModeratorHubUser(STRANGER)).toBe(false);
    expect(isModeratorHubUser(undefined)).toBe(false);
    expect(isModeratorHubUser('')).toBe(false);
  });

  it('accepts an uppercase copy of a moderator key', () => {
    expect(isModeratorHubUser(MOD_A.toUpperCase())).toBe(true);
  });

  it('agrees with the other moderator lists (no drift)', () => {
    expect(new Set(BLOCKLIST_MODERATOR_PUBKEYS)).toEqual(new Set([MOD_A, MOD_B]));
    expect(new Set(CHAT_MODERATOR_PUBKEYS)).toEqual(new Set([MOD_A, MOD_B]));
    expect(new Set(SIGNER_LOG_ALLOWED_PUBKEYS)).toEqual(new Set([MOD_A, MOD_B]));
    expect(new Set(AUDIO_CATALOG_CAPTURE_ALLOWED_PUBKEYS)).toEqual(new Set([MOD_A, MOD_B]));
    expect(new Set(USAGE_MODERATOR_PUBKEYS)).toEqual(new Set([MOD_A, MOD_B]));
    expect(isBlocklistModerator(STRANGER)).toBe(false);
  });
});
