import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Link2,
  RefreshCw,
  Smartphone,
  Unlink,
} from "lucide-react";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent } from "@/components/ui/card";
import { QRCodeCanvas } from "@/components/ui/qrcode";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { pairingTokenFromInput, type DevicePairing, type PairingInvite } from "@/lib/devicePairings";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";
import {
  type DeviceSnapshot,
  decodeSyncedSnapshot,
  encodeSnapshotForChannel,
  flushPlayerState,
  readBackup,
  readLocalSnapshot,
  saveBackup,
  setApplyingRevision,
  writeLocalSnapshot,
} from "@/lib/deviceSync";

/** A decrypted copy waiting for the user to confirm before it replaces this browser's state. */
interface PendingCopy {
  snapshot: DeviceSnapshot;
  sentAt: number;
  from: string;
}

const LINK_RETRY_MS = 10_000;

function formatWhen(milliseconds: number): string {
  return new Date(milliseconds).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function describeSnapshot(snapshot: DeviceSnapshot) {
  return {
    queue: Array.isArray(snapshot.player?.queue) ? snapshot.player.queue.length : 0,
    history: Array.isArray(snapshot.history) ? snapshot.history.length : 0,
    settings: Object.keys(snapshot.prefs).length + Object.keys(snapshot.app).length,
    theme: snapshot.app.theme ?? "not set",
  };
}

/**
 * Paired browsers on this account, pairing QR/codes, and the explicit snapshot and live-sync
 * controls. Each paired browser gets a pairwise Worker signaling room; snapshots and live
 * playback sync travel only over the encrypted WebRTC DataChannel between the two browsers.
 *
 * Snapshots are manual: nothing replaces this browser's state until its user confirms, and the
 * current state is saved as a local backup first. The account signer is never needed for pairing
 * or reconnecting.
 */
export function DeviceListPanel() {
  const { user } = useCurrentUser();
  const link = useDeviceLinkContext();
  const pubkey = user?.pubkey;
  const [busy, setBusy] = useState<"send" | "request" | "reply" | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState<PendingCopy | null>(null);
  const [unlinking, setUnlinking] = useState<DevicePairing | null>(null);
  const [invite, setInvite] = useState<PairingInvite | null>(null);
  const [inviteNow, setInviteNow] = useState(() => Date.now());
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState<{ secret: string; expiresAt: number } | null>(null);

  const pendingRef = useRef<PendingCopy | null>(null);
  const linkRef = useRef(link);
  useEffect(() => { linkRef.current = link; });
  const replyRef = useRef(false);

  const updatePending = useCallback((copy: PendingCopy | null) => {
    pendingRef.current = copy;
    setPending(copy);
  }, []);

  // Keep the link open while this panel is mounted.
  useEffect(() => (link.canLink ? link.acquire() : undefined), [link.canLink, link.acquire]);

  // Retry a failed WebRTC setup while paired browsers are present. Signaling reconnects by itself.
  useEffect(() => {
    if (!link.canLink || link.pairings.length === 0 || link.status === "connected") return;
    const timer = setInterval(() => {
      if (linkRef.current.status === "idle") linkRef.current.connect();
    }, LINK_RETRY_MS);
    return () => clearInterval(timer);
  }, [link.canLink, link.pairings.length, link.status]);

  // The invite dialog expires with its token.
  useEffect(() => {
    if (!invite) return;
    setInviteNow(Date.now());
    const timer = setInterval(() => setInviteNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [invite]);

  // A new stored pairing whose room matches the open invite means the other browser answered.
  useEffect(() => {
    if (!invite) return;
    if (link.pairings.some(pairing => pairing.secret === invite.secret)) {
      setInvite(null);
      setCopyNotice(null);
      setNotice({ tone: "ok", text: "Browser paired. It will reconnect automatically when both browsers are online." });
    }
  }, [invite, link.pairings]);

  // A join started from this panel becomes a stored pairing once the channel opens.
  useEffect(() => {
    if (!joining || !link.pairings.some(pairing => pairing.secret === joining.secret)) return;
    setJoining(null);
    setJoinError(null);
    setNotice({ tone: "ok", text: "This browser is paired. Keep the other browser online to finish connecting." });
  }, [joining, link.pairings]);

  // Stop a join attempt when it is cancelled, expires, or the panel unmounts. A saved pairing stays.
  useEffect(() => {
    if (!joining) return;
    return () => link.leavePairing(joining.secret);
  }, [joining, link.leavePairing]);

  useEffect(() => {
    if (!joining) return;
    const remaining = Math.max(0, joining.expiresAt - Date.now());
    const timer = setTimeout(() => {
      setJoining(null);
      setJoinError("That pairing code expired before the browsers connected. Create a fresh code on the other browser.");
    }, Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [joining]);

  const handleMessage = useCallback((from: string, msg: DeviceChannelMessage) => {
    if (msg.t === "done") {
      setNotice({ tone: "ok", text: "The other browser received this browser’s state. Confirm the copy there to finish." });
      return;
    }
    if (msg.t === "request") {
      if (replyRef.current) return;
      replyRef.current = true;
      setBusy("reply");
      setNotice(null);
      void (async () => {
        try {
          flushPlayerState();
          const text = await encodeSnapshotForChannel(readLocalSnapshot(linkRef.current.owner ?? ""));
          if (text === null) {
            setNotice({ tone: "error", text: "Your saved state is too large to send over the connection, even compressed. Remove some queued tracks and try again." });
            return;
          }
          const sent = await linkRef.current.sendTo(from, { t: "snapshot", body: text });
          if (!sent) {
            setNotice({ tone: "error", text: "Could not send this browser’s state to the other browser." });
            return;
          }
          setNotice({ tone: "ok", text: "Sent this browser’s state to the other browser. Confirm the copy there to finish." });
        } catch (error) {
          setNotice({ tone: "error", text: error instanceof Error ? error.message : "Sending failed." });
        } finally {
          replyRef.current = false;
          setBusy(null);
        }
      })();
      return;
    }
    if (msg.t !== "snapshot") return;
    void (async () => {
      const snapshot = await decodeSyncedSnapshot(msg.body);
      if (!snapshot) {
        setNotice({ tone: "error", text: "The state sent over the connection could not be read." });
        return;
      }
      if (pendingRef.current) {
        setNotice({ tone: "error", text: "A copy is already waiting for you to confirm. Confirm or dismiss it first, then ask the other browser to send again." });
        return;
      }
      updatePending({ snapshot, sentAt: Date.now(), from });
      void linkRef.current.sendTo(from, { t: "done" });
    })();
  }, [updatePending]);

  useEffect(() => {
    if (!link.canLink) return;
    return link.subscribe((from, msg) => handleMessage(from, msg));
  }, [handleMessage, link.canLink, link.subscribe]);

  if (!user || !pubkey) return <p className="text-sm text-muted-foreground">Log in to pair browsers.</p>;

  const connectedCount = link.peers.length;

  const sendSnapshot = async () => {
    setBusy("send");
    setNotice(null);
    try {
      flushPlayerState();
      const text = await encodeSnapshotForChannel(readLocalSnapshot(pubkey));
      if (text === null) {
        setNotice({ tone: "error", text: "Your saved state is too large to send over the connection, even compressed. Remove some queued tracks and try again." });
        return;
      }
      const sent = await link.send({ t: "snapshot", body: text });
      if (sent === 0) {
        setNotice({ tone: "error", text: "No paired browser is connected right now. Keep both browsers online, then try again." });
        return;
      }
      setNotice({ tone: "ok", text: `Sent this browser’s state to ${sent} connected browser${sent === 1 ? "" : "s"}. Confirm the copy there to finish.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Sending failed." });
    } finally {
      setBusy(null);
    }
  };

  const requestSnapshot = async () => {
    setBusy("request");
    setNotice(null);
    try {
      const sent = await link.send({ t: "request" });
      if (sent === 0) {
        setNotice({ tone: "error", text: "No paired browser is connected right now. Keep both browsers online, then try again." });
        return;
      }
      setNotice({ tone: "ok", text: `Asked ${sent} connected browser${sent === 1 ? "" : "s"} for a copy. Confirm the copy here when it arrives.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Request failed." });
    } finally {
      setBusy(null);
    }
  };

  /**
   * Replace this browser's state with a copy. The current state is saved as the backup first, and
   * nothing is replaced if that backup cannot be saved. Returns an error message, or null once the
   * page is reloading.
   */
  const applyCopy = (snapshot: DeviceSnapshot): string | null => {
    flushPlayerState();
    if (!saveBackup(pubkey, readLocalSnapshot(pubkey))) {
      return "Could not save a backup of this browser’s current state, so nothing was changed.";
    }
    try {
      setApplyingRevision(Date.now());
      writeLocalSnapshot(pubkey, snapshot);
    } catch {
      setApplyingRevision(null);
      return "Could not finish copying. Use Restore backup to return this browser to its previous state.";
    }
    window.location.reload();
    return null;
  };

  const restoreBackup = () => {
    const backup = readBackup(pubkey);
    if (!backup) {
      setNotice({ tone: "error", text: "No backup is saved in this browser." });
      return;
    }
    const error = applyCopy(backup.snapshot);
    if (error) setNotice({ tone: "error", text: error });
  };

  const confirmCopy = () => {
    if (!pending) return;
    const error = applyCopy(pending.snapshot);
    updatePending(null);
    if (error) setNotice({ tone: "error", text: error });
  };

  const startPairing = () => {
    if (invite) link.cancelPairingInvite(invite.secret);
    setCopyNotice(null);
    setNotice(null);
    const next = link.createPairingInvite();
    if (!next) {
      setNotice({ tone: "error", text: "Could not start a pairing session. Try again once this page has finished loading." });
      return;
    }
    setInvite(next);
    setInviteNow(Date.now());
  };

  const closeInvite = (open: boolean) => {
    if (open) return;
    if (invite) link.cancelPairingInvite(invite.secret);
    setInvite(null);
    setCopyNotice(null);
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyNotice(`${label} copied.`);
    } catch {
      setCopyNotice(`Could not copy the ${label.toLowerCase()}. Select it and copy manually.`);
    }
  };

  const submitJoin = () => {
    setJoinError(null);
    setNotice(null);
    const token = pairingTokenFromInput(joinInput);
    if (!token) {
      setJoinError("Paste a pairing link or code first.");
      return;
    }
    const result = link.joinPairing(token);
    if (!result.ok) {
      setJoinError(result.reason);
      return;
    }
    setJoinInput("");
    setJoining({ secret: result.payload.s, expiresAt: result.payload.e });
    setNotice({ tone: "ok", text: "Connecting to the other browser. Keep both online for a moment…" });
  };

  const confirmUnlink = () => {
    const target = unlinking;
    setUnlinking(null);
    if (!target) return;
    link.unlinkPairing(target.secret);
    setNotice({ tone: "ok", text: "Unlinked that browser from this browser. Unlink it on the other browser too if you still use it." });
  };

  const inviteExpired = invite ? invite.expiresAt <= inviteNow : false;
  const backup = readBackup(pubkey);
  const pendingSummary = pending ? describeSnapshot(pending.snapshot) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">Pair a browser</p>
          <p className="text-xs text-muted-foreground">
            Show a QR code or copy a pairing link to another browser on this account. The code expires after 10 minutes and stays on your devices.
          </p>
        </div>
        <Button size="sm" onClick={startPairing} disabled={!link.ready}>
          <Smartphone className="size-4" aria-hidden="true" />
          Pair another device
        </Button>
      </div>

      <div className="space-y-2 rounded-lg border border-border/60 p-3">
        <Label htmlFor="device-pairing-code" className="font-medium">Have a pairing link or code?</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="device-pairing-code"
            value={joinInput}
            onChange={event => { setJoinInput(event.target.value); setJoinError(null); }}
            onKeyDown={event => { if (event.key === "Enter") submitJoin(); }}
            placeholder="Paste a pairing link or code"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={joinError ? true : undefined}
            aria-describedby={joinError ? "device-pairing-code-error" : undefined}
            className="min-w-0 flex-1"
          />
          <Button variant="outline" onClick={submitJoin} disabled={!link.ready || joining !== null}>
            Link this browser
          </Button>
        </div>
        {joinError && <p id="device-pairing-code-error" role="alert" className="text-xs text-destructive">{joinError}</p>}
        {joining && !joinError && (
          <div className="flex items-center justify-between gap-2">
            <p role="status" className="text-xs text-muted-foreground">Waiting for the other browser to answer…</p>
            <Button variant="ghost" size="sm" onClick={() => setJoining(null)}>Cancel</Button>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium">Paired browsers</p>
          {link.pairings.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={link.connect}
              disabled={link.status === "connecting"}
            >
              <RefreshCw className={link.status === "connecting" ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />
              {link.status === "connecting" ? "Connecting…" : "Reconnect"}
            </Button>
          )}
        </div>
        {link.pairings.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="px-6 py-8 text-center">
              <p className="mx-auto max-w-sm text-sm text-muted-foreground">
                No paired browsers yet. Pair another browser on this account to send snapshots or keep playback in step.
              </p>
            </CardContent>
          </Card>
        ) : (
          <ul className="space-y-2">
            {link.pairings.map(pairing => {
              const connected = link.peers.includes(pairing.peerDeviceId);
              const name = link.peerNames[pairing.peerDeviceId] ?? pairing.peerName ?? "Another browser";
              return (
                <li key={pairing.secret} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
                  <div className="min-w-0">
                    <p className="font-medium">{name}</p>
                    <p className="text-xs text-muted-foreground">
                      {connected ? "Connected directly" : "Offline or connecting"} · paired {formatWhen(pairing.pairedAt)}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setUnlinking(pairing)}
                    aria-label={`Unlink ${name}`}
                  >
                    <Unlink className="size-3.5" aria-hidden="true" />
                    Unlink
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-2 rounded-lg border border-border/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">Direct connection</p>
            <p className="text-xs text-muted-foreground">
              {link.status === "connected"
                ? `Connected to ${connectedCount} paired browser${connectedCount === 1 ? "" : "s"}. Snapshots and live playback travel directly between browsers.`
                : link.status === "connecting"
                  ? "Connecting to a paired browser…"
                  : link.pairings.length > 0
                    ? "Waiting for a paired browser to come online. Connections re-open by themselves when both browsers are online."
                    : "Pair a browser first, then keep both online to connect."}
            </p>
          </div>
          {link.status === "connecting" && (
            <Button variant="outline" size="sm" onClick={link.cancel}>Cancel</Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 border-t border-border/40 pt-2">
          <Button size="sm" variant="outline" onClick={() => void requestSnapshot()} disabled={link.status !== "connected" || busy !== null || pending !== null}>
            {busy === "request" ? "Asking…" : "Request other browser’s state"}
          </Button>
          <Button size="sm" onClick={() => void sendSnapshot()} disabled={link.status !== "connected" || busy !== null || pending !== null}>
            {busy === "send" ? "Sending…" : "Send this browser’s state"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Sends the queue, history and settings saved in this browser, once. Nothing is sent until you press the button, and the other browser must confirm before replacing its state.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/40 pt-2">
          <div className="min-w-0">
            <label htmlFor="device-live-sync" className="font-medium">Live sync</label>
            <p className="text-xs text-muted-foreground">
              One device plays and the others stay in step: play, pause, seek, track changes and queue edits apply as they happen. Pick the playing device from the chip above the player bar. Turn it on in both browsers; while it is on, this browser keeps paired connections open and listens for requests from your other browsers.
            </p>
          </div>
          <Switch id="device-live-sync" checked={link.liveSync} onCheckedChange={link.setLiveSync} aria-label="Live sync" />
        </div>
        {notice && (
          <p role={notice.tone === "error" ? "alert" : "status"} className={notice.tone === "error" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
            {notice.text}
          </p>
        )}
      </div>

      {backup && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border p-3">
          <div className="min-w-0">
            <p className="font-medium">Backup</p>
            <p className="text-xs text-muted-foreground">
              This browser’s state from {formatWhen(backup.savedAt * 1000)}, saved before the last copy. Restoring swaps it with the current state.
            </p>
          </div>
          <Button variant="outline" size="sm" disabled={busy !== null || pending !== null} onClick={restoreBackup}>
            Restore backup
          </Button>
        </div>
      )}

      <Dialog open={invite !== null} onOpenChange={closeInvite}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Pair another browser</DialogTitle>
            <DialogDescription>
              Scan this QR code on the other device, or open the link there. Sign in with the same account. The code expires in 10 minutes.
            </DialogDescription>
          </DialogHeader>
          {invite && (
            <div className="space-y-4">
              {inviteExpired ? (
                <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 p-3 text-sm text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  This pairing code has expired. Create a fresh one to try again.
                </p>
              ) : (
                <>
                  <div className="mx-auto w-fit rounded-lg bg-white p-3">
                    <QRCodeCanvas value={invite.url} size={220} className="block size-52 max-w-full" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="device-pairing-link">Pairing link</Label>
                    <Input
                      id="device-pairing-link"
                      readOnly
                      value={invite.url}
                      onFocus={event => event.currentTarget.select()}
                      className="text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => void copyText(invite.url, "Pairing link")}>
                      <Copy className="size-3.5" aria-hidden="true" />
                      Copy link
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void copyText(invite.token, "Pairing code")}>
                      <Copy className="size-3.5" aria-hidden="true" />
                      Copy code
                    </Button>
                  </div>
                </>
              )}
              <p className="flex items-start gap-2 text-xs text-muted-foreground">
                <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                The pairing secret stays in the QR code/link. It is used only to derive a signaling room for the two browsers; no Nostr event or account signer is involved.
              </p>
              {copyNotice && <p role="status" className="text-xs text-muted-foreground">{copyNotice}</p>}
            </div>
          )}
          <DialogFooter>
            {inviteExpired && (
              <Button variant="outline" onClick={startPairing}>Create new code</Button>
            )}
            <Button variant="ghost" onClick={() => closeInvite(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={unlinking !== null} onOpenChange={open => { if (!open) setUnlinking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unlink this browser?</AlertDialogTitle>
            <AlertDialogDescription>
              This forgets the pairing in this browser and closes its connection. The other browser may still list this browser until you unlink it there too.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmUnlink}>Unlink browser</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) updatePending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Copy another browser’s state?</AlertDialogTitle>
            <AlertDialogDescription>
              This replaces this browser’s queue, history and settings with the copy sent {pending ? formatWhen(pending.sentAt) : ""}.
              This browser’s current state is saved as a backup first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingSummary && (
            <ul className="space-y-1 text-sm">
              <li>Queue: {pendingSummary.queue} track{pendingSummary.queue === 1 ? "" : "s"}</li>
              <li>History: {pendingSummary.history} item{pendingSummary.history === 1 ? "" : "s"}</li>
              <li>Settings: {pendingSummary.settings}</li>
              <li>Theme: {pendingSummary.theme}</li>
            </ul>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmCopy}>Replace this browser’s state</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
