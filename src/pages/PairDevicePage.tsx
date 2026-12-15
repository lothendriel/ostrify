import { useSeoMeta } from '@unhead/react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useNostr } from '@nostrify/react';
import { Smartphone, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { DEVICE_LINK_ALT, DEVICE_LINK_KIND, parseLinkHash } from '@/lib/deviceSync';

// The login dialog is large and only needed after a tap, so it loads on demand.
const AuthDialog = lazy(() => import('@/components/auth/AuthDialog'));

const DEFAULT_LINK_RELAY = 'wss://relay.studio314.us/nostrrelay/ostrify';

type Status = 'idle' | 'confirming' | 'done' | 'mismatch' | 'error' | 'invalid';

/**
 * Opened on the phone from the QR code. It confirms that this device is signed in as the account
 * shown on the desktop. The confirmation is signed by this device's own signer, so nothing secret moves.
 */
export default function PairDevicePage() {
  useSeoMeta({ title: 'Link your device — Ostrify' });
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const [loginOpen, setLoginOpen] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const link = useMemo(() => parseLinkHash(location.hash), []);

  useEffect(() => {
    if (!link) setStatus('invalid');
  }, [link]);

  const confirm = async () => {
    if (!user || !link) return;
    if (user.pubkey !== link.pubkey) {
      setStatus('mismatch');
      setMessage('This phone is signed in as a different account than the one on your computer. Log in with the account shown on your computer, then try again.');
      return;
    }
    setStatus('confirming');
    setMessage('');
    try {
      const now = Math.floor(Date.now() / 1000);
      const event = await user.signer.signEvent({
        kind: DEVICE_LINK_KIND,
        content: '',
        created_at: now,
        // NIP-40: relays may drop the confirmation once the pairing code has expired.
        tags: [['n', link.nonce], ['alt', DEVICE_LINK_ALT], ['expiration', String(now + 10 * 60)]],
      });
      const relays = link.relays.length ? link.relays : [DEFAULT_LINK_RELAY];
      const publish = () => Promise.allSettled(
        relays.map(relay => nostr.relay(relay).event(event, { signal: AbortSignal.timeout(8000) })),
      );
      const results = await publish();
      if (!results.some(result => result.status === 'fulfilled')) throw new Error('No relay accepted the confirmation.');
      // The desktop may not be listening yet. Publish again for a short time, so it finds the confirmation
      // whenever it looks. The event is identical, so relays keep only one copy.
      for (let attempt = 1; attempt <= 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        await publish();
      }
      setStatus('done');
      setMessage('Linked. Your computer will now sync your settings and playback with this device.');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Could not confirm the link. Try again.');
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-md mx-auto">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Smartphone className="size-5 text-primary" aria-hidden="true" /> Link your device</CardTitle>
          <CardDescription>Connect this phone to the account on your computer so settings and playback sync between them.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {status === 'invalid' && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <AlertTriangle className="size-4 mt-0.5 shrink-0" aria-hidden="true" />
              This link is incomplete. Scan the code on your computer again.
            </p>
          )}

          {status !== 'invalid' && !user && (
            <>
              <p className="text-sm text-muted-foreground">Log in with the account shown on your computer. Your signer app will be asked to approve.</p>
              <Button className="w-full" onClick={() => setLoginOpen(true)}>Log in</Button>
            </>
          )}

          {status !== 'invalid' && user && status !== 'done' && (
            <>
              <p className="text-sm text-muted-foreground">Confirm that this phone should sync with your computer.</p>
              <Button className="w-full" onClick={() => void confirm()} disabled={status === 'confirming'}>
                {status === 'confirming' ? 'Confirming…' : 'Link this device'}
              </Button>
            </>
          )}

          {message && (
            <p role={status === 'done' ? 'status' : 'alert'} className={status === 'done' ? 'flex items-start gap-2 text-sm' : 'flex items-start gap-2 text-sm text-destructive'}>
              {status === 'done' ? <CheckCircle2 className="size-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" /> : <AlertTriangle className="size-4 mt-0.5 shrink-0" aria-hidden="true" />}
              {message}
            </p>
          )}

          {status === 'done' && (
            <Button asChild className="w-full"><Link to="/">Start listening</Link></Button>
          )}
        </CardContent>
      </Card>

      {loginOpen && (
        <Suspense fallback={null}>
          <AuthDialog isOpen={loginOpen} onClose={() => setLoginOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
