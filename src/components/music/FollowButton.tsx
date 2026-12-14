import { Check, UserPlus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useIsFollowingArtist, useFollowArtistActions } from "@/hooks/useFollowedArtists";
import { useToast } from "@/hooks/useToast";

/**
 * Follow a Nostr artist, Wavlake artist, or Tuniverse feed into the Ostrify
 * "Followed Artists" library set (kind 30000, d=ostrify-artists).
 *
 * `noun` names the relationship explicitly, for pages that also offer a separate
 * Ostrify friends follow and would otherwise show two identical "Follow" buttons.
 */
export function FollowButton({ pubkey, className, compact = false, noun }: { pubkey: string; className?: string; compact?: boolean; noun?: string }) {
  const { user } = useCurrentUser();
  const following = useIsFollowingArtist(pubkey);
  const { toggleFollow } = useFollowArtistActions();
  const { toast } = useToast();
  const target = noun ? ` ${noun}` : '';
  const label = noun ?? 'artist';

  const handleClick = () => {
    if (!user) {
      toast({ title: "Log in to follow artists", variant: "destructive" });
      return;
    }
    toggleFollow.mutate(
      { pubkey, follow: !following },
      {
        onSuccess: () => toast({ title: following ? `Unfollowed ${label}` : `Following ${label}` }),
        onError: error => toast({ title: 'Could not update followed artists', description: error.message, variant: 'destructive' }),
      },
    );
  };

  return (
    <Button
      type="button"
      variant={following ? "secondary" : "outline"}
      onClick={handleClick}
      disabled={toggleFollow.isPending}
      aria-pressed={following}
      aria-label={following ? `Unfollow ${label}` : `Follow ${label}`}
      className={cn("rounded-full gap-2", compact && "h-9 px-4 text-xs", className)}
    >
      {following ? (
        <>
          <Check className="size-4" /> Following{target}
        </>
      ) : (
        <>
          <UserPlus className="size-4" /> Follow{target}
        </>
      )}
    </Button>
  );
}
