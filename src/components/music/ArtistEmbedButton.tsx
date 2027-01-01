import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Code2, Copy, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';
import {
  embedArtistIframeSnippet,
  embedArtistUrl,
  parseEmbedArtistStyle,
  type EmbedArtistStyle,
} from '@/lib/embed';

/**
 * Opens a dialog with copyable iframe snippets for the artist card and compact pill
 * badges. The badge is a promotional link to the artist's Ostrify profile only.
 */
export function ArtistEmbedButton({ pubkey, title, variant = 'outline', className, iconClassName }: {
  pubkey: string;
  /** Artist name used in the iframe's accessible title attribute. */
  title: string;
  variant?: 'ghost' | 'outline';
  className?: string;
  iconClassName?: string;
}) {
  const { toast } = useToast();
  const codeId = useId();
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<EmbedArtistStyle>('card');
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const mountedRef = useRef(true);
  const cardSrc = useMemo(() => embedArtistUrl(pubkey, 'card'), [pubkey]);
  const src = useMemo(() => embedArtistUrl(pubkey, style), [pubkey, style]);
  const snippet = useMemo(() => src ? embedArtistIframeSnippet({ src, title, style }) : undefined, [src, style, title]);

  const clearCopiedTimer = () => {
    if (copiedTimerRef.current !== undefined) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = undefined;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== undefined) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = undefined;
      }
    };
  }, []);

  if (!cardSrc || !src || !snippet) return null;

  const openDialog = () => {
    clearCopiedTimer();
    setCopied(false);
    setStyle('card');
    setOpen(true);
  };

  const changeStyle = (value: string) => {
    clearCopiedTimer();
    setCopied(false);
    setStyle(parseEmbedArtistStyle(value));
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      if (!mountedRef.current) return;
      setCopied(true);
      toast({ title: 'Embed code copied', description: 'Paste it into your website’s HTML.' });
      clearCopiedTimer();
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = undefined;
        setCopied(false);
      }, 2000);
    } catch {
      if (mountedRef.current) {
        toast({ title: 'Could not copy embed code', description: 'Select the code and copy it manually.', variant: 'destructive' });
      }
    }
  };

  return <>
    <Button
      type="button"
      variant={variant}
      size="icon"
      onClick={openDialog}
      aria-label="Embed artist badge"
      title="Embed artist badge"
      className={cn('rounded-full', className)}
    >
      <Code2 className={cn('size-4', iconClassName)} />
    </Button>
    <Dialog open={open} onOpenChange={value => { if (!value) clearCopiedTimer(); setOpen(value); }}>
      <DialogContent className="min-w-0 overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>Embed artist badge</DialogTitle>
          <DialogDescription>Paste this code into your website to add a badge for “{title}” that opens their Ostrify profile.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground" id={`${codeId}-style-label`}>Badge style</p>
            <ToggleGroup
              type="single"
              variant="outline"
              value={style}
              onValueChange={changeStyle}
              aria-labelledby={`${codeId}-style-label`}
              className="w-full"
            >
              <ToggleGroupItem value="card" className="flex-1">Artist card</ToggleGroupItem>
              <ToggleGroupItem value="pill" className="flex-1">Compact pill</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="space-y-2">
            <label htmlFor={codeId} className="text-xs font-medium text-muted-foreground">HTML embed code</label>
            <Textarea
              id={codeId}
              readOnly
              value={snippet}
              rows={4}
              onClick={event => event.currentTarget.select()}
              className="h-28 resize-none font-mono text-xs [overflow-wrap:anywhere]"
            />
            <p className="text-xs text-muted-foreground">Clicking the badge opens the artist’s Ostrify profile in a new tab.</p>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" asChild>
            <a href={src} target="_blank" rel="noopener noreferrer">Open preview <ExternalLink className="size-4" /></a>
          </Button>
          <Button type="button" onClick={() => void copy()}>
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy code'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
