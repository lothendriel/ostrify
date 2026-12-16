import { useState } from 'react';
import { Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QRCodeCanvas } from '@/components/ui/qrcode';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { buildLinkUrl } from '@/lib/deviceSync';

/**
 * Shows a pairing QR code for the signed-in account. The code holds only the account's public key, so a photo
 * of the screen cannot sign in to anything. The phone logs in with its own signer and copies state with the
 * buttons below, so the desktop does not wait on any relay message.
 */
export function LinkDevicePanel() {
  const { user } = useCurrentUser();
  const [open, setOpen] = useState(false);

  if (!user) return <p className="text-sm text-muted-foreground">Log in to link another device.</p>;

  if (!open) {
    return (
      <div className="space-y-3">
        <Button onClick={() => setOpen(true)} className="gap-2">
          <Smartphone className="size-4" aria-hidden="true" /> Link another device
        </Button>
        <p className="text-xs text-muted-foreground">
          Link a phone to this account, then send this browser&rsquo;s state and continue from it there.
        </p>
      </div>
    );
  }

  const url = buildLinkUrl(location.origin, user.pubkey);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Scan this with your phone camera, open the link, and log in with the same account. Then press
        <strong> Send this browser&rsquo;s state </strong>
        here, and continue on the phone.
      </p>
      <div className="mx-auto w-fit rounded-lg bg-white p-3">
        <QRCodeCanvas value={url} size={220} className="block size-52 max-w-full" />
      </div>
      <Button variant="outline" onClick={() => setOpen(false)}>Hide code</Button>
    </div>
  );
}
