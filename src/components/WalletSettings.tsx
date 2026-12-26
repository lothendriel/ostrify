import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Eye, EyeOff, Globe2, Loader2, Plus, Trash2, Wallet } from "lucide-react";
import { useNWC } from "@/hooks/useNWCContext";
import { getBrowserWallet, hasUsableBrowserWallet, type WalletStatus } from "@/lib/browserWallet";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

function walletStatusLabel(status: WalletStatus): string {
  if (status === "available") return "Ready";
  if (status === "sidecar") return "Sidecar ready";
  if (status === "unsupported") return "Not supported";
  return "Not found";
}

/** Connect and manage wallets used for manual zaps and streaming sats. */
export function WalletSettings() {
  const nwc = useNWC();
  const [connectionUri, setConnectionUri] = useState("");
  const [showUri, setShowUri] = useState(false);
  const [alias, setAlias] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [browserStatus, setBrowserStatus] = useState<WalletStatus>(() => {
    if (typeof window === "undefined") return "not-found";
    return getBrowserWallet().status;
  });

  useEffect(() => {
    const refresh = () => setBrowserStatus(getBrowserWallet().status);
    window.addEventListener("webln:ready", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const interval = window.setInterval(refresh, 2000);
    refresh();
    return () => {
      window.removeEventListener("webln:ready", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(interval);
    };
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (connecting || !connectionUri.trim()) return;
    setConnecting(true);
    try {
      const added = await nwc.addConnection(connectionUri, alias);
      if (added) {
        setConnectionUri("");
        setShowUri(false);
        setAlias("");
      }
    } finally {
      setConnecting(false);
    }
  };

  const browserReady = hasUsableBrowserWallet(browserStatus);
  const activeIndex = nwc.connections.findIndex(
    (connection) => connection.connectionString === nwc.activeConnectionRecord?.connectionString,
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
          <div className="flex min-w-0 items-center gap-3">
            <Globe2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-sm font-medium">Browser wallet (WebLN)</p>
              <p className="text-xs text-muted-foreground">Extension or Sidecar</p>
            </div>
          </div>
          <Badge variant={browserReady ? "default" : "secondary"} className="shrink-0">
            {walletStatusLabel(browserStatus)}
          </Badge>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
          <div className="flex min-w-0 items-center gap-3">
            <Wallet aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-sm font-medium">Nostr Wallet Connect</p>
              <p className="text-xs text-muted-foreground">
                {nwc.connections.length > 0
                  ? `${nwc.connections.length} wallet${nwc.connections.length === 1 ? "" : "s"} connected`
                  : "Remote wallet connection"}
              </p>
            </div>
          </div>
          <Badge variant={nwc.connections.length > 0 ? "default" : "secondary"} className="shrink-0">
            {nwc.connections.length > 0 ? "Ready" : "None"}
          </Badge>
        </div>
      </div>

      <div className="space-y-3">
        <div>
          <h3 className="text-sm font-medium">Connected NWC wallets</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Ostrify uses the selected wallet for streaming sats and as a payment option for zaps. You can choose a
            different wallet for each stream. Your wallet controls the permissions and spending budget for Ostrify.
          </p>
        </div>
        {nwc.connections.length === 0 ? (
          <div className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
            No wallet connected. Add a Nostr Wallet Connect connection from your Lightning wallet below.
          </div>
        ) : (
          <RadioGroup
            value={activeIndex >= 0 ? String(activeIndex) : ""}
            onValueChange={(value) => {
              const connection = nwc.connections[Number(value)];
              if (connection) nwc.setActiveConnection(connection.connectionString);
            }}
            aria-label="Default NWC wallet"
            className="gap-2"
          >
            {nwc.connections.map((connection, index) => {
              const selected = activeIndex === index;
              const id = `nwc-wallet-${index}`;
              return (
                <div
                  key={connection.connectionString}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <RadioGroupItem id={id} value={String(index)} aria-describedby={`${id}-detail`} />
                    <div className="min-w-0">
                      <Label htmlFor={id} className="block cursor-pointer truncate text-sm font-medium">
                        {connection.alias}
                      </Label>
                      <p id={`${id}-detail`} className="text-xs text-muted-foreground">
                        {connection.network ? `${connection.network} network · ` : ""}
                        {selected ? "Default wallet" : "Select as default"}
                      </p>
                    </div>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                        aria-label={`Disconnect ${connection.alias}`}
                        title={`Disconnect ${connection.alias}`}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Disconnect {connection.alias}?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Ostrify removes this connection string from this browser and stops using it for streaming sats and
                          zaps. Revoke the connection in your wallet too if you no longer trust this browser.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Keep wallet</AlertDialogCancel>
                        <AlertDialogAction onClick={() => nwc.removeConnection(connection.connectionString)}>Disconnect</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              );
            })}
          </RadioGroup>
        )}
      </div>

      <form onSubmit={(event) => void submit(event)} className="space-y-4 rounded-lg border border-border/60 p-4">
        <div className="flex items-center gap-2">
          <Plus aria-hidden="true" className="size-4 text-primary" />
          <h3 className="text-sm font-medium">Connect a wallet</h3>
        </div>
        <div className="space-y-2">
          <Label htmlFor="nwc-alias">Wallet name (optional)</Label>
          <Input
            id="nwc-alias"
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
            placeholder="My Lightning wallet"
            autoComplete="off"
            disabled={connecting}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="nwc-uri">NWC connection string</Label>
          {/* The connection string contains a secret, so it stays masked until the user asks to see it. */}
          <div className="flex gap-2">
            <Input
              id="nwc-uri"
              type={showUri ? "text" : "password"}
              value={connectionUri}
              onChange={(event) => setConnectionUri(event.target.value)}
              placeholder="nostr+walletconnect://…"
              className="min-w-0 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
              disabled={connecting}
              aria-describedby="nwc-uri-description"
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="shrink-0"
              aria-label={showUri ? "Hide NWC connection string" : "Show NWC connection string"}
              aria-pressed={showUri}
              title={showUri ? "Hide connection string" : "Show connection string"}
              onClick={() => setShowUri((shown) => !shown)}
              disabled={connecting}
            >
              {showUri ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </div>
          <p id="nwc-uri-description" className="text-xs text-muted-foreground">
            Create a connection in your wallet’s Nostr Wallet Connect settings and paste it here. The connection
            includes a secret: it is stored only in this browser for this account. Choose a connection that allows
            paying invoices and set a budget in your wallet. Disconnecting here removes Ostrify’s copy; revoke the
            connection in your wallet too if you no longer trust this browser.
          </p>
        </div>
        <Button type="submit" className="w-full sm:w-auto" disabled={connecting || !connectionUri.trim()}>
          {connecting ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
          {connecting ? "Checking wallet…" : "Connect wallet"}
        </Button>
      </form>
    </div>
  );
}
