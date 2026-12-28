import { useId, useState, type FormEvent } from 'react';
import { nip19 } from 'nostr-tools';
import { LoaderCircle, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MentionTextarea } from '@/components/music/MentionTextarea';
import { resolveMentions, type MentionMap } from '@/lib/mentions';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useToast } from '@/hooks/useToast';
import { sanitizeUrl } from '@/lib/sanitize';
import { cn } from '@/lib/utils';
import { useShareMention } from '@/hooks/useShareMention';

const PUBLIC_APP_ORIGIN = 'https://ostrify.studio314.us';

export interface SharablePlaylist {
  id: string;
  pubkey: string;
  title: string;
  image?: string;
  /** False for playlists marked private; their public Ostrify link does not resolve. */
  isListed: boolean;
}

/** Share an Ostrify playlist as a kind 1 note with a link back, cover art, and curator credit. */
export function SharePlaylistButton({ playlist, curatorName, className, variant = 'outline' }: {
  playlist: SharablePlaylist;
  /** Display name of the curator when sharing someone else's playlist. */
  curatorName?: string;
  className?: string;
  variant?: 'outline' | 'ghost';
}) {
  const { user } = useCurrentUser();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const { toast } = useToast();
  const artworkCheckboxId = useId();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [mentions, setMentions] = useState<MentionMap>(new Map());
  const [includeArtwork, setIncludeArtwork] = useState(true);
  const [artworkFailed, setArtworkFailed] = useState(false);

  const isOwn = !!user && user.pubkey === playlist.pubkey;
  const artworkUrl = sanitizeUrl(playlist.image);
  const pageUrl = `${PUBLIC_APP_ORIGIN}/ostrify-playlist/${nip19.npubEncode(playlist.pubkey)}?d=${encodeURIComponent(playlist.id)}`;
  const disabledReason = playlist.isListed ? undefined : 'Private playlists have no public link. Make it public to share it.';
  const curatorMention = useShareMention(playlist.pubkey, curatorName);

  const openShareDialog = () => {
    const title = playlist.title.slice(0, 160);
    const intro = curatorMention
      ? `Check out ${curatorMention.display}’s playlist “${title}” on Ostrify.`
      : isOwn
        ? `Check out my playlist “${title}” on Ostrify.`
        : curatorName
          ? `Check out ${curatorName}’s playlist “${title}” on Ostrify.`
          : `Check out a playlist “${title}” on Ostrify.`;
    setMessage(`${intro}\n\n${pageUrl}`);
    setMentions(curatorMention ? new Map([[curatorMention.display, curatorMention.pubkey]]) : new Map());
    setIncludeArtwork(true);
    setArtworkFailed(false);
    setOpen(true);
  };

  const share = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!message.trim() || !user || !playlist.isListed) return;
    try {
      let content = resolveMentions(message.trim(), mentions, nip19.npubEncode);
      if (!content.includes(pageUrl)) content = `${content}\n\n${pageUrl}`;
      const tags: string[][] = [['r', pageUrl]];
      if (!isOwn) tags.push(['p', playlist.pubkey]);
      if (includeArtwork && artworkUrl && !artworkFailed) {
        // Image goes last, matching track shares, so clients render it under the link.
        content = `${content}\n\n${artworkUrl}`;
        tags.push(['imeta', `url ${artworkUrl}`, `alt Cover art for playlist ${playlist.title.replace(/\s+/g, ' ').trim().slice(0, 300)}`]);
      }
      await publish({ kind: 1, content, tags });
      setOpen(false);
      toast({ title: 'Shared to Nostr', description: `Your post about “${playlist.title}” was published.` });
    } catch (error) {
      toast({
        title: 'Could not share to Nostr',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    }
  };

  return <>
    <Button
      type="button"
      variant={variant}
      size="icon"
      onClick={openShareDialog}
      disabled={!!disabledReason}
      aria-label="Share playlist to Nostr"
      title={disabledReason ?? 'Share playlist to Nostr'}
      className={cn('size-11 rounded-full', className)}
    >
      <Share2 className="size-5" />
    </Button>
    <Dialog open={open} onOpenChange={value => { if (!isPending) setOpen(value); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>Share playlist</DialogTitle>
          <DialogDescription>Edit your post before sharing “{playlist.title}” with your followers.</DialogDescription>
        </DialogHeader>
        <form onSubmit={share} className="min-w-0 space-y-4">
          <MentionTextarea
            autoFocus
            value={message}
            onChange={setMessage}
            mentions={mentions}
            onMentionsChange={setMentions}
            aria-label="Post message"
            placeholder="Write a message about this playlist…"
            maxLength={5000}
            rows={5}
            wrap="soft"
            className="block h-36 max-h-48 min-w-0 max-w-full resize-y overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
            disabled={isPending}
          />
          {artworkUrl && !artworkFailed ? <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
            <img src={artworkUrl} alt={`Cover art for ${playlist.title}`} onError={() => setArtworkFailed(true)} className="size-16 shrink-0 rounded-md object-cover" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox id={artworkCheckboxId} checked={includeArtwork} onCheckedChange={checked => setIncludeArtwork(checked === true)} disabled={isPending} />
                <label htmlFor={artworkCheckboxId} className="cursor-pointer text-sm font-medium">Include cover art</label>
              </div>
              <p className="text-xs text-muted-foreground">The image link will be added below the Ostrify link in your post.</p>
            </div>
          </div> : <p className="text-xs text-muted-foreground">No cover art available to include. You can still share the link.</p>}
          {!user && <p role="status" className="text-sm text-muted-foreground">Sign in with Nostr to publish this post.</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={isPending}>Cancel</Button>
            <Button type="submit" disabled={!user || !message.trim() || isPending}>
              {isPending ? <><LoaderCircle className="size-4 animate-spin" /> Sharing…</> : <><Share2 className="size-4" /> Share to Nostr</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
