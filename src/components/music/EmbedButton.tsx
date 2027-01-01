import { useEffect, useId, useRef, useState } from 'react';
import { Check, Code2, Copy, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';
import { EMBED_TRACK_HEIGHT, embedIframeSnippet } from '@/lib/embed';

/**
 * Opens a dialog with a copyable `<iframe>` snippet for an Ostrify embed URL.
 * `src` is built by `@/lib/embed`; when it is undefined (for example a private
 * playlist with no public page) the button is hidden.
 */
export function EmbedButton({ src, title, height = EMBED_TRACK_HEIGHT, label = 'Embed player', variant = 'ghost', className, iconClassName }: {
  src: string | undefined;
  /** Player title used in the iframe's accessible title attribute. */
  title: string;
  /** iframe height in pixels, matching the embed route. */
  height?: number;
  label?: string;
  variant?: 'ghost' | 'outline';
  className?: string;
  iconClassName?: string;
}) {
  const { toast } = useToast();
  const codeId = useId();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const mountedRef = useRef(true);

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

  if (!src) return null;

  const snippet = embedIframeSnippet({ src, title, height });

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
      onClick={() => { clearCopiedTimer(); setCopied(false); setOpen(true); }}
      aria-label={label}
      title={label}
      className={cn('rounded-full', className)}
    >
      <Code2 className={cn('size-4', iconClassName)} />
    </Button>
    <Dialog open={open} onOpenChange={value => { if (!value) clearCopiedTimer(); setOpen(value); }}>
      <DialogContent className="min-w-0 overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>Embed player</DialogTitle>
          <DialogDescription>Paste this code into your website to add an Ostrify player for “{title}”.</DialogDescription>
        </DialogHeader>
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
          <p className="text-xs text-muted-foreground">The player is keyboard accessible and includes a link back to Ostrify. Works on any HTTPS website.</p>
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
