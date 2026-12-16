import { useSeoMeta } from "@unhead/react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useNostr } from "@nostrify/react";
import { Radio, Sun, Moon, UserRound, Heart, Music2, Library, Users, Mic, HardDriveUpload, Disc3, Gift, Ban, Smartphone } from "lucide-react";
import { LinkDevicePanel } from "@/components/music/LinkDevicePanel";
import { DeviceListPanel } from "@/components/music/DeviceListPanel";
import { isBlocklistModerator } from "@/lib/artistBlocklist";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { getUserRelayUrls, NO_USER_RELAY_EXCLUSIONS, normalizeRelayAddress } from "@/lib/appRelays";
import type { UserRelayExclusions } from "@/contexts/AppContext";
import { RelayListManager } from "@/components/RelayListManager";
import { RelayHealthPanel } from "@/components/RelayHealthPanel";
import { CollapsibleSection, CollapsibleSectionControls } from "@/components/CollapsibleSection";
import { useTheme } from "@/hooks/useTheme";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { Switch } from "@/components/ui/switch";
import { useDirectoryEnrollment } from "@/hooks/useOstrifyDirectory";
import { useToast } from "@/hooks/useToast";
import { useProfilePrivacy } from "@/hooks/useProfilePrivacy";
import { BlossomServerManager } from "@/components/BlossomServerManager";
import type { NPool } from "@nostrify/nostrify";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePlayer } from "@/hooks/usePlayer";
import { useSeasonalThemeActive } from "@/hooks/useSeasonalThemeActive";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COLOR_THEMES, DEFAULT_COLOR_THEME, hasFreeHolidayThemes, isHolidayTheme, type ColorTheme } from "@/lib/colorThemes";

/** Collapsible sections on the Relays tab, used by Expand all and Collapse all. */
const RELAY_SECTION_IDS = ['ostrify-relays', 'relay-health', 'nip65-relays', 'blossom-servers'];

interface UserRelayStatusListProps {
  relays: { url: string; read: boolean; write: boolean }[];
  exclusions: UserRelayExclusions;
  nostr: NPool;
  /** Turn a relay's read or write switch on or off for this device. */
  onSwitch: (url: string, purpose: 'read' | 'write', on: boolean) => void;
}

type RelayHealth = 'checking' | 'reachable' | 'unreachable';

function UserRelayStatusList({ relays, exclusions, nostr, onSwitch }: UserRelayStatusListProps) {
  const readOff = new Set(exclusions.read.map(normalizeRelayAddress));
  const writeOff = new Set(exclusions.write.map(normalizeRelayAddress));
  const [health, setHealth] = useState<Record<string, RelayHealth>>({});
  const relayKey = relays.map(relay => relay.url).join('|');

  useEffect(() => {
    let active = true;
    const urls = relayKey ? relayKey.split('|') : [];
    setHealth(current => Object.fromEntries(urls.map(url => [url, current[url] ?? 'checking'])));

    const check = async (url: string) => {
      try {
        let receivedEose = false;
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 7000);
        try {
          for await (const message of nostr.relay(url).req([{ kinds: [0], limit: 1 }], { signal: controller.signal })) {
            if (message[0] === 'EOSE') {
              receivedEose = true;
              break;
            }
          }
        } finally {
          window.clearTimeout(timeout);
        }
        if (active) setHealth(current => ({ ...current, [url]: receivedEose ? 'reachable' : 'unreachable' }));
      } catch {
        if (active) setHealth(current => ({ ...current, [url]: 'unreachable' }));
      }
    };

    for (const url of urls) void check(url);
    const interval = window.setInterval(() => { for (const url of urls) void check(url); }, 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [nostr, relayKey]);

  if (relays.length === 0) {
    return <p className="pt-2 text-xs text-muted-foreground">Your NIP-65 list has no relays.</p>;
  }

  return (
    <>
      <ul aria-label="Your NIP-65 read and write relays" className="space-y-2 pt-2">
      {relays.map(relay => {
        const status = health[relay.url] ?? 'checking';
        const key = normalizeRelayAddress(relay.url);
        const readOn = !readOff.has(key);
        const writeOn = !writeOff.has(key);
        const label = status === 'reachable' ? 'Read connection reachable' : status === 'unreachable' ? 'Read connection unavailable' : 'Checking read connection';
        return (
          <li key={relay.url} className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border bg-muted/20 px-3 py-2">
            <span role="status" aria-label={`${relay.url}: ${label}`} title={`${label}; publishing is not tested`} className="inline-flex size-3 shrink-0 items-center justify-center rounded-full">
              <span className={`size-2.5 rounded-full shadow-[0_0_8px_currentColor] ${status === 'reachable' ? 'bg-emerald-500 text-emerald-500' : status === 'unreachable' ? 'bg-red-500 text-red-500' : 'animate-pulse bg-amber-400 text-amber-400'}`} />
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={relay.url}>{relay.url}</span>
            <div className="flex shrink-0 items-center gap-4">
              {relay.read && (
                <span className="flex items-center gap-2 text-xs">
                  <Switch id={`relay-read-${key}`} checked={readOn} onCheckedChange={(on) => onSwitch(relay.url, 'read', on)} aria-label={`Read from ${relay.url}`} />
                  <label htmlFor={`relay-read-${key}`} className="text-muted-foreground">Read</label>
                </span>
              )}
              {relay.write && (
                <span className="flex items-center gap-2 text-xs">
                  <Switch id={`relay-write-${key}`} checked={writeOn} onCheckedChange={(on) => onSwitch(relay.url, 'write', on)} aria-label={`Write to ${relay.url}`} />
                  <label htmlFor={`relay-write-${key}`} className="text-muted-foreground">Write</label>
                </span>
              )}
            </div>
          </li>
        );
      })}
      </ul>
      <p className="text-xs text-muted-foreground">Switches only change how Ostrify uses each relay on this device. Read off stops reads, outbox lookups, and friend status checks from that relay. Write off stops Ostrify from publishing to it. Your published NIP-65 list is unchanged.</p>
    </>
  );
}

const SettingsPage = () => {
  useSeoMeta({ title: "Settings — Ostrify" });
  const [searchParams] = useSearchParams();
  const { theme, setTheme } = useTheme();
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { config, updateConfig } = useAppContext();
  const seasonalActive = useSeasonalThemeActive();
  // Holiday themes appear in the chooser only after they are purchased.
  const ownedHolidays = hasFreeHolidayThemes(user?.pubkey) ? COLOR_THEMES.map((palette) => palette.id) : (config.ownedHolidayThemes ?? []);
  const availableThemes = COLOR_THEMES.filter((palette) => !isHolidayTheme(palette.id) || ownedHolidays.includes(palette.id));
  const colorTheme: ColorTheme = availableThemes.find((palette) => palette.id === config.colorTheme)?.id ?? DEFAULT_COLOR_THEME;
  const selectedPalette = COLOR_THEMES.find((palette) => palette.id === colorTheme) ?? COLOR_THEMES[0];
  const seasonalShowing = seasonalActive && !config.overrideSeasonalTheme;
  const paletteApplied = !seasonalShowing && colorTheme !== DEFAULT_COLOR_THEME;
  const directory = useDirectoryEnrollment();
  const privacy = useProfilePrivacy();
  const { toast } = useToast();
  const { loudnessNormalization, setLoudnessNormalization, trackFades, setTrackFades } = usePlayer();

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto space-y-6">
      <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
      <Tabs key={searchParams.get('tab') === 'relays' ? 'relays' : 'privacy'} defaultValue={searchParams.get('tab') === 'relays' ? 'relays' : 'privacy'} className="space-y-6">
        <TabsList className="grid w-full max-w-md grid-cols-2">
          <TabsTrigger value="privacy">Privacy</TabsTrigger>
          <TabsTrigger value="relays">Relays</TabsTrigger>
        </TabsList>
        <TabsContent value="relays" className="mt-0 space-y-6">
      <CollapsibleSectionControls ids={RELAY_SECTION_IDS} />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Radio className="size-5 text-primary" />
            Relays
          </CardTitle>
          <CardDescription>
            Ostrify uses these recommended music, podcast, and community relays for discovery and app data. You can add or remove app relays and toggle read or write access. Your NIP-65 relays are separate and can optionally be included below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <CollapsibleSection id="ostrify-relays" title="Ostrify relays">
            <RelayListManager />
          </CollapsibleSection>
          <CollapsibleSection id="relay-health" title="Relay health and outbox usage">
            <RelayHealthPanel />
          </CollapsibleSection>
          <CollapsibleSection id="nip65-relays" title="NIP-65 relays">
          <div className="space-y-2">
            <div className="flex items-start gap-3">
              <Switch
                id="include-user-relays"
                checked={config.includeUserRelays}
                disabled={!user || config.userRelayPubkey !== user.pubkey || getUserRelayUrls(config.userRelayMetadata, config.userRelayPubkey, user.pubkey, 'read', config.excludedUserRelays).length === 0}
                onCheckedChange={(enabled) => updateConfig(current => ({ ...current, includeUserRelays: enabled }))}
              />
              <div className="space-y-1">
                <label htmlFor="include-user-relays" className="text-sm font-medium">Also use my NIP-65 read relays for broader discovery</label>
                <p className="text-xs text-muted-foreground">
                  Ostrify uses your NIP-65 write relays to publish and retrieve your own settings, libraries, and music. Enabling this adds your read relays to broader discovery. Relays are independently operated: publishing sends event data to those operators, and public events remain public. Removing a relay here only stops Ostrify from using it; your published NIP-65 list is unchanged. These are NIP-65 read/write relays, not your NIP-17 private-message inbox. Blossom servers are separate and host media uploads.
                </p>
              </div>
            </div>
            {!user && <p className="text-xs text-muted-foreground">Log in to use your NIP-65 relays.</p>}
            {user && config.userRelayPubkey !== user.pubkey && <p role="status" className="text-xs text-muted-foreground">Loading your NIP-65 relay list…</p>}
            {user && config.userRelayPubkey === user.pubkey && !config.userRelayMetadata.relays.some(relay => relay.read || relay.write) && <p className="text-xs text-muted-foreground">No NIP-65 relay list was found for this account. Your Blossom server list is managed separately below.</p>}
            {user && config.userRelayPubkey === user.pubkey && config.userRelayMetadata.relays.length > 0 && (
              <UserRelayStatusList
                relays={config.userRelayMetadata.relays}
                exclusions={config.excludedUserRelays.pubkey === user.pubkey ? config.excludedUserRelays : NO_USER_RELAY_EXCLUSIONS}
                nostr={nostr}
                onSwitch={(url, purpose, on) => updateConfig(current => {
                  const owned = current.excludedUserRelays?.pubkey === user.pubkey
                    ? current.excludedUserRelays
                    : { pubkey: user.pubkey, read: [], write: [] };
                  const key = normalizeRelayAddress(url);
                  const others = owned[purpose].filter(item => normalizeRelayAddress(item) !== key);
                  return {
                    ...current,
                    excludedUserRelays: { ...owned, pubkey: user.pubkey, [purpose]: on ? others : [...others, url] },
                  };
                })}
              />
            )}
          </div>
          </CollapsibleSection>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <HardDriveUpload className="size-5 text-primary" />
            Blossom servers
          </CardTitle>
          <CardDescription>
            Choose public servers for uploading profile images and other media, or add your own. Ostrify’s defaults are free to use, but operated by independent services and may have their own limits or terms. Your server choices are separate from your Nostr relay list.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CollapsibleSection id="blossom-servers" title="Server list">
            <BlossomServerManager />
          </CollapsibleSection>
        </CardContent>
      </Card>

        </TabsContent>
        <TabsContent value="privacy" className="mt-0 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Smartphone className="size-5 text-primary" aria-hidden="true" /> Link another device</CardTitle>
          <CardDescription>Scan a code with your phone to open this account there. Send this browser&rsquo;s state, then continue on the phone to copy it. Ostrify does not send your key, and nothing syncs in the background.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <LinkDevicePanel />
          <div className="space-y-3">
            <h3 className="text-sm font-medium">Your browsers</h3>
            <p className="text-xs text-muted-foreground">Each browser saves its own settings and playback. Continue on a browser to copy its state into this one. Nothing changes until you choose.</p>
            <DeviceListPanel />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Ostrify directory</CardTitle>
          <CardDescription>Opt in to a public Nostr listing so people can find your name and profile picture in Ostrify. This does not share your listening activity. Turning it off publishes a withdrawal; relays or clients may retain older copies.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3"><Switch id="directory-visibility" checked={directory.enabled} disabled={!user || !directory.hasReadRelays || directory.isLoading || directory.isError || directory.update.isPending} onCheckedChange={(active) => directory.update.mutate(active, { onSuccess: () => toast({ title: active ? 'Directory listing published' : 'Directory listing withdrawn', description: active ? 'Your profile is publicly discoverable on relays that received the listing.' : 'Your withdrawal was published. Other relays may retain older copies.' }), onError: (error) => toast({ title: 'Could not update directory visibility', description: error.message, variant: 'destructive' }) })} /><label htmlFor="directory-visibility" className="text-sm font-medium">Make my Ostrify profile discoverable</label></div>
          {!user && <p className="text-sm text-muted-foreground">Log in to manage your listing.</p>}
          {user && !directory.hasReadRelays && <p className="text-sm text-muted-foreground">Enable a read relay to check your listing.</p>}
          {user && directory.hasReadRelays && directory.isLoading && <p className="text-sm text-muted-foreground">Checking your listing…</p>}
          {directory.isError && <p role="alert" className="text-sm text-destructive">Could not check your current listing. <button type="button" className="underline" onClick={() => void directory.refetch()}>Try again</button></p>}
          {directory.update.isPending && <p className="text-sm text-muted-foreground">Publishing…</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><UserRound className="size-5 text-primary" /> Profile privacy</CardTitle>
          <CardDescription>Choose which sections are visible on your public Ostrify profile. These privacy preferences are published in your Ostrify Nostr follow set. This only controls how Ostrify displays the sections; data and older copies may remain available on relays or to other clients.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {privacy.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading privacy preferences…</p>}
          {!privacy.isLoading && privacy.hasReadRelays === false && user && <p className="text-sm text-muted-foreground">Enable a read relay to load profile privacy settings.</p>}
          {privacy.isError && <p role="alert" className="text-sm text-destructive">Could not load Ostrify privacy preferences. Retry before changing visibility.</p>}
          {user && privacy.isPartial && !privacy.isLoading && <p role="status" className="text-sm text-muted-foreground">Some relays did not finish. Your profile settings may be incomplete or out of date. Retry or review your read relays in the Relays tab. <button type="button" className="underline" onClick={() => void privacy.refetch()}>Try again</button></p>}
          {([
            ['liked', 'Liked songs', Heart],
            ['artists', 'Followed artists', Music2],
            ['people', 'Friends on Ostrify', Users],
            ['playlists', 'Playlists', Library],
            ['podcasts', 'Saved podcasts', Mic],
            ['albums', 'Saved albums', Disc3],
          ] as const).map(([section, label, Icon]) => <div key={section} className="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
            <div className="flex items-center gap-3"><Icon className="size-5 text-muted-foreground" /><div><p className="font-medium">{label}</p><p className="text-xs text-muted-foreground">{privacy.privacyUnknown ? 'Visibility could not be confirmed' : privacy.isHidden(section) ? 'Private on your profile' : 'Visible on your profile'}</p></div></div>
            <div className="flex items-center gap-2"><span className="text-xs text-muted-foreground">Private</span><Switch aria-label={`Show ${label} on profile`} checked={!privacy.isHidden(section)} disabled={!user || privacy.isSaving || privacy.isLoading || privacy.isError || privacy.privacyUnknown || !privacy.hasReadRelays} onCheckedChange={visible => privacy.setVisibility.mutate({ section, visible }, { onSuccess: () => toast({ title: `${label} ${visible ? 'shown on' : 'hidden from'} your profile` }), onError: error => toast({ title: 'Could not update profile privacy', description: error.message, variant: 'destructive' }) })} /><span className="text-xs text-muted-foreground">Public</span></div>
          </div>)}
          {!user && <p className="text-sm text-muted-foreground">Log in to manage profile privacy.</p>}
          {user && !privacy.hasReadRelays && <p className="text-sm text-muted-foreground">Enable a read relay to check your saved preferences and publish changes.</p>}
          {privacy.saveError && <p role="alert" className="text-sm text-destructive">{privacy.saveError.message}</p>}
          {privacy.isSaving && <p role="status" className="text-sm text-muted-foreground">Publishing visibility to Nostr…</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Heart className="size-5 text-primary" /> Likes and artist stats</CardTitle>
          <CardDescription>Control what Ostrify publishes when you like a track, and whether it offers to publish anything for older likes.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-start gap-3">
            <Switch
              id="like-reaction-backfill"
              className="mt-0.5"
              checked={config.likeReactionBackfill === true}
              onCheckedChange={value => updateConfig(current => ({ ...current, likeReactionBackfill: value }))}
              aria-describedby="like-reaction-backfill-description"
            />
            <div className="space-y-1">
              <label htmlFor="like-reaction-backfill" className="text-sm font-medium">Offer to publish reactions for earlier likes</label>
              <p id="like-reaction-backfill-description" className="text-sm text-muted-foreground">
                Liking a track now also publishes a public reaction, which artists see in their stats. Likes saved before that only live in your library. Turning this on adds a card to Liked Songs that offers to publish reactions for those older likes, 10 at a time and up to 100 a day. Nothing is published unless you press the button there, and each reaction is public and signed by your account. Turning it off hides the offer; reactions you already published can still be withdrawn from Liked Songs.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Playback</CardTitle>
          <CardDescription>Listening preferences saved on this browser for the current account.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-start gap-3">
            <Switch id="normalize-loudness" className="mt-0.5" checked={loudnessNormalization} onCheckedChange={setLoudnessNormalization} aria-describedby="normalize-loudness-description" />
            <div className="space-y-1">
              <label htmlFor="normalize-loudness" className="text-sm font-medium">Keep music volume more consistent</label>
              <p id="normalize-loudness-description" className="text-sm text-muted-foreground">Loud songs are turned down to sit closer to the level of other music. Ostrify weights the measurement the way people hear it, and remembers results on this browser, so each track is analyzed once. The first play of a new track may take a moment while Ostrify analyzes a separate copy. Tracks that can't be analyzed play unchanged. Radio, podcasts, audiobooks and videos are never adjusted.</p>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <Switch id="track-fades" className="mt-0.5" checked={trackFades} onCheckedChange={setTrackFades} aria-describedby="track-fades-description" />
            <div className="space-y-1">
              <label htmlFor="track-fades" className="text-sm font-medium">Fade between music tracks</label>
              <p id="track-fades-description" className="text-sm text-muted-foreground">Fade music in over 5 seconds and out over the last 5 seconds when another music track follows. Tracks do not overlap; skips remain immediate. Radio, podcasts, audiobooks and videos are unaffected. Some devices may not support app-controlled volume.</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
          <CardDescription>Choose how Ostrify looks.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <label htmlFor="color-theme" className="text-sm font-medium">Color theme</label>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={colorTheme}
                onValueChange={(value) => {
                  const next = availableThemes.find((palette) => palette.id === value);
                  if (next) updateConfig((current) => ({ ...current, colorTheme: next.id }));
                }}
              >
                <SelectTrigger id="color-theme" className="w-full max-w-xs" aria-describedby="color-theme-description">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableThemes.map((palette) => (
                    <SelectItem key={palette.id} value={palette.id}>{palette.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button asChild variant="outline" className="gap-2">
                <Link to="/holiday-themes"><Gift className="size-4" /> Buy Holiday Themes</Link>
              </Button>
            </div>
            <p id="color-theme-description" className="text-xs text-muted-foreground">{selectedPalette.description}</p>
          </div>

          {seasonalActive && (
            <div className="flex items-start gap-3 rounded-lg border border-border/60 p-3">
              <Checkbox
                id="override-seasonal-theme"
                checked={!!config.overrideSeasonalTheme}
                onCheckedChange={(checked) => updateConfig((current) => ({ ...current, overrideSeasonalTheme: checked === true }))}
                aria-describedby="override-seasonal-theme-description"
                className="mt-0.5"
              />
              <div className="space-y-1">
                <label htmlFor="override-seasonal-theme" className="text-sm font-medium">Use my color theme instead of the seasonal theme</label>
                <p id="override-seasonal-theme-description" className="text-xs text-muted-foreground">
                  {config.overrideSeasonalTheme
                    ? 'Your chosen color theme is showing instead of the seasonal look.'
                    : 'A seasonal look is showing this month. Check this box to use your chosen color theme instead.'}
                </p>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium">Light or dark</p>
            <div className="flex items-center gap-2">
              <Button
                variant={!paletteApplied && theme === "dark" ? "default" : "outline"}
                onClick={() => setTheme("dark")}
                className="gap-2"
                disabled={paletteApplied}
              >
                <Moon className="size-4" /> Dark
              </Button>
              <Button
                variant={!paletteApplied && theme === "light" ? "default" : "outline"}
                onClick={() => setTheme("light")}
                className="gap-2"
                disabled={paletteApplied}
              >
                <Sun className="size-4" /> Light
              </Button>
            </div>
            {paletteApplied && <p className="text-xs text-muted-foreground">{selectedPalette.label} sets its own light or dark mode.</p>}
          </div>
        </CardContent>
      </Card>

      {isBlocklistModerator(user?.pubkey) && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Ban className="size-5 text-primary" /> Moderation</CardTitle>
            <CardDescription>Only visible to the two Ostrify moderators.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline" className="gap-2">
              <Link to="/artist-blocklist"><Ban className="size-4" /> Artist blocklist</Link>
            </Button>
          </CardContent>
        </Card>
      )}
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default SettingsPage;
