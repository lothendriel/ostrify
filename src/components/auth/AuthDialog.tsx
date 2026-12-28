import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Download,
  Upload,
  Eye,
  EyeOff,
  Key,
  Loader2,
  FileUp,
  ExternalLink,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { QRCodeCanvas } from '@/components/ui/qrcode';
import { toast } from '@/hooks/useToast';
import {
  useLoginActions,
  generateNostrConnectParams,
  generateNostrConnectURI,
  type NostrConnectParams,
  type NostrConnectStatus,
} from '@/hooks/useLoginActions';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useUploadFile } from '@/hooks/useUploadFile';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { cn } from '@/lib/utils';

interface AuthDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

type Step = 'signin' | 'generate' | 'secure' | 'profile';
type LoginTab = 'extension' | 'bunker' | 'key' | 'new';

const LOGIN_TABS: { id: LoginTab; label: string }[] = [
  { id: 'extension', label: 'Extension' },
  { id: 'bunker', label: 'Bunker' },
  { id: 'key', label: 'Key / npub' },
  { id: 'new', label: 'New' },
];

/** Shared look for the sign-in dialog's inputs and primary button. */
const authInputClass = 'h-11 rounded-xl bg-background/60';
const authPrimaryClass = 'h-12 w-full rounded-xl text-[15px] font-semibold';
const authBackClass = 'mx-auto block text-sm text-muted-foreground hover:text-foreground';

const validateNsec = (nsec: string) => /^nsec1[a-zA-Z0-9]{58}$/.test(nsec);
const validateBunkerUri = (uri: string) => uri.startsWith('bunker://');

const connectStatusLabel = (status: NostrConnectStatus | null): string => {
  switch (status) {
    case 'awaiting-connect':
      return 'Waiting for signer connection…';
    case 'getting-public-key':
      return 'Getting public key…';
    default:
      return '';
  }
};

/** Status line under the nostrconnect QR code. The first sign of life from the signer is the connect acknowledgement, so there is no distinct "scanned" phase. */
const connectQrLabel = (status: NostrConnectStatus | null): string => {
  switch (status) {
    case 'getting-public-key':
      return 'Signer connected. Getting your public key…';
    default:
      return 'Scan with your signer app, then approve the connection.';
  }
};

/** Check if running on an actual mobile device (not just a small screen). */
function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/** Whether the page runs inside the Electron desktop shell. Electron adds
 *  `Electron/<version>` to Chromium's standard user agent; `Ostrify/<version>`
 *  is matched too for forward compatibility if the shell ever sets its own
 *  token (desktop/main.js does not set one today). The shell carries its own
 *  Chromium with no extension support, so a NIP-07 extension can never answer
 *  there, even when the same computer has one installed for the browser. */
function isElectronShell(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /(?:Ostrify|Electron)\/\d/.test(navigator.userAgent);
}

/** Download an nsec to a text file — same behavior as the previous SignupDialog. */
function downloadNsecFile(nsec: string) {
  const decoded = nip19.decode(nsec);
  if (decoded.type !== 'nsec') throw new Error('Invalid nsec key');
  const pubkey = getPublicKey(decoded.data);
  const npub = nip19.npubEncode(pubkey);
  const filename = `nostr-${location.hostname.replaceAll(/\./g, '-')}-${npub.slice(5, 9)}.nsec.txt`;

  const blob = new Blob([nsec], { type: 'text/plain; charset=utf-8' });
  const url = globalThis.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  globalThis.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

const AuthDialog: React.FC<AuthDialogProps> = ({ isOpen, onClose }) => {
  const [step, setStep] = useState<Step>('signin');
  const [tab, setTab] = useState<LoginTab>(() => (isElectronShell() ? 'bunker' : 'extension'));

  // Signup state
  const [nsec, setNsec] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [profileData, setProfileData] = useState({ name: '', about: '', picture: '' });

  // Login state — the key tab accepts an nsec, the bunker tab accepts a bunker URI.
  const [loginInput, setLoginInput] = useState('');
  const [bunkerInput, setBunkerInput] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isExtensionLoggingIn, setIsExtensionLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState('');

  // Nostrconnect state. The Bunker tab shows the session URI as a QR code that
  // a signer app on another device scans, and "Open signer app" launches the
  // same URI on this device. Either way the app listens for the handshake.
  const [nostrConnectParams, setNostrConnectParams] = useState<NostrConnectParams | null>(null);
  const [nostrConnectUri, setNostrConnectUri] = useState('');
  const [connectError, setConnectError] = useState<string | null>(null);
  // Progress status for the nostrconnect handshake. `null` means the user
  // hasn't launched the signer yet (or they canceled).
  const [connectStatus, setConnectStatus] = useState<NostrConnectStatus | null>(null);
  // Whether the user has launched the signer app on this device. Until then
  // we show the login form; once launched we swap in the progress view.
  const [hasOpenedSigner, setHasOpenedSigner] = useState(false);

  const login = useLoginActions();
  // Stable refs so the nostrconnect listening effect below doesn't restart on
  // every parent render. Parents typically pass inline arrow functions for
  // onClose, and useLoginActions returns a fresh object each render — without
  // stable refs, an effect depending on them would tear down the in-flight
  // subscription on every render and cause approved logins to be swallowed.
  const loginRef = useRef(login);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    loginRef.current = login;
  }, [login]);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const { mutateAsync: publishEvent, isPending: isPublishing } = useNostrPublish();
  const { mutateAsync: uploadFile, isPending: isUploading } = useUploadFile();
  const { user: currentUser } = useCurrentUser();
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Reset state when the dialog closes.
  // This is the "reset state when a prop changes" pattern; the usual
  // React-preferred alternative is a `key` prop on the caller, but the
  // public API of this component is a simple open/close boolean, so we
  // reset here. The multiple setState calls are intentional.
  useEffect(() => {
    if (!isOpen) {
      /* eslint-disable react-hooks/set-state-in-effect */
      setStep('signin');
      setTab(isElectronShell() ? 'bunker' : 'extension');
      setNsec('');
      setLoginInput('');
      setBunkerInput('');
      setShowKey(false);
      setIsGenerating(false);
      setIsLoggingIn(false);
      setIsExtensionLoggingIn(false);
      setLoginError('');
      setProfileData({ name: '', about: '', picture: '' });
      setNostrConnectParams(null);
      setNostrConnectUri('');
      setConnectError(null);
      setConnectStatus(null);
      setHasOpenedSigner(false);
      /* eslint-enable react-hooks/set-state-in-effect */
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    }
  }, [isOpen]);

  // Generate a nostrconnect session and return its URI. The listening effect
  // (keyed on the params) handles the handshake once params are set. `name` is
  // what the signer app shows when it asks its owner to approve the connection.
  const generateConnectSession = useCallback((): string => {
    const relayUrls = login.getRelayUrls();
    const params = generateNostrConnectParams(relayUrls);
    const uri = generateNostrConnectURI(params, {
      name: 'Ostrify',
      callback: isMobileDevice() ? `${window.location.origin}/remoteloginsuccess` : undefined,
    });
    setNostrConnectParams(params);
    setNostrConnectUri(uri);
    setConnectError(null);
    return uri;
  }, [login]);

  // Open a nostrconnect session as soon as the Bunker tab is shown. Desktop
  // users land on this tab directly when the dialog opens, without clicking
  // it, so the QR code has to be ready without going through selectTab. The
  // guard ref keeps StrictMode's double effect from creating two sessions.
  const connectSessionRequestedRef = useRef(false);
  useEffect(() => {
    if (!isOpen) {
      connectSessionRequestedRef.current = false;
      return;
    }
    if (tab !== 'bunker' || nostrConnectUri || connectSessionRequestedRef.current) return;
    connectSessionRequestedRef.current = true;
    generateConnectSession();
  }, [isOpen, tab, nostrConnectUri, generateConnectSession]);

  // Start listening for a nostrconnect response once params are set.
  //
  // Deps are intentionally limited to `nostrConnectParams` so that parent
  // re-renders (which produce fresh onClose closures and a fresh `login`
  // object from useLoginActions) do NOT tear down an in-flight
  // subscription. An earlier version used a `cancelled` flag flipped by
  // the effect's cleanup, which caused a successful nostrconnect response
  // to be silently swallowed after the signer approved — the subscription
  // was re-created mid-handshake and the first instance's success branch
  // saw `cancelled === true`.
  //
  // Cancellation is handled explicitly by the `isOpen` effect (on dialog
  // close) and by handleConnectRetry() (on user cancel/retry).
  useEffect(() => {
    if (!nostrConnectParams) return;

    const startListening = async () => {
      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        await loginRef.current.nostrconnect(
          nostrConnectParams,
          controller.signal,
          (status) => {
            if (controller.signal.aborted) return;
            setConnectStatus(status);
          },
        );
        // If the dialog was explicitly closed (handled by the isOpen
        // effect, which aborts the controller), don't try to re-close it.
        // Otherwise the user is logged in — close the dialog.
        if (controller.signal.aborted) return;
        onCloseRef.current();
      } catch (error) {
        // AbortError means we intentionally aborted (dialog closed or retry)
        if (error instanceof Error && error.name === 'AbortError') return;
        if (controller.signal.aborted) return;
        console.error('Nostrconnect failed:', error);
        // Leave the progress view too, otherwise the spinner stays up and
        // hides the error behind it.
        setHasOpenedSigner(false);
        setConnectStatus(null);
        setConnectError(error instanceof Error ? error.message : String(error));
      }
    };

    startListening();

    // No cleanup here: we do NOT want a re-render-triggered effect teardown
    // to cancel the in-flight subscription.
  }, [nostrConnectParams]);

  // Cancel the in-flight handshake and discard its session. On the Bunker tab
  // a fresh QR code replaces it right away, so "Try again" and "Cancel" land
  // back on a live code instead of an empty tab. The state updates below are
  // batched, so the listening effect only ever sees the new session.
  const handleConnectRetry = () => {
    abortControllerRef.current?.abort();
    setNostrConnectParams(null);
    setNostrConnectUri('');
    setConnectError(null);
    setConnectStatus(null);
    setHasOpenedSigner(false);
    if (tab === 'bunker') generateConnectSession();
  };

  // Launch a signer app installed on this device. It reuses the session the
  // QR code shows (creating one only if the tab was never shown) and
  // navigates to the URI; the listening effect handles the handshake.
  const handleOpenSignerApp = () => {
    setLoginError('');
    setHasOpenedSigner(true);
    const uri = nostrConnectUri || generateConnectSession();
    if (uri) {
      window.location.href = uri;
    }
  };

  // Signup: generate a key with a brief spinner for feedback.
  const generateKey = () => {
    setIsGenerating(true);
    setTimeout(() => {
      const sk = generateSecretKey();
      setNsec(nip19.nsecEncode(sk));
      setStep('secure');
      setIsGenerating(false);
    }, 750);
  };

  // Signup: download the nsec to a file and move on to the profile step.
  const downloadAndProceed = () => {
    try {
      downloadNsecFile(nsec);
      login.nsec(nsec);
      setStep('profile');
    } catch {
      toast({
        title: 'Download failed',
        description: 'Could not download the key file. Please copy it manually.',
        variant: 'destructive',
      });
    }
  };

  // Login with a secret key (nsec).
  const handleLogin = () => {
    const value = loginInput.trim();
    if (!value) {
      setLoginError('Enter your secret key.');
      return;
    }

    if (!validateNsec(value)) {
      setLoginError('Enter a valid nsec1… key.');
      return;
    }

    setIsLoggingIn(true);
    setLoginError('');
    // Timeout gives the UI a chance to repaint before the synchronous login.
    setTimeout(() => {
      try {
        login.nsec(value);
        onClose();
      } catch {
        setLoginError("Couldn't log in with this key.");
        setIsLoggingIn(false);
      }
    }, 50);
  };

  // Login with a remote signer's bunker:// URI.
  const handleBunkerConnect = () => {
    const value = bunkerInput.trim();
    if (!value) {
      setLoginError('Enter your bunker URI.');
      return;
    }
    if (!validateBunkerUri(value)) {
      setLoginError('Enter a valid bunker://… URI.');
      return;
    }

    setIsLoggingIn(true);
    setLoginError('');
    login
      .bunker(value)
      .then(() => onClose())
      .catch(() => {
        setLoginError('Failed to connect. Check the bunker URI.');
        setIsLoggingIn(false);
      });
  };

  const handleExtensionLogin = async () => {
    setIsLoggingIn(true);
    setIsExtensionLoggingIn(true);
    setLoginError('');
    try {
      await login.extension();
      onClose();
    } catch (error) {
      setLoginError(
        error instanceof Error
          ? error.message
          : 'Browser extension login failed. Make sure a NIP-07 extension is installed and unlocked.',
      );
      setIsLoggingIn(false);
      setIsExtensionLoggingIn(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content && validateNsec(content.trim())) {
        setLoginInput(content.trim());
        setLoginError('');
      } else {
        setLoginError('File does not contain a valid secret key.');
      }
    };
    reader.onerror = () => setLoginError('Failed to read file.');
    reader.readAsText(file);
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (!file.type.startsWith('image/')) {
      toast({ title: 'Please select an image.', variant: 'destructive' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: 'Image too large (max 5MB).', variant: 'destructive' });
      return;
    }

    try {
      const tags = await uploadFile(file);
      const url = tags[0]?.[1];
      if (url) setProfileData((prev) => ({ ...prev, picture: url }));
    } catch {
      toast({ title: 'Upload failed.', variant: 'destructive' });
    }
  };

  const finishSignup = async (skipProfile = false) => {
    try {
      if (!skipProfile && (profileData.name || profileData.about || profileData.picture)) {
        // Defensive guard: only publish kind 0 if the current signer is
        // the freshly generated key. If the auto-switch ever fails (e.g.
        // a regression in useLoginActions), publishing here would sign
        // with the *previous* user's signer and overwrite their kind 0
        // metadata — destroying their profile. Refuse rather than risk
        // it.
        let expectedPubkey: string | null = null;
        try {
          const decoded = nip19.decode(nsec);
          if (decoded.type === 'nsec') {
            expectedPubkey = getPublicKey(decoded.data);
          }
        } catch {
          // fall through to the mismatch branch below
        }

        if (!expectedPubkey || currentUser?.pubkey !== expectedPubkey) {
          toast({
            title: 'Profile not saved',
            description:
              'The new account is not active yet, so your profile was not published (this prevents overwriting another account). Try again from your profile settings.',
            variant: 'destructive',
          });
          return;
        }

        const metadata: Record<string, string> = {};
        if (profileData.name) metadata.name = profileData.name;
        if (profileData.about) metadata.about = profileData.about;
        if (profileData.picture) metadata.picture = profileData.picture;
        await publishEvent({ kind: 0, content: JSON.stringify(metadata) });
      }
    } catch {
      toast({
        title: 'Profile setup failed',
        description: 'Your account was created but the profile could not be saved. You can update it later.',
        variant: 'destructive',
      });
    } finally {
      onClose();
    }
  };

  const getTitle = () => {
    switch (step) {
      case 'signin':
        return 'Sign In to Ostrify';
      case 'generate':
        return 'Create an Ostrify Account';
      case 'secure':
        return 'Save your key';
      case 'profile':
        return 'Set up your profile';
    }
  };

  // Switching tabs clears any error left over from the previous method. The
  // Bunker tab needs a nostrconnect session for its QR code, so open one the
  // first time it is shown; later visits reuse it until the dialog closes.
  const selectTab = (next: LoginTab) => {
    setTab(next);
    setLoginError('');
    if (next === 'bunker' && !nostrConnectUri) generateConnectSession();
  };

  // Once the user launches the signer app we replace the login form with a
  // progress view so they see feedback while the handshake completes.
  const showProgressView = hasOpenedSigner;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent
        overlayClassName="bg-black/85 backdrop-blur-md"
        className="max-w-[95vw] sm:max-w-md max-h-[90dvh] p-0 gap-0 overflow-hidden overflow-y-auto rounded-2xl border-border/70 bg-card shadow-2xl"
      >
        <DialogHeader className="flex-row items-center gap-2.5 space-y-0 px-6 pt-5 pr-12 pb-1 text-left">
          <img src="/ostrify-logo-512.webp" alt="" className="size-6 shrink-0 rounded-full object-cover" />
          <DialogTitle className="text-lg font-semibold leading-none tracking-tight">
            {getTitle()}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Sign in to Ostrify with a browser extension, a remote signer, or a secret key, or create a new account.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-6 pt-4">
          {/* Sign in step — tabs like the Firewisp login dialog. */}
          {step === 'signin' && (
            showProgressView ? (
              <div className="flex flex-col items-center space-y-4 py-6 w-full">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground text-center min-h-[1.25rem]">
                  {connectStatusLabel(connectStatus) || 'Waiting for your signer…'}
                </p>
                <button
                  type="button"
                  onClick={handleConnectRetry}
                  className="text-sm text-primary hover:underline underline-offset-4 font-medium"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <div
                  role="tablist"
                  aria-label="Sign in or create an account"
                  className="grid grid-cols-4 gap-1 rounded-xl border border-border bg-background/40 p-1"
                >
                  {LOGIN_TABS.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === item.id}
                      onClick={() => selectTab(item.id)}
                      className={cn(
                        'h-10 rounded-lg px-1 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none',
                        tab === item.id
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {tab === 'extension' && (
                  <div className="space-y-4">
                    {isElectronShell() ? (
                      <>
                        <p className="text-sm leading-relaxed text-muted-foreground">
                          The desktop app runs the site without browser extensions, so no NIP-07 extension can answer here — even if this computer has one for its browser. Scan the Bunker tab's code with a signer app instead, or sign in with your secret key.
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => selectTab('bunker')}
                          className={authPrimaryClass}
                        >
                          Open the Bunker sign-in
                        </Button>
                      </>
                    ) : (
                      <>
                        <p className="text-sm leading-relaxed text-muted-foreground">
                          Recommended for web: sign in using a NIP-07 Nostr browser extension (Alby, nos2x, Flamingo). Your private key never touches this page.
                        </p>
                        {loginError && <p className="text-sm text-destructive" role="alert">{loginError}</p>}
                        <Button
                          type="button"
                          onClick={() => void handleExtensionLogin()}
                          disabled={isLoggingIn}
                          className={authPrimaryClass}
                        >
                          {isExtensionLoggingIn ? (
                            <>
                              <Loader2 className="size-5 animate-spin" />
                              Connecting to browser extension…
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="size-5" />
                              Connect Browser Extension (NIP-07)
                            </>
                          )}
                        </Button>
                      </>
                    )}
                  </div>
                )}

                {tab === 'bunker' && (
                  <div className="space-y-4">
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      Connect a remote signer such as Amber or nsec.app by scanning the code below. Each signature is approved in your signer app.
                    </p>

                    {/* Scanning the code makes the signer answer the handshake the
                        listening effect is already waiting on. Error correction is
                        kept low: a nostrconnect URI is long, and a screen never
                        damages the code, so fewer modules make it easier to scan.
                        The bitmap is 2x its displayed size so it stays sharp on
                        high-DPI screens. */}
                    {connectError ? (
                      <div className="flex flex-col items-center gap-3 py-4">
                        <p className="text-sm text-destructive text-center" role="alert">{connectError}</p>
                        <Button variant="outline" onClick={handleConnectRetry} className="rounded-xl">
                          Try again
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-3">
                        <div
                          role="img"
                          aria-label="QR code that connects a remote signer app to Ostrify"
                          className="rounded-xl bg-white p-3"
                        >
                          <QRCodeCanvas value={nostrConnectUri} size={416} level="L" className="block size-52 max-w-full" />
                        </div>
                        <p className="text-sm text-muted-foreground text-center" role="status" aria-live="polite">
                          {connectStatus === 'getting-public-key' && (
                            <Loader2 className="mr-1.5 inline-block size-3.5 animate-spin align-[-3px]" aria-hidden="true" />
                          )}
                          {connectQrLabel(connectStatus)}
                        </p>
                        <button
                          type="button"
                          onClick={handleOpenSignerApp}
                          disabled={isLoggingIn}
                          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
                        >
                          <ExternalLink className="size-4" />
                          Open signer app on this device instead
                        </button>
                      </div>
                    )}

                    <div className="flex items-center gap-3">
                      <div className="h-px flex-1 bg-border" />
                      <span className="text-xs text-muted-foreground">or paste a bunker:// URI</span>
                      <div className="h-px flex-1 bg-border" />
                    </div>

                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        handleBunkerConnect();
                      }}
                      className="space-y-3"
                    >
                      <Input
                        value={bunkerInput}
                        onChange={(event) => {
                          setBunkerInput(event.target.value);
                          if (loginError) setLoginError('');
                        }}
                        placeholder="bunker://…"
                        autoComplete="off"
                        aria-label="Bunker URI"
                        className={cn(authInputClass, loginError && 'border-destructive focus-visible:ring-destructive')}
                      />
                      {loginError && <p className="text-sm text-destructive" role="alert">{loginError}</p>}
                      <Button
                        type="submit"
                        disabled={isLoggingIn || !bunkerInput.trim()}
                        className={authPrimaryClass}
                      >
                        {isLoggingIn ? (
                          <>
                            <Loader2 className="size-5 animate-spin" />
                            Connecting…
                          </>
                        ) : (
                          'Connect with bunker'
                        )}
                      </Button>
                    </form>
                  </div>
                )}

                {tab === 'key' && (
                  <NsecLoginForm
                    loginInput={loginInput}
                    setLoginInput={setLoginInput}
                    loginError={loginError}
                    setLoginError={setLoginError}
                    isLoggingIn={isLoggingIn}
                    onSubmit={handleLogin}
                    onFileChange={handleFileUpload}
                    fileInputRef={fileInputRef}
                  />
                )}

                {tab === 'new' && (
                  <div className="space-y-4">
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      New to Nostr? Create a fresh account in this browser. You'll download your secret key and can add a profile before you start listening.
                    </p>
                    <Button
                      type="button"
                      onClick={() => setStep('generate')}
                      className={authPrimaryClass}
                    >
                      <UserPlus className="size-5" />
                      Create a new account
                    </Button>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Already signed in on a computer? Open Settings &gt; Privacy there to link this device with a code.
                    </p>
                  </div>
                )}
              </>
            )
          )}

          {/* Generate step. */}
          {step === 'generate' && (
            <div className="space-y-5 text-center">
              <div className="relative w-20 h-20 mx-auto">
                {isGenerating ? (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Loader2 className="w-12 h-12 text-primary animate-spin" />
                  </div>
                ) : (
                  <div className="absolute inset-0 rounded-full bg-primary/10 flex items-center justify-center">
                    <Key className="w-8 h-8 text-primary" />
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <p className="font-medium">
                  {isGenerating ? 'Creating your key…' : 'Your key is your identity'}
                </p>
                <p className="text-sm text-muted-foreground">
                  {isGenerating
                    ? 'This only takes a moment.'
                    : "We'll generate a secret key just for you. Keep it safe — it's the only way to log in."}
                </p>
              </div>

              {!isGenerating && (
                <Button onClick={generateKey} className={authPrimaryClass}>
                  Generate key
                </Button>
              )}

              <button
                type="button"
                onClick={() => setStep('signin')}
                className={authBackClass}
              >
                Back
              </button>
            </div>
          )}

          {/* Secure step — show + download nsec. */}
          {step === 'secure' && (
            <div className="space-y-4">
              <div className="flex size-14 bg-primary/10 rounded-full items-center justify-center mx-auto">
                <Key className="w-7 h-7 text-primary" />
              </div>

              <p className="text-sm text-muted-foreground text-center">
                Store your key somewhere safe. You'll need it to log in again.
              </p>

              <div className="relative">
                <Input
                  type={showKey ? 'text' : 'password'}
                  value={nsec}
                  readOnly
                  className={cn(authInputClass, 'pr-10 font-mono')}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
                  onClick={() => setShowKey(!showKey)}
                >
                  {showKey ? (
                    <EyeOff className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <Eye className="h-4 w-4 text-muted-foreground" />
                  )}
                </Button>
              </div>

              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800">
                <p className="text-xs text-amber-900 dark:text-amber-300">
                  This key is your only way to access your account. If you lose it, you lose the account.
                </p>
              </div>

              <Button onClick={downloadAndProceed} className={authPrimaryClass}>
                <Download className="w-4 h-4 mr-2" />
                Download &amp; continue
              </Button>
            </div>
          )}

          {/* Profile step — optional metadata. */}
          {step === 'profile' && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground text-center">
                Tell others a bit about yourself (optional).
              </p>

              <div className={`space-y-4 ${isPublishing ? 'opacity-50 pointer-events-none' : ''}`}>
                <div className="space-y-1.5">
                  <label htmlFor="profile-name" className="text-sm font-medium">
                    Display name
                  </label>
                  <Input
                    id="profile-name"
                    value={profileData.name}
                    onChange={(e) =>
                      setProfileData((prev) => ({ ...prev, name: e.target.value }))
                    }
                    placeholder="Your name"
                    className={authInputClass}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="profile-about" className="text-sm font-medium">
                    Bio
                  </label>
                  <Textarea
                    id="profile-about"
                    value={profileData.about}
                    onChange={(e) =>
                      setProfileData((prev) => ({ ...prev, about: e.target.value }))
                    }
                    placeholder="A little about you…"
                    className="resize-none rounded-xl"
                    rows={3}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="profile-picture" className="text-sm font-medium">
                    Avatar
                  </label>
                  <div className="flex gap-2">
                    <Input
                      id="profile-picture"
                      value={profileData.picture}
                      onChange={(e) =>
                        setProfileData((prev) => ({ ...prev, picture: e.target.value }))
                      }
                      placeholder="https://…"
                      className={cn(authInputClass, 'flex-1')}
                    />
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      ref={avatarFileInputRef}
                      onChange={handleAvatarUpload}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="size-11 rounded-xl"
                      onClick={() => avatarFileInputRef.current?.click()}
                      disabled={isUploading}
                      title="Upload avatar"
                    >
                      {isUploading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Upload className="w-4 h-4" />
                      )}
                    </Button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <Button
                  onClick={() => finishSignup(false)}
                  disabled={isPublishing}
                  className={authPrimaryClass}
                >
                  {isPublishing ? 'Saving…' : 'Finish'}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => finishSignup(true)}
                  disabled={isPublishing}
                  className="w-full rounded-xl"
                >
                  Skip for now
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};


/** Sign-in with a secret key (nsec) or a key file. */
interface NsecLoginFormProps {
  loginInput: string;
  setLoginInput: (v: string) => void;
  loginError: string;
  setLoginError: (v: string) => void;
  isLoggingIn: boolean;
  onSubmit: () => void;
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
}

const NsecLoginForm: React.FC<NsecLoginFormProps> = ({
  loginInput,
  setLoginInput,
  loginError,
  setLoginError,
  isLoggingIn,
  onSubmit,
  onFileChange,
  fileInputRef,
}) => (
  <div className="space-y-4">
    <p className="text-sm leading-relaxed text-muted-foreground">
      Sign in with your secret key (nsec1…). It stays in this browser. You can also load a key from a text file.
    </p>
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="space-y-3"
    >
      <div className="relative">
        <Input
          type="password"
          value={loginInput}
          onChange={(e) => {
            setLoginInput(e.target.value);
            if (loginError) setLoginError('');
          }}
          placeholder="nsec1…"
          autoComplete="off"
          aria-label="Secret key"
          className={cn(
            authInputClass,
            'pr-11',
            loginError && 'border-destructive focus-visible:ring-destructive',
          )}
        />
        <input
          type="file"
          accept=".txt"
          className="hidden"
          ref={fileInputRef}
          onChange={onFileChange}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute right-0 top-0 h-full px-3 hover:bg-transparent"
          onClick={() => fileInputRef.current?.click()}
          title="Select key file"
          aria-label="Select key file"
        >
          <FileUp className="h-4 w-4 text-muted-foreground" />
        </Button>
      </div>
      {loginError && <p className="text-sm text-destructive" role="alert">{loginError}</p>}

      <Button
        type="submit"
        disabled={isLoggingIn || !loginInput.trim()}
        className={authPrimaryClass}
      >
        {isLoggingIn ? (
          <>
            <Loader2 className="size-5 animate-spin" />
            Logging in…
          </>
        ) : (
          <>
            <Key className="size-5" />
            Log in with key
          </>
        )}
      </Button>
    </form>
  </div>
);

export default AuthDialog;
