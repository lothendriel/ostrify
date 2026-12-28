import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LoaderCircle, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MentionTextarea } from '@/components/music/MentionTextarea';
import { resolveMentions, type MentionMap } from '@/lib/mentions';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useToast } from '@/hooks/useToast';
import { sanitizeUrl } from '@/lib/sanitize';
import { nip19 } from 'nostr-tools';
import { useShareMention, sharePubkey, type ShareMention } from '@/hooks/useShareMention';
import { usePodcastShowMention } from '@/hooks/usePodcastShowMention';
import type { PodcastShowIdentity } from '@/lib/podcastShowIdentity';

const PUBLIC_APP_ORIGIN = 'https://ostrify.studio314.us';

type SharePageType = 'artist' | 'album' | 'podcast show' | 'video' | 'stats';

function pageMessage(pageType: SharePageType, title: string, siteName: string, pageUrl: string, mention?: ShareMention): string {
  const intro = mention
    ? pageType === 'artist'
      ? `Check out ${mention.display} on ${siteName}.`
      : pageType === 'stats'
        ? `Check out ${mention.display}’s stats on ${siteName}.`
        : `Check out ${title} by ${mention.display} on ${siteName}.`
    : `Check out ${title} on ${siteName}.`;
  return `${intro}\n\n${pageUrl}`;
}

export function SharePageButton({ title, pagePath, externalUrl, siteName: externalSiteName, pageType, referenceTags = [], mentionPubkey, mentionName, mentionShow }: {
  title: string;
  /** Ostrify path to share. Ignored when `externalUrl` is set. */
  pagePath?: string;
  /** A third-party HTTPS page to share instead of an Ostrify page (e.g. an Odysee video). */
  externalUrl?: string;
  /** Name of the third-party site shown in the default post text. Defaults to the URL's hostname. */
  siteName?: string;
  pageType: SharePageType;
  referenceTags?: string[][];
  /** Nostr account of the page's artist, publisher, or podcast show, so the share can @-mention them. */
  mentionPubkey?: string;
  /** Label used for the mention when the account's profile name is not available. */
  mentionName?: string;
  /** Podcast show identity used to resolve the show's Nostr account when no pubkey is supplied. */
  mentionShow?: PodcastShowIdentity;
}) {
  const { user } = useCurrentUser();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [mentions, setMentions] = useState<MentionMap>(new Map());
  const autoMessageRef = useRef<string | undefined>(undefined);
  const userEditedRef = useRef(false);
  const pageUrl = externalUrl !== undefined
    ? sanitizeUrl(externalUrl)
    : (() => {
      const safePath = pagePath && pagePath.startsWith('/') && !pagePath.startsWith('//') ? pagePath : '/';
      return new URL(safePath, PUBLIC_APP_ORIGIN).toString();
    })();
  const siteName = pageUrl ? (externalUrl !== undefined ? externalSiteName ?? new URL(pageUrl).hostname.replace(/^www\./, '') : 'Ostrify') : '';
  const knownMention = useShareMention(mentionPubkey, mentionName);
  const showMention = usePodcastShowMention(pageType === 'podcast show' && !sharePubkey(mentionPubkey) ? mentionShow : undefined);
  const mention = knownMention ?? showMention;

  useEffect(() => {
    if (!open || !pageUrl || !mention || userEditedRef.current) return;
    const auto = autoMessageRef.current;
    if (auto === undefined || auto.includes(mention.display)) return;
    const next = pageMessage(pageType, title, siteName, pageUrl, mention);
    autoMessageRef.current = next;
    setMessage(next);
    setMentions(current => new Map(current).set(mention.display, mention.pubkey));
  }, [open, pageUrl, mention, pageType, title, siteName]);

  if (!pageUrl) return null;

  const openShareDialog = () => {
    userEditedRef.current = false;
    const initial = pageMessage(pageType, title, siteName, pageUrl, mention);
    autoMessageRef.current = initial;
    setMessage(initial);
    setMentions(mention ? new Map([[mention.display, mention.pubkey]]) : new Map());
    setOpen(true);
  };

  const share = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!message.trim() || !user) return;
    try {
      const content = resolveMentions(message.trim(), mentions, nip19.npubEncode);
      await publish({ kind: 1, content, tags: [['r', pageUrl], ...referenceTags] });
      setOpen(false);
      toast({ title: 'Shared to Nostr', description: `Your post about “${title}” was published.` });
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
      variant="outline"
      size="icon"
      onClick={openShareDialog}
      aria-label={`Share ${pageType} to Nostr`}
      title={`Share ${pageType} to Nostr`}
      className="size-10 rounded-full"
    >
      <Share2 className="size-4" />
    </Button>
    <Dialog open={open} onOpenChange={value => { if (!isPending) setOpen(value); }}>
      <DialogContent className="min-w-0 overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>Share {pageType}</DialogTitle>
          <DialogDescription>Edit your post before sharing “{title}” with your followers.</DialogDescription>
        </DialogHeader>
        <form onSubmit={share} className="min-w-0 space-y-4">
          <MentionTextarea
            autoFocus
            value={message}
            onChange={value => { userEditedRef.current = true; setMessage(value); }}
            mentions={mentions}
            onMentionsChange={setMentions}
            aria-label="Post message"
            placeholder={`Write a message about this ${pageType}…`}
            maxLength={5000}
            rows={5}
            wrap="soft"
            className="block h-36 max-h-48 min-w-0 max-w-full resize-y overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
            disabled={isPending}
          />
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
