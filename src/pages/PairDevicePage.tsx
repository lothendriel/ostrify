import { useSeoMeta } from '@unhead/react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Link2, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { UnderConstructionOverlay } from '@/components/UnderConstructionOverlay';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useDeviceLinkContext } from '@/contexts/deviceLinkContext';
import { pairingTokenFromInput, parsePairingToken } from '@/lib/devicePairings';
import { isModeratorHubUser } from '@/lib/moderatorHub';

const AuthDialog = lazy(() => import('@/components/auth/AuthDialog'));

function readInviteToken(): string {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
  return pairingTokenFromInput(hash);
}

/**
 * Opened on a second device from a pairing QR code or link. The link carries a short-lived
 * pairing token in the URL fragment; it is never sent to Nostr or to the signaling server.
 * Once signed in as the same account, this page opens the pairwise signaling room and keeps it
 * open until the two browsers have an encrypted WebRTC channel or the invite expires.
 */
export default function PairDevicePage() {
  useSeoMeta({ title: 'Link your device — Ostrify' });
  const { user } = useCurrentUser();
  const { acquire, joinPairing, leavePairing, pairings, ready, status } = useDeviceLinkContext();
  const token = useMemo(() => readInviteToken(), []);
  const payload = useMemo(() => parsePairingToken(token), [token]);
  const [loginOpen, setLoginOpen] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinSecret, setJoinSecret] = useState<string | null>(null);

  const canUse = isModeratorHubUser(user?.pubkey);
  const mismatch = !!user && !!payload && user.pubkey !== payload.p;
  const linked = !!payload && pairings.some(pairing => pairing.secret === payload.s);

  // Keep the DeviceLinkHost rooms open while this page is visible.
  useEffect(() => acquire(), [acquire]);

  useEffect(() => {
    if (!payload || !user || !canUse || mismatch || !ready || joinSecret === payload.s) return;
    const result = joinPairing(token);
    if (!result.ok) {
      setJoinError(result.reason);
      return;
    }
    setJoinError(null);
    setJoinSecret(payload.s);
  }, [payload, user, canUse, mismatch, ready, joinPairing, token, joinSecret]);

  // Closing this page before the channel opens leaves the room; a linked pairing stays saved.
  useEffect(() => {
    if (!joinSecret) return;
    return () => leavePairing(joinSecret);
  }, [joinSecret, leavePairing]);

  return (
    <div className="p-4 sm:p-6 max-w-md mx-auto">
      <Card className="relative overflow-hidden">
        {!canUse && (
          <UnderConstructionOverlay description="Linking another device is temporarily disabled while we finish building it." />
        )}
        <CardHeader inert={!canUse} aria-hidden={!canUse}>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="size-5 text-primary" aria-hidden="true" /> Link your device
          </CardTitle>
          <CardDescription>
            This page connects this browser to the account on your other device. The pairing code stays on your devices and no key is sent between them; your other browser’s settings and playback transfer here automatically and stay in sync.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4" inert={!canUse} aria-hidden={!canUse}>
          {!token && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              This link is incomplete. Open Settings → Privacy on your other device and scan a fresh pairing code.
            </p>
          )}

          {token && !payload && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              This pairing code is invalid or has expired. Open Settings → Privacy on your other device and create a fresh code.
            </p>
          )}

          {payload && !user && (
            <>
              <p className="text-sm text-muted-foreground">
                Log in with the same account that your other device is using.
              </p>
              <Button className="w-full" onClick={() => setLoginOpen(true)}>Log in</Button>
              {loginOpen && (
                <Suspense fallback={null}>
                  <AuthDialog isOpen={loginOpen} onClose={() => setLoginOpen(false)} />
                </Suspense>
              )}
            </>
          )}

          {payload && user && mismatch && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              This browser is signed in as a different account than the one that created the pairing code. Log in with that account, then open this link again.
            </p>
          )}

          {payload && user && !mismatch && ready && (
            <>
              {linked ? (
                <p role="status" className="flex items-start gap-2 text-sm">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  This browser is linked. Its settings and playback transfer automatically, and it reconnects whenever both browsers are online.
                </p>
              ) : joinError ? (
                <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  {joinError}
                </p>
              ) : (
                <p role="status" className="flex items-start gap-2 text-sm text-muted-foreground">
                  <Link2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  {status === 'connected'
                    ? 'Connected. Finishing the link…'
                    : 'Connecting to your other browser. Keep both devices online for a moment…'}
                </p>
              )}
              {payload.n && (
                <p className="text-xs text-muted-foreground">Pairing with {payload.n}</p>
              )}
              <Button asChild className="w-full">
                <Link to="/settings?tab=privacy">Open Settings</Link>
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
