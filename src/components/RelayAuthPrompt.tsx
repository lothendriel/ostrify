import { useEffect } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import {
  answerRelayAuthPrompt,
  cancelAllRelayAuthPrompts,
  useRelayAuthPrompt,
  type RelayAuthPromptDecision,
} from '@/lib/relayAuth';

/**
 * Asks the user before Ostrify answers a relay's NIP-42 challenge when the account's mode is
 * "Ask every time". Mounted once at app level so any relay's request can reach it.
 */
export function RelayAuthPrompt() {
  const { user } = useCurrentUser();
  const prompt = useRelayAuthPrompt();

  // A pending request belongs to the account that opened it. Close anything left over on unmount.
  useEffect(() => () => cancelAllRelayAuthPrompts(), []);

  // If the account changed while a prompt was queued, decline it rather than showing it to someone else.
  useEffect(() => {
    if (prompt && prompt.pubkey !== user?.pubkey) {
      answerRelayAuthPrompt(prompt.id, 'deny');
    }
  }, [prompt, user?.pubkey]);

  const visible = !!prompt && prompt.pubkey === user?.pubkey;

  const answer = (decision: RelayAuthPromptDecision) => {
    if (prompt) answerRelayAuthPrompt(prompt.id, decision);
  };

  return (
    <Dialog open={visible} onOpenChange={(open) => { if (!open) answer('deny'); }}>
      {prompt && visible && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5 shrink-0 text-primary" aria-hidden="true" />
              Authenticate to {prompt.host}?
            </DialogTitle>
            <DialogDescription>
              This relay asked Ostrify to prove you control your Nostr key (NIP-42). Allowing signs a
              one-time authentication event for this relay. It shares your public key and the relay
              address, not your private key or any content.
            </DialogDescription>
          </DialogHeader>
          <p className="break-all rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs">{prompt.url}</p>
          <p className="text-xs text-muted-foreground">
            You can change what happens next in Settings &gt; Relays &gt; Relay authentication.
          </p>
          <DialogFooter className="flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => answer('never')}
            >
              Never allow this relay
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => answer('deny')}>
              Deny
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => answer('allow')}>
              Allow for this session
            </Button>
            <Button type="button" size="sm" onClick={() => answer('always')}>
              Always allow
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
