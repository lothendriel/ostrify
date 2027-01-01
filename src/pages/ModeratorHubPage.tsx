import { useSeoMeta } from "@unhead/react";
import { Ban } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoginArea } from "@/components/auth/LoginArea";
import { AudioCatalogCapturePanel } from "@/components/AudioCatalogCapturePanel";
import { SignerLogPanel } from "@/components/SignerLogPanel";
import { ChatModerationPanel } from "@/components/moderator/ChatModerationPanel";
import { UsageDashboardPanel } from "@/components/moderator/UsageDashboardPanel";
import { ModeratorBlocklist } from "@/pages/ArtistBlocklistPage";
import { Moderation as AudiobookTakedowns } from "@/pages/AudiobookModerationPage";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { isModeratorHubUser } from "@/lib/moderatorHub";
import NotFound from "@/pages/NotFound";

/** Moderator hub. Everyone else gets the standard 404, so the page isn't advertised. */
export default function ModeratorHubPage() {
  const { user } = useCurrentUser();
  useSeoMeta({ title: "Moderator hub — Ostrify" });
  if (!user) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">Moderator hub</h1>
        <p className="text-sm text-muted-foreground">Log in with a moderator account to open the hub.</p>
        <LoginArea className="max-w-60" />
      </div>
    );
  }
  if (!isModeratorHubUser(user.pubkey)) return <NotFound />;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-8 p-4 sm:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-3xl font-bold"><Ban className="size-7 text-primary" aria-hidden="true" /> Moderator hub</h1>
        <p className="mt-2 text-sm text-muted-foreground">Only visible to the two Ostrify moderators.</p>
      </div>

      <Card>
        <CardHeader><CardTitle>Artist blocklist</CardTitle><CardDescription>Block an artist's tracks site-wide.</CardDescription></CardHeader>
        <CardContent><ModeratorBlocklist /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Audiobook takedowns</CardTitle><CardDescription>Review reports and take down or restore audiobooks.</CardDescription></CardHeader>
        <CardContent><AudiobookTakedowns /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Chat moderation</CardTitle><CardDescription>Messages hidden in Ostrify Chat.</CardDescription></CardHeader>
        <CardContent><ChatModerationPanel /></CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Active usage</CardTitle>
          <CardDescription>How many browsers used Ostrify, and when. Anonymous totals only: no names, accounts, tracks or pages. Your signer will be asked to approve one request to read them.</CardDescription>
        </CardHeader>
        <CardContent><UsageDashboardPanel /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Signer request log</CardTitle><CardDescription>Signing requests from this browser.</CardDescription></CardHeader>
        <CardContent><SignerLogPanel /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Audio catalog capture</CardTitle><CardDescription>Capture status for the audio catalog.</CardDescription></CardHeader>
        <CardContent><AudioCatalogCapturePanel /></CardContent>
      </Card>
    </div>
  );
}
