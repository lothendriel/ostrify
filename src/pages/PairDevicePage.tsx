import { useSeoMeta } from '@unhead/react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Smartphone, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { isModeratorHubUser } from '@/lib/moderatorHub';
import { parseLinkHash } from '@/lib/deviceSync';
import { UnderConstructionOverlay } from '@/components/UnderConstructionOverlay';

// The login dialog is large and only needed after a tap, so it loads on demand.
const AuthDialog = lazy(() => import('@/components/auth/AuthDialog'));

/**
 * Opened on the phone from the QR code. It checks that this phone is signed in as the account shown on the
 * computer, then points to the one action that copies state across. Nothing is signed or published here, so
 * the phone is never asked to approve a relay event just to open a link.
 */
export default function PairDevicePage() {
  useSeoMeta({ title: 'Link your device — Ostrify' });
  const { user } = useCurrentUser();
  const [loginOpen, setLoginOpen] = useState(false);
  const link = useMemo(() => parseLinkHash(location.hash), []);

  const canUseDeviceLink = isModeratorHubUser(user?.pubkey);
  const mismatch = !!user && !!link && user.pubkey !== link.pubkey;

  return (
    <div className="p-4 sm:p-6 max-w-md mx-auto">
      <Card className="relative overflow-hidden">
        {!canUseDeviceLink && (
          <UnderConstructionOverlay description="Linking another device is temporarily disabled while we finish building it." />
        )}
        <CardHeader inert={!canUseDeviceLink} aria-hidden={!canUseDeviceLink}>
          <CardTitle className="flex items-center gap-2"><Smartphone className="size-5 text-primary" aria-hidden="true" /> Link your device</CardTitle>
          <CardDescription>This page connects this phone to the account on your computer. No key is ever sent between them.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4" inert={!canUseDeviceLink} aria-hidden={!canUseDeviceLink}>
          {!link && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <AlertTriangle className="size-4 mt-0.5 shrink-0" aria-hidden="true" />
              This link is incomplete. Scan the code on your computer again.
            </p>
          )}

          {link && !user && (
            <>
              <p className="text-sm text-muted-foreground">Log in with the same account that your computer is using. Your signer app will ask you to approve the login.</p>
              <Button className="w-full" onClick={() => setLoginOpen(true)}>Log in</Button>
              {loginOpen && (
                <Suspense fallback={null}>
                  <AuthDialog isOpen={loginOpen} onClose={() => setLoginOpen(false)} />
                </Suspense>
              )}
            </>
          )}

          {link && user && mismatch && (
            <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
              <AlertTriangle className="size-4 mt-0.5 shrink-0" aria-hidden="true" />
              This phone is signed in as a different account than your computer. Log in as the account shown on your computer, then open this link again.
            </p>
          )}

          {link && user && !mismatch && (
            <>
              <p role="status" className="flex items-start gap-2 text-sm">
                <CheckCircle2 className="size-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                This phone is signed in as the same account as your computer.
              </p>
              <p className="text-sm text-muted-foreground">
                On this phone, open Settings, go to Privacy, and press <strong>Refresh</strong> under “Your browsers”. Your computer appears there once you press “Send this browser's state” on it. Then press <strong>Continue on this browser</strong> to bring its settings, queue and history here.
              </p>
              <Button asChild className="w-full"><Link to="/settings?tab=privacy">Open Settings</Link></Button>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
