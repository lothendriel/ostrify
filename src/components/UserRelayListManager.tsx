import { useEffect, useRef, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { Plus, RefreshCw, SlidersHorizontal, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useRelayHealth } from '@/hooks/useRelayHealth';
import { useToast } from '@/hooks/useToast';
import type { UserRelayExclusions } from '@/contexts/AppContext';
import { getUserDataReadRelays, normalizeRelayAddress } from '@/lib/appRelays';
import { newestEventForCoordinate, queryLibraryEvents } from '@/lib/libraryQuery';
import { nip65Tags, parseNip65Relays, parseRelayInput, relayListSignature, type Nip65Relay } from '@/lib/nip65';
import { relayProbeDotClass, relayProbeLabel } from '@/lib/relayProbe';
import { publishWithAuth } from '@/components/NostrProvider';

/** Longest a publish waits for one relay, including time spent answering an authentication prompt. */
const PUBLISH_AUTH_TIMEOUT_MS = 60_000;
const LOAD_TIMEOUT_MS = 8_000;
/** Public indexers that hold kind 10002 lists for many accounts, so a list published elsewhere can be found. */
const IMPORT_INDEXER_RELAYS = ['wss://purplepag.es/', 'wss://relay.nostr.net/', 'wss://nos.lol/'];

/** Tag other clients read to see where an event was published from. Only set on a real HTTPS origin. */
function withClientTag(tags: string[][]): string[][] {
  const { hostname, protocol } = location;
  const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost');
  const isIpAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith('[');
  return protocol === 'https:' && !isLocalhost && !isIpAddress ? [...tags, ['client', hostname]] : tags;
}

/**
 * The account's own NIP-65 relay list (kind 10002): add and remove relays, choose where each is read
 * from and published to, load the list already published to Nostr, and publish this device's list.
 *
 * Edits are saved on this device first and marked unpublished, so a background read from a relay never
 * replaces them. The per-relay switches only change how Ostrify uses a relay here; they are not part of
 * the published list.
 */
export function UserRelayListManager() {
  const { config, updateConfig } = useAppContext();
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { toast } = useToast();
  const activePubkey = useRef(user?.pubkey);
  useEffect(() => { activePubkey.current = user?.pubkey; }, [user?.pubkey]);

  const pubkey = user?.pubkey;
  // The cached list is cleared whenever the account changes, so it always belongs to this pubkey.
  const metadata = config.userRelayMetadata;
  const relays = metadata.relays;
  const isLocalList = metadata.isLocal === true;
  const readOff = new Set(config.excludedUserRelays.read.map(normalizeRelayAddress));
  const writeOff = new Set(config.excludedUserRelays.write.map(normalizeRelayAddress));

  const [newRelayUrl, setNewRelayUrl] = useState('');
  const [loadingPublished, setLoadingPublished] = useState(false);
  const [publishing, setPublishing] = useState(false);
  // Check each relay's read connection. Results are keyed by URL, so toggling Read or Write
  // does not restart the checks; only the address list does.
  const { results: health, checkAgain } = useRelayHealth(relays.map(relay => relay.url));

  const saveRelays = (next: Nip65Relay[]) => {
    if (!pubkey) return;
    const now = Math.floor(Date.now() / 1000);
    updateConfig(current => ({
      ...current,
      userRelayMetadata: { ...current.userRelayMetadata, pubkey, relays: next, updatedAt: now, isLocal: true },
    }));
  };

  const addRelay = () => {
    const url = parseRelayInput(newRelayUrl);
    if (!url) {
      toast({
        title: 'Invalid relay address',
        description: 'Enter a WebSocket relay address, such as wss://relay.example.com.',
        variant: 'destructive',
      });
      return;
    }
    if (relays.some(relay => normalizeRelayAddress(relay.url) === normalizeRelayAddress(url))) {
      toast({ title: 'Relay already listed', description: `${url} is already in your NIP-65 list.` });
      return;
    }
    saveRelays([...relays, { url, read: true, write: true }]);
    setNewRelayUrl('');
  };

  const toggleMarker = (url: string, purpose: 'read' | 'write') => {
    saveRelays(relays.map(relay => {
      if (normalizeRelayAddress(relay.url) !== normalizeRelayAddress(url)) return relay;
      return purpose === 'read' ? { ...relay, read: !relay.read } : { ...relay, write: !relay.write };
    }));
  };

  const removeRelay = (url: string) => {
    const key = normalizeRelayAddress(url);
    saveRelays(relays.filter(relay => normalizeRelayAddress(relay.url) !== key));
    // A relay's device switches mean nothing once it is no longer in the list.
    updateConfig(current => {
      const owned = current.excludedUserRelays;
      if (!pubkey || !owned || owned.pubkey !== pubkey) return current;
      return {
        ...current,
        excludedUserRelays: {
          ...owned,
          read: owned.read.filter(item => normalizeRelayAddress(item) !== key),
          write: owned.write.filter(item => normalizeRelayAddress(item) !== key),
        },
      };
    });
  };

  /** Turn Ostrify's use of a relay on or off on this device. The published list is not changed. */
  const setDeviceUse = (url: string, purpose: 'read' | 'write', on: boolean) => {
    if (!pubkey) return;
    updateConfig(current => {
      const existing = current.excludedUserRelays;
      const owned: UserRelayExclusions = existing && existing.pubkey === pubkey
        ? existing
        : { pubkey, read: [], write: [] };
      const key = normalizeRelayAddress(url);
      const others = owned[purpose].filter(item => normalizeRelayAddress(item) !== key);
      return {
        ...current,
        excludedUserRelays: { ...owned, pubkey, [purpose]: on ? others : [...others, url] },
      };
    });
  };

  /** Replace this device's list with the newest one published to Nostr. */
  const loadPublishedList = async () => {
    if (!user) return;
    const owner = user.pubkey;
    const before = relayListSignature(relays);
    setLoadingPublished(true);
    try {
      // Read from the app's read relays and the account's own NIP-65 write relays, where the
      // published list is most likely to be. Wait for responding relays before choosing the newest.
      // Search the app's read relays, the account's own list (its write relays are where a list is
      // published), and a few public indexers. A new account has no list yet, so the indexers cover
      // lists that were published elsewhere.
      const searchRelays = [...new Map([
        ...getUserDataReadRelays(config.appRelayMetadata, config.userRelayMetadata, config.userRelayPubkey, owner, config.excludedUserRelays),
        ...relays.filter(relay => relay.write).map(relay => relay.url),
        ...IMPORT_INDEXER_RELAYS,
      ].map(url => [normalizeRelayAddress(url), url] as const)).values()];
      const readRelays = searchRelays.filter(url => !config.excludedUserRelays.read.some(off => normalizeRelayAddress(off) === normalizeRelayAddress(url)));
      if (!readRelays.length) {
        throw new Error('Enable a read relay before importing your published list. Your list on this device was kept.');
      }
      const result = await queryLibraryEvents(
        nostr,
        readRelays,
        [{ kinds: [10002], authors: [owner], limit: 20 }],
        AbortSignal.timeout(LOAD_TIMEOUT_MS),
        { waitForAll: true },
      );
      const event = newestEventForCoordinate(result.events, owner, 10002);
      if (!event) {
        throw new Error(result.complete
          ? 'No published relay list was found on the responding relays. Your list on this device was kept.'
          : 'Some relays did not respond and no published relay list was found. Your list on this device was kept; check your relays and try again.');
      }
      if (activePubkey.current !== owner) throw new Error('Your account changed. Your list on this device was kept.');
      const published = parseNip65Relays(event);
      if (!published.length) throw new Error('The published list holds no usable relay addresses. Your list on this device was kept.');
      let applied = false;
      updateConfig(current => {
        // Do not discard edits made while the relays were responding.
        if (current.userRelayPubkey !== owner || relayListSignature(current.userRelayMetadata?.relays ?? []) !== before) return current;
        applied = true;
        return {
          ...current,
          userRelayMetadata: { relays: published, updatedAt: event.created_at, eventId: event.id, pubkey: owner, isLocal: false },
        };
      });
      if (!applied) throw new Error('Your list changed while loading. Your list on this device was kept; try again.');
      const answered = result.completedRelays.length;
      toast({
        title: 'Published relay list loaded',
        description: result.complete
          ? 'This device now shows the newest list your relays returned. Publishing is a separate step.'
          : `Loaded from ${answered} of ${readRelays.length} relays; some did not respond. Publishing is a separate step.`,
      });
    } catch (error) {
      toast({
        title: 'Could not load the published list',
        description: error instanceof Error ? error.message : 'Your list on this device was kept.',
        variant: 'destructive',
      });
    } finally {
      setLoadingPublished(false);
    }
  };

  /** Publish this device's list as a new kind 10002 event and report how many relays accepted it. */
  const publishList = async () => {
    if (!user) return;
    if (!relays.length) {
      toast({
        title: 'Nothing to publish',
        description: 'Add at least one relay before publishing your NIP-65 list.',
        variant: 'destructive',
      });
      return;
    }
    const owner = user.pubkey;
    const signature = relayListSignature(relays);
    // Send the list where Ostrify already writes: its own write relays plus this account's NIP-65 write
    // relays, minus any switched off for writing on this device.
    const targets = [...new Map(
      config.relayMetadata.relays
        .filter(relay => relay.write)
        .map(relay => [normalizeRelayAddress(relay.url), relay.url]),
    ).values()];
    if (!targets.length) {
      toast({
        title: 'No write relay is enabled',
        description: 'Enable a write relay in your Ostrify relays before publishing your NIP-65 list.',
        variant: 'destructive',
      });
      return;
    }
    setPublishing(true);
    try {
      const event = await user.signer.signEvent({
        kind: 10002,
        content: '',
        tags: withClientTag(nip65Tags(relays)),
        created_at: Math.floor(Date.now() / 1000),
      });
      if (event.pubkey !== owner || event.kind !== 10002) {
        throw new Error('The signer returned a different account or event. Check your signer and retry.');
      }
      // A relay that needs NIP-42 authentication refuses the list until the account answers its
      // challenge. publishWithAuth waits for that answer and sends again, so it is not counted as rejected.
      const outcomes = await Promise.allSettled(
        targets.map(url => publishWithAuth(nostr, url, event, AbortSignal.timeout(PUBLISH_AUTH_TIMEOUT_MS))),
      );
      const accepted = outcomes.filter(outcome => outcome.status === 'fulfilled').length;
      if (!accepted) {
        throw new Error('No relay confirmed the list. A relay may still have received it; check again before retrying.');
      }
      updateConfig(current => {
        if (current.userRelayPubkey !== owner || relayListSignature(current.userRelayMetadata?.relays ?? []) !== signature) return current;
        return {
          ...current,
          userRelayMetadata: { relays, updatedAt: event.created_at, eventId: event.id, pubkey: owner, isLocal: false },
        };
      });
      if (accepted < targets.length) {
        toast({
          title: 'Relay list partially published',
          description: `${accepted} of ${targets.length} write relays accepted the list. The others may still show an older list.`,
        });
      } else {
        toast({
          title: 'NIP-65 relay list published',
          description: `${accepted} ${accepted === 1 ? 'relay' : 'relays'} accepted the list. Other Nostr clients can now find your relays.`,
        });
      }
    } catch (error) {
      toast({
        title: 'Could not publish the relay list',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Your NIP-65 list tells other Nostr clients where you read and where you publish. Read and Write on each relay are
        saved in that list. Changes are kept on this device first and reach other clients only when you publish them.
      </p>

      {relays.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
          No relays are listed yet. Add one below, or import the list you already published to Nostr.
        </p>
      ) : (
        <ul aria-label="Your NIP-65 relays" className="space-y-2">
          {relays.map(relay => {
            const probe = health[relay.url];
            const statusLabel = relayProbeLabel(probe);
            const key = normalizeRelayAddress(relay.url);
            const readOn = !readOff.has(key);
            const writeOn = !writeOff.has(key);
            return (
              <li key={relay.url} className="space-y-2 rounded-md border bg-muted/20 px-3 py-2">
                <div className="flex min-w-0 items-start gap-2">
                  <span role="status" aria-label={`${relay.url}: ${statusLabel}`} title={`${statusLabel}. Publishing is not tested.`} className="mt-1.5 inline-flex size-3 shrink-0 items-center justify-center rounded-full">
                    <span className={`size-2.5 rounded-full shadow-[0_0_8px_currentColor] ${relayProbeDotClass(probe)}`} />
                  </span>
                  <span className="min-w-0 flex-1 break-all font-mono text-xs leading-5">{relay.url}</span>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={relay.read ? 'secondary' : 'outline'}
                    aria-pressed={relay.read}
                    aria-label={`Read ${relay.read ? 'on' : 'off'} for ${relay.url}`}
                    title={relay.read && !relay.write ? 'A relay needs read or write. Turn on Write before turning off Read.' : `Read ${relay.read ? 'on' : 'off'}`}
                    disabled={relay.read && !relay.write}
                    onClick={() => toggleMarker(relay.url, 'read')}
                    className="h-7 px-2 text-xs"
                  >
                    Read
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={relay.write ? 'secondary' : 'outline'}
                    aria-pressed={relay.write}
                    aria-label={`Write ${relay.write ? 'on' : 'off'} for ${relay.url}`}
                    title={relay.write && !relay.read ? 'A relay needs read or write. Turn on Read before turning off Write.' : `Write ${relay.write ? 'on' : 'off'}`}
                    disabled={relay.write && !relay.read}
                    onClick={() => toggleMarker(relay.url, 'write')}
                    className="h-7 px-2 text-xs"
                  >
                    Write
                  </Button>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Ostrify use of ${relay.url} on this device`}
                        className="size-7 text-muted-foreground hover:text-foreground"
                      >
                        <SlidersHorizontal className="size-4" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-64" align="end">
                      <div className="space-y-3">
                        <div className="space-y-1">
                          <p className="text-sm font-medium">Use in Ostrify</p>
                          <p className="text-xs text-muted-foreground">Only this device. Your published list is unchanged.</p>
                        </div>
                        {relay.read && (
                          <div className="flex items-center justify-between gap-3">
                            <Label htmlFor={`nip65-read-${key}`} className="text-sm">Read</Label>
                            <Switch
                              id={`nip65-read-${key}`}
                              checked={readOn}
                              onCheckedChange={on => setDeviceUse(relay.url, 'read', on)}
                              aria-label={`Read from ${relay.url} in Ostrify`}
                            />
                          </div>
                        )}
                        {relay.write && (
                          <div className="flex items-center justify-between gap-3">
                            <Label htmlFor={`nip65-write-${key}`} className="text-sm">Write</Label>
                            <Switch
                              id={`nip65-write-${key}`}
                              checked={writeOn}
                              onCheckedChange={on => setDeviceUse(relay.url, 'write', on)}
                              aria-label={`Publish to ${relay.url} from Ostrify`}
                            />
                          </div>
                        )}
                        <p className="text-xs text-muted-foreground">
                          Read off stops queries, outbox lookups, and friend status checks from this relay. Write off stops
                          Ostrify from publishing to it.
                        </p>
                      </div>
                    </PopoverContent>
                  </Popover>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${relay.url} from your NIP-65 list`}
                    title="Remove from your NIP-65 list"
                    onClick={() => removeRelay(relay.url)}
                    className="size-7 text-muted-foreground hover:text-destructive"
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <div className="min-w-0 flex-1">
          <Label htmlFor="nip65-new-relay" className="sr-only">Relay address</Label>
          <Input
            id="nip65-new-relay"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="wss://relay.example.com"
            value={newRelayUrl}
            onChange={event => setNewRelayUrl(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') addRelay(); }}
          />
        </div>
        <Button type="button" variant="outline" onClick={addRelay} disabled={!newRelayUrl.trim()} className="shrink-0">
          <Plus className="mr-2 size-4" /> Add relay
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        A bare host is saved as <span className="font-mono">wss://</span>. Only WebSocket relay addresses are accepted.
        New relays are added for both reading and writing.
      </p>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-emerald-600 dark:text-emerald-400">Green</span> means the relay answered a read
          check; <span className="font-medium text-amber-600 dark:text-amber-400">amber</span> means checking, or that the
          relay answered but declined the check; <span className="font-medium text-red-600 dark:text-red-400">red</span> means
          it did not respond. Publishing is not tested.
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={checkAgain}
        >
          <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
          Check again
        </Button>
      </div>

      {isLocalList && relays.length > 0 && (
        <p role="status" className="rounded-md border border-border bg-secondary/30 p-3 text-xs text-muted-foreground">
          This list has changes that are not published yet. Background updates from relays will not replace them. Publish
          them below, or import your published list to replace them.
        </p>
      )}

      {relays.length > 4 && (
        <p className="text-xs text-muted-foreground">
          NIP-65 recommends keeping this list small, so other clients can find you without querying many relays.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="text-xs text-muted-foreground">
          {relays.length === 0 ? 'This list is empty.' : `${relays.length} ${relays.length === 1 ? 'relay' : 'relays'} in this list.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {isLocalList ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" size="sm" disabled={!user || loadingPublished || publishing}>
                  {loadingPublished ? 'Importing…' : 'Import from Nostr'}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Replace this device’s list?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Ostrify will replace the NIP-65 list on this device with the newest list your relays return.
                    Unpublished changes here will be lost. If no published list is found, this device’s list is kept.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep my changes</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void loadPublishedList()}>Replace list</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!user || loadingPublished || publishing}
              onClick={() => void loadPublishedList()}
            >
              <RefreshCw className={`mr-2 size-4 ${loadingPublished ? 'animate-spin' : ''}`} />
              {loadingPublished ? 'Importing…' : 'Import from Nostr'}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!user || loadingPublished || publishing || relays.length === 0}
            onClick={() => void publishList()}
          >
            <Upload className="mr-2 size-4" />
            {publishing ? 'Publishing…' : 'Publish list to Nostr'}
          </Button>
        </div>
      </div>
    </div>
  );
}
