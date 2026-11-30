import { useEffect, useCallback } from 'react';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { useLibraryPublish } from '@/hooks/useNostrPublish';
import { isHolidayTheme } from '@/lib/colorThemes';

const OWNERSHIP_KIND = 30078;
const OWNERSHIP_ID = 'ostrify-holiday-themes-v1';
const OWNERSHIP_ALT = 'Encrypted Ostrify holiday theme purchases';

/** Merges two lists of owned theme IDs, keeping only real holiday themes. */
function mergeOwned(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])].filter(isHolidayTheme);
}

/**
 * Keeps this device's purchased holiday themes in step with the buyer's encrypted Nostr record.
 * Mount once for the whole app. Reads on login and merges any purchases found on relays.
 */
export function HolidayThemeSync(): null {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { updateConfig } = useAppContext();

  useEffect(() => {
    if (!user?.signer.nip44) return;
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);

    (async () => {
      try {
        const events = await nostr.query(
          [{ kinds: [OWNERSHIP_KIND], authors: [user.pubkey], '#d': [OWNERSHIP_ID], limit: 5 }],
          { signal: controller.signal },
        );
        const newest = events.sort((a, b) => b.created_at - a.created_at)[0];
        if (!newest || !active) return;
        const plaintext = await user.signer.nip44!.decrypt(user.pubkey, newest.content);
        const parsed = JSON.parse(plaintext) as { owned?: unknown };
        const remote = Array.isArray(parsed.owned) ? parsed.owned.filter((id): id is string => typeof id === 'string') : [];
        if (!active) return;
        updateConfig((current) => ({ ...current, ownedHolidayThemes: mergeOwned(current.ownedHolidayThemes ?? [], remote) }));
      } catch {
        // Relays or the signer may be unavailable. Purchases stay on this device until the next successful read.
      } finally {
        window.clearTimeout(timeout);
      }
    })();

    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
    // Re-read only when the account changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.pubkey]);

  return null;
}

/**
 * Records a verified purchase on this device and publishes it as an encrypted Nostr record.
 * The record is readable only by the buyer's signer.
 */
export function useGrantHolidayTheme() {
  const { user } = useCurrentUser();
  const { config, updateConfig } = useAppContext();
  const { mutateAsync: publish } = useLibraryPublish();

  return useCallback(async (themeId: string) => {
    if (!user) throw new Error('Log in to save your purchase.');
    if (!user.signer.nip44) throw new Error('Your signer must support NIP-44 encryption to save purchases privately.');
    const owned = mergeOwned(config.ownedHolidayThemes ?? [], [themeId]);
    updateConfig((current) => ({ ...current, ownedHolidayThemes: owned }));
    const content = await user.signer.nip44.encrypt(user.pubkey, JSON.stringify({ owned, updatedAt: Math.floor(Date.now() / 1000) }));
    await publish({
      kind: OWNERSHIP_KIND,
      content,
      tags: [['d', OWNERSHIP_ID], ['alt', OWNERSHIP_ALT]],
    });
  }, [user, config.ownedHolidayThemes, updateConfig, publish]);
}
