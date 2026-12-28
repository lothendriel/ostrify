import { useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { LoaderCircle, Quote } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MentionTextarea } from '@/components/music/MentionTextarea';
import { resolveMentions, type MentionMap } from '@/lib/mentions';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useToast } from '@/hooks/useToast';
import { useShareMention } from '@/hooks/useShareMention';

const PUBLIC_APP_ORIGIN = 'https://ostrify.studio314.us';

/** Keep the label short and readable: drop nostr: references and collapse whitespace. */
function shortTitle(title: string, fallback: string): string {
  const cleaned = title.replace(/nostr:\S+/g, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 80 ? `${cleaned.slice(0, 77).trimEnd()}…` : cleaned;
}

/** Quote target: a regular event (kind 1) or an addressable event (e.g. 30023, 31922, 31923). */
function quoteTarget(event: NostrEvent): { tags: string[][]; reference: string } | undefined {
  if (event.kind >= 30000 && event.kind < 40000) {
    const identifier = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
    return {
      tags: [['q', `${event.kind}:${event.pubkey}:${identifier}`, '', event.pubkey]],
      reference: nip19.naddrEncode({ kind: event.kind, pubkey: event.pubkey, identifier }),
    };
  }
  return {
    tags: [['q', event.id, '', event.pubkey]],
    reference: nip19.neventEncode({ id: event.id, author: event.pubkey, kind: event.kind }),
  };
}

/**
 * Lets a signed-in user publish a kind 1 note that quotes a music news post
 * or music event (NIP-18 `q` tag) and links back to its Ostrify page.
 * Renders nothing when signed out.
 */
export function QuoteNostrEventButton({ event, title, pageType }: {
  event: NostrEvent;
  title: string;
  pageType: 'news post' | 'music event';
}) {
  const { user } = useCurrentUser();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const { toast } = useToast();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [mentions, setMentions] = useState<MentionMap>(new Map());
  const authorMention = useShareMention(event.pubkey);

  if (!user) return null;

  const target = quoteTarget(event);
  if (!target) return null;

  const pageUrl = new URL(location.pathname, PUBLIC_APP_ORIGIN).toString();
  const label = shortTitle(title, `this ${pageType}`);

  const openShareDialog = () => {
    const intro = authorMention
      ? `Check out this ${pageType} by ${authorMention.display} on Ostrify: ${label}`
      : `Check out this ${pageType} on Ostrify: ${label}`;
    setMentions(authorMention ? new Map([[authorMention.display, authorMention.pubkey]]) : new Map());
    setMessage(`${intro}\n\n${pageUrl}`);
    setOpen(true);
  };

  const share = async (submit: FormEvent<HTMLFormElement>) => {
    submit.preventDefault();
    if (!message.trim()) return;
    try {
      const content = `${resolveMentions(message.trim(), mentions, nip19.npubEncode)}\n\nnostr:${target.reference}`;
      await publish({ kind: 1, content, tags: [...target.tags, ['r', pageUrl]] });
      setOpen(false);
      toast({ title: 'Shared to Nostr', description: `Your quote of “${title}” was published.` });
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
      onClick={openShareDialog}
      aria-label={`Quote this ${pageType} on Nostr`}
      title={`Quote this ${pageType} on Nostr`}
      className="rounded-full"
    >
      <Quote className="size-4" />
      Share to Nostr
    </Button>
    <Dialog open={open} onOpenChange={value => { if (!isPending) setOpen(value); }}>
      <DialogContent className="min-w-0 max-w-[calc(100vw-2rem)] overflow-hidden break-words [overflow-wrap:anywhere]">
        <DialogHeader className="min-w-0">
          <DialogTitle>Quote {pageType}</DialogTitle>
          <DialogDescription className="min-w-0 break-words [overflow-wrap:anywhere]">Your note will quote “{label}” and link back to Ostrify.</DialogDescription>
        </DialogHeader>
        <form onSubmit={share} className="min-w-0 space-y-4">
          <MentionTextarea
            autoFocus
            value={message}
            onChange={setMessage}
            mentions={mentions}
            onMentionsChange={setMentions}
            aria-label="Post message"
            placeholder={`Write something about this ${pageType}…`}
            maxLength={5000}
            rows={5}
            wrap="soft"
            className="block h-36 max-h-48 min-w-0 max-w-full resize-y overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
            disabled={isPending}
          />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={isPending}>Cancel</Button>
            <Button type="submit" disabled={!message.trim() || isPending}>
              {isPending ? <><LoaderCircle className="size-4 animate-spin" /> Sharing…</> : <><Quote className="size-4" /> Share to Nostr</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
