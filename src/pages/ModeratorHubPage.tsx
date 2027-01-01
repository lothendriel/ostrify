import { useId, useState, type ReactNode } from "react";
import { useSeoMeta } from "@unhead/react";
import { Ban, ChevronDown } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { LoginArea } from "@/components/auth/LoginArea";
import { AudioCatalogCapturePanel } from "@/components/AudioCatalogCapturePanel";
import { SignerLogPanel } from "@/components/SignerLogPanel";
import { ChatModerationPanel } from "@/components/moderator/ChatModerationPanel";
import { UsageDashboardPanel } from "@/components/moderator/UsageDashboardPanel";
import { ModeratorBlocklist } from "@/pages/ArtistBlocklistPage";
import { Moderation as AudiobookTakedowns } from "@/pages/AudiobookModerationPage";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { cn } from "@/lib/utils";
import { isModeratorHubUser } from "@/lib/moderatorHub";
import NotFound from "@/pages/NotFound";

/**
 * One tool of the moderator hub. Its whole heading is a switch that folds the tool away and opens
 * it again, so a tool further down can be reached without scrolling through the ones before it.
 * A folded tool is closed, not paused: opening it again loads its contents afresh.
 */
function HubCard({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const titleId = useId();
  const descriptionId = useId();
  return (
    // The folding wrapper stays outside the card: the card must keep its own marker, which the
    // colour palettes use to style it.
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card className="gap-0 overflow-hidden py-0">
        <CollapsibleTrigger
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          className="grid w-full shrink-0 cursor-pointer grid-cols-[1fr_auto] items-start gap-x-4 gap-y-2 px-6 pt-6 pb-5 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <span id={titleId} className="col-start-1 row-start-1 leading-none font-semibold">{title}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "col-start-2 row-start-1 size-4 shrink-0 self-start justify-self-center text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
          <span id={descriptionId} className="col-start-1 row-start-2 text-sm text-muted-foreground">{description}</span>
        </CollapsibleTrigger>
        <CollapsibleContent className="overflow-hidden motion-safe:data-[state=closed]:animate-collapsible-up motion-safe:data-[state=open]:animate-collapsible-down">
          <CardContent className="pb-6">{children}</CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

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

      <HubCard
        title="Active usage"
        description="How many browsers used Ostrify, and when. Anonymous totals only: no names, accounts, tracks or pages. Your signer will be asked to approve one request to read them."
      >
        <UsageDashboardPanel />
      </HubCard>

      <HubCard title="Artist blocklist" description="Block an artist's tracks site-wide.">
        <ModeratorBlocklist />
      </HubCard>

      <HubCard title="Audiobook takedowns" description="Review reports and take down or restore audiobooks.">
        <AudiobookTakedowns />
      </HubCard>

      <HubCard title="Chat moderation" description="Messages hidden in Ostrify Chat.">
        <ChatModerationPanel />
      </HubCard>

      <HubCard title="Signer request log" description="Signing requests from this browser.">
        <SignerLogPanel />
      </HubCard>

      <HubCard title="Audio catalog capture" description="Capture status for the audio catalog.">
        <AudioCatalogCapturePanel />
      </HubCard>
    </div>
  );
}
