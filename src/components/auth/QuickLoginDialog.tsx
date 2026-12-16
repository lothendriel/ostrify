import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuthor } from '@/hooks/useAuthor';
import { useLoginActions } from '@/hooks/useLoginActions';

interface QuickLoginDialogProps {
  /** Whether the dialog is open. */
  isOpen: boolean;
  /** The pubkey (hex) detected from the NIP-07 extension. */
  pubkey: string;
  /** Close the dialog. */
  onClose: () => void;
  /** Continue to the full login dialog ("Other login"). */
  onOtherLogin: () => void;
}

/**
 * Confirmation dialog shown when a NIP-07 extension is present and exposes a
 * public key. Displays the detected account's profile and a one-tap "Log in"
 * button, with a smaller "Other login" escape hatch to the full AuthDialog.
 */
export function QuickLoginDialog({
  isOpen,
  pubkey,
  onClose,
  onOtherLogin,
}: QuickLoginDialogProps) {
  const author = useAuthor(pubkey);
  const login = useLoginActions();
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [error, setError] = useState('');

  const metadata = author.data?.metadata;
  const displayName =
    metadata?.display_name || metadata?.name || genericName(pubkey);
  const picture = metadata?.picture;

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setError('');
    try {
      await login.extension();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Login failed.');
      setIsLoggingIn(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        overlayClassName="bg-black/85 backdrop-blur-md"
        className="max-w-[95vw] sm:max-w-sm max-h-[90dvh] p-0 gap-0 overflow-hidden overflow-y-auto rounded-2xl border-border/70 bg-card shadow-2xl"
      >
        <DialogHeader className="flex-row items-center gap-2.5 space-y-0 px-6 pt-5 pr-12 pb-1 text-left">
          <img src="/ostrify-logo-512.webp" alt="" className="size-6 shrink-0 rounded-full object-cover" />
          <DialogTitle className="text-lg font-semibold leading-none tracking-tight">
            Welcome back to Ostrify
          </DialogTitle>
          <DialogDescription className="sr-only">
            Confirm the account detected from your browser extension, or choose another way to log in.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-6 pt-4">
          <div className="flex flex-col items-center gap-3 py-2">
            {author.isLoading ? (
              <>
                <Skeleton className="size-20 rounded-full" />
                <Skeleton className="h-5 w-32" />
              </>
            ) : (
              <>
                <Avatar className="size-20">
                  <AvatarImage src={picture} alt={displayName} />
                  <AvatarFallback className="text-xl">
                    {displayName.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <p className="text-lg font-semibold leading-none">{displayName}</p>
              </>
            )}
          </div>

          {error && (
            <p className="text-sm text-destructive text-center" role="alert">
              {error}
            </p>
          )}

          <div className="flex flex-col items-center gap-2">
            <Button
              className="h-12 w-full rounded-xl text-[15px] font-semibold"
              onClick={handleLogin}
              disabled={isLoggingIn}
            >
              {isLoggingIn ? (
                <>
                  <Loader2 className="size-5 animate-spin" />
                  Logging in…
                </>
              ) : (
                'Log in'
              )}
            </Button>
            <Button
              variant="link"
              size="sm"
              className="text-muted-foreground"
              onClick={onOtherLogin}
              disabled={isLoggingIn}
            >
              Other ways to log in
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Fallback display name derived from the npub when no metadata is available. */
function genericName(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
  } catch {
    return 'Nostr user';
  }
}
