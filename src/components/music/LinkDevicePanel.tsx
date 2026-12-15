import { useEffect, useMemo, useRef, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QRCodeCanvas } from '@/components/ui/qrcode';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { getUserRelayUrls, normalizeRelayAddress } from '@/lib/appRelays';
import { buildLinkUrl, createLinkNonce, DEVICE_LINK_KIND } from '@/lib/deviceSync';
import type { NostrEvent } from '@nostrify/nostrify';

const LINK_LIFETIME_MS = 5 * 60_000;

/**
 * Shows a pairing QR code. The code holds the account's public key, a one-time code, and relay hints.
 * It carries no secret, so a photo of the screen cannot sign in. The phone confirms the link with its own
 * signer, and this panel reports the link once a matching confirmation arrives.
 */
export function LinkDevicePanel() {
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const [session, setSession] = useState<{ nonce: string; startedAt: number } | null>(null);
  const [linked, setLinked] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const pubkey = user?.pubkey;
  const relays = useMemo(() => {
    if (!pubkey) return [];
    const excluded = new Set([...config.excludedUserRelays.read, ...config.excludedUserRelays.write].map(normalizeRelayAddress));
    const app = config.relayMetadata.relays.filter(relay => relay.write && !excluded.has(normalizeRelayAddress(relay.url))).map(relay => relay.url);
    const own = getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, pubkey, 'write', config.excludedUserRelays, 'both');
    return [...new Set([...app, ...own])].slice(0, 4);
  }, [pubkey, config]);
  const relayKey = relays.join('|');
  const latestNostr = useRef(nostr);
  latestNostr.current = nostr;

  const expired = session !== null && now - session.startedAt >= LINK_LIFETIME_MS;
  const active = session !== null && !expired && !linked;

  // Start a fresh code each time the panel opens, and stop listening for confirmations once it ends.
  useEffect(() => {
    if (!active || !pubkey || !relayKey) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LINK_LIFETIME_MS);
    const nonce = session.nonce;
    const targets = relayKey.split('|');
    void (async () => {
      try {
        for await (const message of latestNostr.current.group(targets).req(
          // The one-time code scopes this query, so no time window is needed. A time window would drop a
          // confirmation whose phone clock is slightly behind.
          [{ kinds: [DEVICE_LINK_KIND], authors: [pubkey], '#n': [nonce], limit: 20 }],
          { signal: controller.signal },
        )) {
          if (message[0] !== 'EVENT') continue;
          const event: NostrEvent = message[2];
          if (event.pubkey !== pubkey || !event.tags.some(([name, value]) => name === 'n' && value === nonce)) continue;
          setLinked(event.id);
          controller.abort();
          break;
        }
      } catch {
        // Relays that fail are simply not heard from. The code expires on its own.
      }
    })();
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [active, pubkey, relayKey, session]);

  useEffect(() => {
    if (!active) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [active]);

  if (!user) {
    return <p className="text-sm text-muted-foreground">Log in to link another device.</p>;
  }

  const start = () => {
    setLinked(null);
    setSession({ nonce: createLinkNonce(), startedAt: Date.now() });
    setNow(Date.now());
  };

  if (linked) {
    return (
      <div className="space-y-3">
        <p role="status" className="text-sm font-medium">Device linked. Your settings and playback will sync between devices.</p>
        <Button variant="outline" onClick={start}>Link another device</Button>
      </div>
    );
  }

  if (!session || expired) {
    return (
      <div className="space-y-3">
        {expired && <p role="status" className="text-sm text-muted-foreground">That code expired. Start again to get a new one.</p>}
        <Button onClick={start} className="gap-2"><Smartphone className="size-4" aria-hidden="true" /> Link another device</Button>
      </div>
    );
  }

  const url = buildLinkUrl(location.origin, user.pubkey, session.nonce, relays);
  const secondsLeft = Math.max(0, Math.ceil((LINK_LIFETIME_MS - (now - session.startedAt)) / 1000));

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Scan this code with your phone camera and open the link. Log in on your phone with your signer app if asked. The code expires in {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}.
      </p>
      <div className="mx-auto w-fit rounded-lg bg-white p-3">
        <QRCodeCanvas value={url} size={220} className="block size-52 max-w-full" />
      </div>
      <Button variant="outline" onClick={start}>Make a new code</Button>
    </div>
  );
}
