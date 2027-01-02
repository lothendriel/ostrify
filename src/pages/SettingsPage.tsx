import { useSeoMeta } from "@unhead/react";
import { Link, useSearchParams } from "react-router-dom";
import { Radio, Sun, Moon, UserRound, Heart, Music2, Library, Users, Mic, HardDriveUpload, Disc3, Gift, Smartphone, ShieldCheck, Wallet, Activity } from "lucide-react";
import { DeviceListPanel } from "@/components/music/DeviceListPanel";
import { WalletSettings } from "@/components/WalletSettings";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { getUserRelayUrls } from "@/lib/appRelays";
import { RelayListManager } from "@/components/RelayListManager";
import { UserRelayListManager } from "@/components/UserRelayListManager";
import { RelayHealthPanel } from "@/components/RelayHealthPanel";
import { RelayAuthenticationPanel } from "@/components/RelayAuthenticationPanel";
import { CollapsibleSection, CollapsibleSectionControls } from "@/components/CollapsibleSection";
import { setSettingsSectionsOpen } from "@/lib/settingsSections";
import { useTheme } from "@/hooks/useTheme";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useAppContext } from "@/hooks/useAppContext";
import { Switch } from "@/components/ui/switch";
import { useDirectoryEnrollment } from "@/hooks/useOstrifyDirectory";
import { useToast } from "@/hooks/useToast";
import { useProfilePrivacy } from "@/hooks/useProfilePrivacy";
import { useUsageReporting } from "@/hooks/useUsageReporting";
import { BlossomServerManager } from "@/components/BlossomServerManager";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePlayer } from "@/hooks/usePlayer";
import { useSeasonalThemeActive } from "@/hooks/useSeasonalThemeActive";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COLOR_THEMES, DEFAULT_COLOR_THEME, hasFreeHolidayThemes, isHolidayTheme, type ColorTheme } from "@/lib/colorThemes";
import { PageStatusBadge, type PageStatusIssue } from "@/components/music/PageStatusBadge";

/** Collapsible sections on the Relays tab, used by Expand all and Collapse all. */
const RELAY_SECTION_IDS = ['ostrify-relays', 'relay-health', 'nip65-relays', 'relay-auth', 'blossom-servers'];

const SettingsPage = () => {
  useSeoMeta({ title: "Settings — Ostrify" });
  const [searchParams] = useSearchParams();
  const { theme, setTheme } = useTheme();
  const { user } = useCurrentUser();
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
  const usage = useUsageReporting();
  const { toast } = useToast();
  const { loudnessNormalization, setLoudnessNormalization, trackFades, setTrackFades } = usePlayer();
  const directoryIssues: PageStatusIssue[] = user && directory.hasReadRelays && directory.isError ? [{ label: "Could not check your current directory listing" }] : [];
  const privacyIssues: PageStatusIssue[] = [
    ...(user && privacy.isError ? [{ label: "Could not load your Ostrify privacy preferences" }] : []),
    ...(user && privacy.isPartial && !privacy.isLoading ? [{ label: "Some read relays did not finish; your profile settings may be incomplete or out of date" }] : []),
  ];
  const requestedTab = searchParams.get('tab');
  const initialTab = requestedTab === 'relays' || requestedTab === 'wallet' ? requestedTab : 'privacy';

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto space-y-6">
      <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
      <Tabs key={initialTab} defaultValue={initialTab} className="space-y-6">
        <TabsList className="grid w-full max-w-md grid-cols-3">
          <TabsTrigger value="privacy">Privacy</TabsTrigger>
          <TabsTrigger value="relays">Relays</TabsTrigger>
          <TabsTrigger value="wallet">Wallet</TabsTrigger>
        </TabsList>
        <TabsContent value="relays" className="mt-0 space-y-6">
      <CollapsibleSectionControls
        onExpandAll={() => setSettingsSectionsOpen(RELAY_SECTION_IDS, true)}
        onCollapseAll={() => setSettingsSectionsOpen(RELAY_SECTION_IDS, false)}
      />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Radio className="size-5 text-primary" />
            Relays
          </CardTitle>
          <CardDescription>
            Ostrify uses these recommended music, podcast, and community relays for discovery and app data. You can add or remove app relays and toggle read or write access. Your own NIP-65 relay list is separate: you can edit it, load the list published to Nostr, and publish this device’s list.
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
          <div className="space-y-3">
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
                  Ostrify uses your NIP-65 write relays to publish and retrieve your own settings, libraries, and music. Enabling this adds your read relays to broader discovery. Relays are independently operated: publishing sends event data to those operators, and public events remain public. These are NIP-65 read/write relays, not your NIP-17 private-message inbox. Blossom servers are separate and host media uploads.
                </p>
              </div>
            </div>
            {!user && <p className="text-xs text-muted-foreground">Log in to edit, load, and publish your NIP-65 relay list.</p>}
            {user && config.userRelayPubkey !== user.pubkey && <p role="status" className="text-xs text-muted-foreground">Loading your NIP-65 relay list…</p>}
            {user && config.userRelayPubkey === user.pubkey && <UserRelayListManager />}
          </div>
          </CollapsibleSection>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-primary" />
            Relay authentication
          </CardTitle>
          <CardDescription>
            Some relays ask you to prove you control your Nostr key before reading or publishing (NIP-42). Choose when Ostrify answers, and per relay.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CollapsibleSection id="relay-auth" title="Authentication settings">
            <RelayAuthenticationPanel />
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
        <TabsContent value="wallet" className="mt-0 space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wallet className="size-5 text-primary" aria-hidden="true" />
            Lightning wallets
          </CardTitle>
          <CardDescription>
            Connect a Nostr Wallet Connect (NIP-47) wallet for streaming sats and choose how you pay for zaps. Browser WebLN wallets continue to work for manual zaps without any setup here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WalletSettings />
        </CardContent>
      </Card>
        </TabsContent>
        <TabsContent value="privacy" className="mt-0 space-y-6">
      <Card className="relative overflow-hidden">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Smartphone className="size-5 text-primary" aria-hidden="true" /> Link another device</CardTitle>
          <CardDescription>Pair another browser on the same account with a QR code or pairing link. Pairing automatically copies this browser’s settings and playback to the new browser with a local backup, then settings, history, queue and playback stay in sync in both directions over an encrypted WebRTC channel. Paired browsers reconnect without signing anything, and Ostrify never sends your key.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-3">
            <h3 className="text-sm font-medium">Your browsers</h3>
            <p className="text-xs text-muted-foreground">Settings, history and playback sync automatically in both directions while paired browsers are online. A local backup of this browser’s previous state is kept before an automatic copy.</p>
            <DeviceListPanel />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Ostrify directory</CardTitle>
          <CardDescription>Opt in to a public Nostr listing so people can find your name and profile picture in Ostrify. This does not share your listening activity. Turning it off publishes a withdrawal; relays or clients may retain older copies.</CardDescription>
          <PageStatusBadge className="mt-2 self-start" showRelaySettingsLink issues={directoryIssues} onRetry={() => directory.refetch()} isRetrying={directory.isFetching} />
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3"><Switch id="directory-visibility" checked={directory.enabled} disabled={!user || !directory.hasReadRelays || directory.isLoading || directory.isError || directory.update.isPending} onCheckedChange={(active) => directory.update.mutate(active, { onSuccess: () => toast({ title: active ? 'Directory listing published' : 'Directory listing withdrawn', description: active ? 'Your profile is publicly discoverable on relays that received the listing.' : 'Your withdrawal was published. Other relays may retain older copies.' }), onError: (error) => toast({ title: 'Could not update directory visibility', description: error.message, variant: 'destructive' }) })} /><label htmlFor="directory-visibility" className="text-sm font-medium">Make my Ostrify profile discoverable</label></div>
          {!user && <p className="text-sm text-muted-foreground">Log in to manage your listing.</p>}
          {user && !directory.hasReadRelays && <p className="text-sm text-muted-foreground">Enable a read relay to check your listing.</p>}
          {user && directory.hasReadRelays && directory.isLoading && <p className="text-sm text-muted-foreground">Checking your listing…</p>}
          {directory.update.isPending && <p className="text-sm text-muted-foreground">Publishing…</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><UserRound className="size-5 text-primary" /> Profile privacy</CardTitle>
          <CardDescription>Choose which sections are visible on your public Ostrify profile. These privacy preferences are published in your Ostrify Nostr follow set. This only controls how Ostrify displays the sections; data and older copies may remain available on relays or to other clients.</CardDescription>
          <PageStatusBadge className="mt-2 self-start" showRelaySettingsLink issues={privacyIssues} onRetry={() => privacy.refetch()} isRetrying={privacy.isLoading} />
        </CardHeader>
        <CardContent className="space-y-4">
          {privacy.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading privacy preferences…</p>}
          {!privacy.isLoading && privacy.hasReadRelays === false && user && <p className="text-sm text-muted-foreground">Enable a read relay to load profile privacy settings.</p>}
          {privacy.isError && <p role="status" className="text-sm text-muted-foreground">Retry before changing visibility.</p>}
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

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Activity className="size-5 text-primary" aria-hidden="true" /> Usage counts</CardTitle>
          <CardDescription>Let Ostrify count that this browser is using the app, so the moderators can see how many people use Ostrify and when. Only totals are ever shown. This setting is kept in this browser only, is not published to Nostr, and is on unless you turn it off here.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Switch
              id="usage-reporting"
              checked={usage.enabled}
              onCheckedChange={(active) => {
                try {
                  usage.setEnabled(active);
                  toast({
                    title: active ? "Usage counts are on" : "Usage counts are off",
                    description: active
                      ? "This browser counts as one active user of Ostrify. Only totals are shown."
                      : "This browser is no longer counted, and its earlier visits were asked to be deleted from the server.",
                  });
                } catch (error) {
                  toast({ title: "Could not save the usage setting", description: error instanceof Error ? error.message : "Try again in this browser.", variant: "destructive" });
                }
              }}
              aria-describedby="usage-reporting-explained"
            />
            <label htmlFor="usage-reporting" className="text-sm font-medium">Count this browser as an active user</label>
          </div>
          <div id="usage-reporting-explained" className="space-y-2 text-sm text-muted-foreground">
            <p>While the app is open, this browser reports now and then that it is here. Everything in that report is anonymous, and nothing is collected besides the fact of access:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>A random ID made up by this browser. It is not derived from your account, and the server keeps only a scrambled copy of it, to tell a returning browser from a new one.</li>
              <li>Whether this is the web app, the desktop app or the Android app, and the broad area of the app that is open, such as music or settings.</li>
              <li>Whether you are signed in, and whether something is playing: yes or no only. Never which account, and never what is playing.</li>
              <li>The time, and the country of the connection as a total. The server never stores your network address.</li>
            </ul>
            <p>Your name, Nostr keys, network address, the page, track, playlist or profile you have open, and your searches are never sent. The two Ostrify moderators can see only totals, such as how many browsers used Ostrify on a day. No one can see what any one browser did.</p>
            <p>Records are deleted after 90 days. Turning this off stops all reports from this browser and asks the server to delete this browser’s earlier ones; if that request fails, it is retried the next time the app opens.</p>
          </div>
        </CardContent>
      </Card>

        </TabsContent>
      </Tabs>
    </div>
  );
};

export default SettingsPage;
