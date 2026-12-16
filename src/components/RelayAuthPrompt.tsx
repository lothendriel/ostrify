import { useEffect, useRef } from 'react';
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
  cancelRelayAuthPromptsFor,
  useRelayAuthPrompt,
  type RelayAuthPrompt,
  type RelayAuthPromptDecision,
} from '@/lib/relayAuth';

/**
 * Asks the user before Ostrify answers a relay's NIP-42 challenge when the account's mode is
 * "Ask every time". Mounted once at app level so any relay's request can reach it.
 *
 * The dialog is open exactly while a prompt for the signed-in account is queued. Every way of
 * closing it (a button, the X, Escape, or clicking outside) answers that prompt once, and the
 * answer is removed from the queue before the dialog closes.
 */
export function RelayAuthPrompt() {
  const { user } = useCurrentUser();
  const prompt = useRelayAuthPrompt();
  // Pubkeys are compared case-insensitively: the queue stores them lowercased.
  const pubkey = user?.pubkey.toLowerCase();
  const pubkeyRef = useRef(pubkey);
  useEffect(() => { pubkeyRef.current = pubkey; }, [pubkey]);

  // When the account tree is torn down (for example on account switch), decline the prompts that
  // belonged to the account being left, so nothing stays open for a session that no longer exists.
  useEffect(() => () => cancelRelayAuthPromptsFor(pubkeyRef.current), []);

  // A prompt belongs to the account that opened it. Only decline one when a different account is
  // definitely signed in; while the account is still loading, leave the prompt open.
  useEffect(() => {
    if (prompt && pubkey && prompt.pubkey.toLowerCase() !== pubkey) answerRelayAuthPrompt(prompt.id, 'deny');
  }, [prompt, pubkey]);

  const current: RelayAuthPrompt | undefined = prompt && pubkey && prompt.pubkey.toLowerCase() === pubkey ? prompt : undefined;

  const answer = (decision: RelayAuthPromptDecision) => {
    if (current) answerRelayAuthPrompt(current.id, decision);
  };

  return (
    <Dialog
      open={!!current}
      onOpenChange={(open) => {
        if (!open) answer('deny');
      }}
    >
      {current && (
        <DialogContent key={current.id} onEscapeKeyDown={() => answer('deny')}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5 shrink-0 text-primary" aria-hidden="true" />
              Authenticate to {current.host}?
            </DialogTitle>
            <DialogDescription>
              This relay asked Ostrify to prove you control your Nostr key (NIP-42). Allowing signs a
              one-time authentication event for this relay. It shares your public key and the relay
              address, not your private key or any content.
            </DialogDescription>
          </DialogHeader>
          <p className="break-all rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs">{current.url}</p>
          <p className="text-xs text-muted-foreground">
            You can change what happens next in Settings &gt; Relays &gt; Relay authentication.
          </p>
          <DialogFooter className="flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive sm:mr-auto"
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
