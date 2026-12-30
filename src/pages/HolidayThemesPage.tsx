import { useSeoMeta } from '@unhead/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check, Copy, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { LoginArea } from '@/components/auth/LoginArea';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { useGrantHolidayTheme } from '@/hooks/useHolidayThemes';
import { useToast } from '@/hooks/useToast';
import { useInvoiceExpired } from '@/hooks/useInvoiceExpired';
import {
  HOLIDAY_PRICE_USD,
  HOLIDAY_SEASON_THEMES,
  HOLIDAY_THEMES,
  SPECIALTY_THEMES,
  VISUALIZER_PALETTES,
  hasFreeHolidayThemes,
  type ColorTheme,
} from '@/lib/colorThemes';
import {
  HOLIDAY_RECIPIENT_ADDRESS,
  createHolidayInvoice,
  isInvoiceSettled,
  loadPendingPurchase,
  pendingPurchaseExpiresAt,
  quoteHolidayThemeSats,
  savePendingPurchase,
  type PendingPurchase,
} from '@/lib/holidayPurchase';
import { celebratePayment } from '@/lib/zapCelebration';

const SEASON_MONTHS: Record<string, string> = {
  october: 'October',
  november: 'November',
  december: 'December',
  valentines: 'February',
};

/** Real app screenshots of each holiday look, shown as store thumbnails when available. */
const THUMBNAILS: Partial<Record<string, string>> = {
  halloween: '/holiday-thumbnails/halloween.webp',
  thanksgiving: '/holiday-thumbnails/thanksgiving.webp',
  christmas: '/holiday-thumbnails/christmas.webp',
  valentines: '/holiday-thumbnails/valentines.webp',
  dnd: '/holiday-thumbnails/dnd.webp',
};

/** Only a plain Lightning invoice is linked, so unexpected provider output is never placed in a link. */
const INVOICE_PATTERN = /^ln[a-z0-9]+$/i;

const DISCLAIMER = 'Holiday themes are digital, cosmetic items for Ostrify. Each theme costs $2.00 USD, paid in Bitcoin over Lightning at the current exchange rate shown at checkout. Payments are final and non-refundable. Once payment is confirmed, the theme unlocks on your account and stays available on any device where you sign in. Purchases are private and are not published to Nostr. Ostrify cannot reverse Lightning payments. If a payment is made but does not appear, use “Check payment again” or contact the site owner with your invoice.';

export default function HolidayThemesPage() {
  useSeoMeta({ title: 'Holiday Themes — Ostrify' });
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const { toast } = useToast();
  const grantTheme = useGrantHolidayTheme();
  const owned = hasFreeHolidayThemes(user?.pubkey) ? HOLIDAY_THEMES.map((theme) => theme.id) : (config.ownedHolidayThemes ?? []);

  const [pending, setPending] = useState<PendingPurchase | null>(() => loadPendingPurchase());
  const pendingExpiresAt = pending ? pendingPurchaseExpiresAt(pending) : null;
  const pendingExpired = useInvoiceExpired(pendingExpiresAt);
  // Keep polling for a minute past expiry, in case a payment sent just before the deadline settles late.
  const pollStopped = useInvoiceExpired(pendingExpiresAt === null ? null : pendingExpiresAt + 60_000);
  const [quote, setQuote] = useState<{ sats: number; usdPerBtc: number } | null>(null);
  const [quoteError, setQuoteError] = useState<string>();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [copied, setCopied] = useState(false);

  const refreshQuote = useCallback(async () => {
    try {
      setQuote(await quoteHolidayThemeSats());
      setQuoteError(undefined);
    } catch (quoteFailure) {
      setQuoteError(quoteFailure instanceof Error ? quoteFailure.message : 'The Bitcoin rate is unavailable.');
    }
  }, []);

  useEffect(() => {
    void refreshQuote();
    const interval = window.setInterval(() => void refreshQuote(), 60_000);
    return () => window.clearInterval(interval);
  }, [refreshQuote]);

  const checkInFlight = useRef(false);
  const checkPayment = useCallback(async (silent = false) => {
    // A slow verify request must not overlap with the next poll and unlock the theme twice.
    if (!pending || checkInFlight.current) return;
    checkInFlight.current = true;
    if (!silent) setBusy('check');
    try {
      const settled = await isInvoiceSettled(pending.verifyUrl);
      if (!settled) {
        if (!silent) toast({ title: 'Payment not received yet', description: 'If you have paid, wait a moment and check again.' });
        return;
      }
      // The payment itself went through, whether or not saving the unlock to the account succeeds.
      celebratePayment({ key: pending.invoice, sats: pending.sats });
      try {
        await grantTheme(pending.themeId);
        toast({ title: 'Holiday theme unlocked', description: 'It now appears in your Color theme menu.' });
      } catch (saveFailure) {
        toast({
          title: 'Unlocked on this device only',
          description: saveFailure instanceof Error ? saveFailure.message : 'Saving to your account failed. Try signing in again later.',
          variant: 'destructive',
        });
      }
      savePendingPurchase(null);
      setPending(null);
      setError(undefined);
    } catch (checkFailure) {
      if (!silent) setError(checkFailure instanceof Error ? checkFailure.message : 'Could not check the payment. Try again.');
    } finally {
      checkInFlight.current = false;
      if (!silent) setBusy(null);
    }
  }, [pending, grantTheme, toast]);

  // Poll while an invoice is open so the theme unlocks soon after payment.
  const checkRef = useRef(checkPayment);
  useEffect(() => {
    checkRef.current = checkPayment;
  });
  useEffect(() => {
    if (!pending || pollStopped) return;
    const interval = window.setInterval(() => void checkRef.current(true), 15_000);
    return () => window.clearInterval(interval);
  }, [pending?.invoice, pollStopped]);

  const buy = async (themeId: string) => {
    setError(undefined);
    if (!user) return setError('Log in to buy holiday themes.');
    if (!user.signer.nip44) return setError('Your signer must support NIP-44 encryption to save purchases privately.');
    if (!acknowledged) return setError('Please read and accept the disclaimer first.');
    setBusy(themeId);
    try {
      const fresh = await quoteHolidayThemeSats();
      setQuote(fresh);
      const { invoice, verifyUrl, expiresAt } = await createHolidayInvoice(fresh.sats);
      const next: PendingPurchase = { themeId, invoice, verifyUrl, sats: fresh.sats, createdAt: Date.now(), expiresAt };
      savePendingPurchase(next);
      setPending(next);
    } catch (purchaseFailure) {
      setError(purchaseFailure instanceof Error ? purchaseFailure.message : 'Could not start the purchase. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const cancelPending = () => {
    savePendingPurchase(null);
    setPending(null);
    setCopied(false);
  };

  const copyInvoice = async () => {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.invoice);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: 'Could not copy', description: 'Select the invoice text and copy it manually.', variant: 'destructive' });
    }
  };

  const pendingTheme = pending ? HOLIDAY_THEMES.find((theme) => theme.id === pending.themeId) : undefined;
  const invoiceIsSafe = !!pending && INVOICE_PATTERN.test(pending.invoice);

  const renderThemeCard = (theme: (typeof HOLIDAY_THEMES)[number]) => {
    const isOwned = owned.includes(theme.id);
    const stops = VISUALIZER_PALETTES[theme.id as ColorTheme].stops;
    const isBusy = busy === theme.id;
    const blocked = !!pending || !!busy;
    return (
      <Card key={theme.id}>
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-lg">{theme.label}</CardTitle>
            {isOwned ? <Badge>Owned</Badge> : <Badge variant="outline">${HOLIDAY_PRICE_USD.toFixed(2)}</Badge>}
          </div>
          <CardDescription>{theme.season ? <>Shows automatically in {SEASON_MONTHS[theme.season] ?? 'its season'}. </> : null}{theme.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {THUMBNAILS[theme.id] ? (
            <img
              src={THUMBNAILS[theme.id]}
              alt={`${theme.label} theme preview`}
              loading="lazy"
              className="aspect-video w-full rounded-lg border border-border/60 object-cover"
            />
          ) : (
            <div aria-hidden="true" className="h-3 rounded-full" style={{ background: `linear-gradient(90deg, ${stops[0]}, ${stops[1]}, ${stops[2]})` }} />
          )}
          {isOwned ? (
            <p className="text-sm text-muted-foreground">Choose it any time from Settings &gt; Color theme.</p>
          ) : (
            <Button type="button" className="w-full" onClick={() => void buy(theme.id)} disabled={blocked || !user || isBusy}>
              {isBusy ? 'Creating invoice…' : `Buy for $${HOLIDAY_PRICE_USD.toFixed(2)}`}
            </Button>
          )}
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-6">
      <Link to="/settings" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring rounded-sm">
        <ArrowLeft aria-hidden="true" className="size-4" /> Back to settings
      </Link>

      <div className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight">Holiday themes</h1>
        <p className="text-muted-foreground">
          Seasonal looks show automatically in their season for everyone. Buy any theme to keep it in your Color theme menu all year.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Price</CardTitle>
          <CardDescription>
            Each theme costs ${HOLIDAY_PRICE_USD.toFixed(2)} USD in Bitcoin over Lightning.
            {quote && <> About <strong>{quote.sats.toLocaleString()} sats</strong> at the current rate of ${quote.usdPerBtc.toLocaleString()} per Bitcoin.</>}
            {!quote && !quoteError && ' Loading the current rate…'}
            {quoteError && <> {quoteError}</>}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground" role="note">
            <p className="mb-1 font-semibold text-foreground">Disclaimer</p>
            <p>{DISCLAIMER}</p>
          </div>
          <div className="flex items-start gap-3">
            <Checkbox
              id="holiday-disclaimer"
              checked={acknowledged}
              onCheckedChange={(checked) => setAcknowledged(checked === true)}
              className="mt-0.5"
            />
            <label htmlFor="holiday-disclaimer" className="text-sm">I have read the disclaimer. I understand purchases are final and non-refundable.</label>
          </div>
          {!user && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">Log in to buy holiday themes.</p>
              <LoginArea className="max-w-60" />
            </div>
          )}
        </CardContent>
      </Card>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {pending && (
        <Card aria-live="polite">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Zap aria-hidden="true" className="size-5 text-primary" /> Pay {pendingTheme?.label ?? 'theme'}</CardTitle>
            <CardDescription>
              {pendingExpired
                ? `This invoice for ${pending.sats.toLocaleString()} sats has expired. If you already paid it, press Check payment again; otherwise cancel and start a new purchase.`
                : <>Pay {pending.sats.toLocaleString()} sats to {HOLIDAY_RECIPIENT_ADDRESS}. Ostrify checks for payment automatically; you can also press Check payment again.{pendingExpiresAt !== null && <> This invoice expires at {new Date(pendingExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</>}</>}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {pendingExpired && (
              <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                This invoice has expired, so a wallet will not accept it. Nothing was charged. Cancel and buy again to get a new one.
              </p>
            )}
            <div className="rounded-lg border border-border/60 p-3">
              <p className="break-all font-mono text-xs text-muted-foreground" aria-label="Lightning invoice">{pending.invoice}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!pendingExpired && (
                <Button type="button" variant="outline" onClick={() => void copyInvoice()} className="gap-2">
                  {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
                  {copied ? 'Copied' : 'Copy invoice'}
                </Button>
              )}
              {invoiceIsSafe && !pendingExpired && (
                <Button asChild variant="outline">
                  <a href={`lightning:${pending.invoice}`}>Open in wallet</a>
                </Button>
              )}
              <Button type="button" onClick={() => void checkPayment()} disabled={busy === 'check'}>
                {busy === 'check' ? 'Checking…' : 'Check payment again'}
              </Button>
              <Button type="button" variant="ghost" onClick={cancelPending}>Cancel</Button>
            </div>
            <p className="text-xs text-muted-foreground">Invoices expire. If yours has expired, cancel and start a new purchase. Do not pay an expired invoice twice.</p>
          </CardContent>
        </Card>
      )}

      <section aria-labelledby="holiday-section-heading" className="space-y-3">
        <div className="space-y-1">
          <h2 id="holiday-section-heading" className="text-xl font-semibold tracking-tight">Holiday</h2>
          <p className="text-sm text-muted-foreground">Seasonal looks that match the calendar.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {HOLIDAY_SEASON_THEMES.map(renderThemeCard)}
        </div>
      </section>

      <section aria-labelledby="specialty-section-heading" className="space-y-3">
        <div className="space-y-1">
          <h2 id="specialty-section-heading" className="text-xl font-semibold tracking-tight">Specialty</h2>
          <p className="text-sm text-muted-foreground">Themed looks for any time of year.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {SPECIALTY_THEMES.map(renderThemeCard)}
        </div>
      </section>
    </div>
  );
}
