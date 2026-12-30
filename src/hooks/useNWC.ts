import { useCallback, useMemo } from 'react';
import { useNostrLogin } from '@nostrify/react/login';
import type { NWCClient } from '@getalby/sdk/nwc';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useToast } from '@/hooks/useToast';
import { assertInvoiceAmount, verifyPaymentPreimage } from '@/lib/bolt11';
import { withTimeout } from '@/lib/browserWallet';
import { accountStorageKey } from '@/lib/utils';

export interface NWCConnection {
  /** Secret NWC connection URI. Stored only in this browser. */
  connectionString: string;
  alias: string;
  isConnected: boolean;
  methods?: string[];
  network?: string;
  pubkey?: string;
  color?: string;
}

type StoredConnection = Partial<NWCConnection> & { connectionString?: unknown };

const NWC_CONNECT_TIMEOUT_MS = 15_000;
const NWC_PAYMENT_TIMEOUT_MS = 75_000;

function isConnection(value: StoredConnection | null | undefined): value is NWCConnection {
  return !!value
    && typeof value.connectionString === 'string'
    && value.connectionString.length > 0
    && typeof value.alias === 'string'
    && value.isConnected === true;
}

type NwcModule = typeof import('@getalby/sdk/nwc');
type WalletErrorClass = NwcModule['Nip47WalletError'];

let nwcModulePromise: Promise<NwcModule> | null = null;

/** Load the NWC SDK on first use so its code stays out of the initial app bundle. */
function loadNwcModule(): Promise<NwcModule> {
  if (!nwcModulePromise) {
    nwcModulePromise = import('@getalby/sdk/nwc').catch((error) => {
      nwcModulePromise = null;
      throw error;
    });
  }
  return nwcModulePromise;
}

function createClient(sdk: NwcModule, connectionString: string): NWCClient {
  return new sdk.NWCClient({ nostrWalletConnectUrl: connectionString, requireSecret: true });
}

function walletErrorCode(error: unknown, WalletError: WalletErrorClass | undefined): string | undefined {
  if (!WalletError || !(error instanceof WalletError)) return undefined;
  const code: unknown = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** Reject relay URLs that the app's content security policy would block anyway. */
function insecureRelayError(relayUrls: string[]): string | null {
  for (const relay of relayUrls) {
    let protocol: string;
    try {
      protocol = new URL(relay).protocol;
    } catch {
      return `The connection string has an invalid relay URL: ${relay}`;
    }
    if (protocol !== 'wss:') {
      return 'The connection string’s relay must use wss://. Ask your wallet for a connection with a secure relay.';
    }
  }
  return null;
}

export class NWCPaymentError extends Error {
  /** Whether the payment request was sent to the wallet. When it was, the payment may have gone through. */
  readonly requestSent: boolean;
  /** Whether the outcome is unknown: the wallet may still have paid even though no confirmation arrived. */
  readonly uncertain: boolean;

  constructor(message: string, options: { cause: unknown; requestSent: boolean; uncertain: boolean }) {
    super(message, { cause: options.cause });
    this.name = 'NWCPaymentError';
    this.requestSent = options.requestSent;
    this.uncertain = options.uncertain;
  }
}

function paymentOutcomeUncertain(error: unknown, requestSent: boolean, WalletError: WalletErrorClass | undefined): boolean {
  if (!requestSent) return false;
  // A NIP-47 error reply is the wallet answering that the payment did not go through.
  // PAYMENT_PENDING, a timeout, or a lost or unreadable reply leaves the outcome open.
  const code = walletErrorCode(error, WalletError);
  if (code !== undefined) return code === 'PAYMENT_PENDING';
  return true;
}

function paymentErrorMessage(error: unknown, WalletError: WalletErrorClass | undefined): string {
  // A pending payment is not a failure: the wallet may still complete it.
  if (walletErrorCode(error, WalletError) === 'PAYMENT_PENDING') {
    return 'The wallet is still processing this payment.';
  }
  const raw = error instanceof Error ? error.message.trim() : '';
  const lower = raw.toLowerCase();
  if (lower.includes('insufficient') || lower.includes('balance')) {
    return 'Insufficient balance in the connected wallet.';
  }
  if (lower.includes('budget') || lower.includes('quota') || lower.includes('limit')) {
    return 'This payment would exceed the budget set for Ostrify in your wallet.';
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('in time') || lower.includes('did not respond')) {
    return 'The wallet did not respond in time. Check your wallet before trying again.';
  }
  return raw || 'The wallet could not complete the payment.';
}

export function useNWCInternal() {
  const { toast } = useToast();
  const { logins } = useNostrLogin();
  const owner = logins[0]?.pubkey ?? 'anonymous';
  const connectionsKey = accountStorageKey(localStorage, 'nwc-connections', owner);
  const activeKey = accountStorageKey(localStorage, 'nwc-active-connection', owner);
  const [storedConnections, setStoredConnections] = useLocalStorage<NWCConnection[]>(connectionsKey, []);
  const [storedActiveConnection, setStoredActiveConnection] = useLocalStorage<string | null>(activeKey, null);

  const connections = useMemo(() => {
    if (!Array.isArray(storedConnections)) return [];
    return storedConnections.filter(isConnection);
  }, [storedConnections]);

  const activeConnectionRecord = useMemo(() => {
    return connections.find((connection) => connection.connectionString === storedActiveConnection)
      ?? connections[0]
      ?? null;
  }, [connections, storedActiveConnection]);

  const activeConnection = activeConnectionRecord?.connectionString ?? null;

  const getActiveConnection = useCallback((): NWCConnection | null => activeConnectionRecord, [activeConnectionRecord]);

  const setActiveConnection = useCallback((connectionString: string | null) => {
    if (connectionString === null || connections.some((connection) => connection.connectionString === connectionString)) {
      setStoredActiveConnection(connectionString);
    }
  }, [connections, setStoredActiveConnection]);

  const addConnection = useCallback(async (uri: string, alias?: string): Promise<boolean> => {
    const connectionString = uri.trim();
    if (!connectionString.startsWith('nostr+walletconnect://') && !connectionString.startsWith('nostrwalletconnect://')) {
      toast({
        title: 'Invalid NWC URI',
        description: 'Connection strings start with nostr+walletconnect://. Copy one from your wallet’s Nostr Wallet Connect settings.',
        variant: 'destructive',
      });
      return false;
    }

    let sdk: NwcModule;
    try {
      sdk = await loadNwcModule();
    } catch {
      toast({
        title: 'Connection failed',
        description: 'Could not load the wallet library. Check your connection and try again.',
        variant: 'destructive',
      });
      return false;
    }

    let parsed: ReturnType<NwcModule['NWCClient']['parseWalletConnectUrl']>;
    try {
      parsed = sdk.NWCClient.parseWalletConnectUrl(connectionString, true);
    } catch (error) {
      toast({
        title: 'Invalid NWC URI',
        description: error instanceof Error ? error.message : 'Please check the connection string and try again.',
        variant: 'destructive',
      });
      return false;
    }
    const relayError = insecureRelayError(parsed.relayUrls);
    if (relayError) {
      toast({ title: 'Invalid NWC URI', description: relayError, variant: 'destructive' });
      return false;
    }

    if (connections.some((connection) => connection.connectionString === connectionString)) {
      toast({ title: 'Wallet already connected', description: 'This wallet connection is already in the list.', variant: 'destructive' });
      return false;
    }

    let client: NWCClient | undefined;
    try {
      client = createClient(sdk, connectionString);
      let info: { alias?: string; methods?: string[]; network?: string; pubkey?: string; color?: string } | undefined;
      try {
        info = await withTimeout(
          client.getInfo(),
          NWC_CONNECT_TIMEOUT_MS,
          'The wallet did not respond. Check that the connection is active and its relay is reachable.',
        );
      } catch (error) {
        // NIP-47 get_info is optional and connections created for other apps often only ask
        // for pay_invoice. A wallet that does not implement get_info, restricts it, or does
        // not answer it can still pay invoices, so accept the connection and let payment
        // report any other limitation.
        const code = walletErrorCode(error, sdk.Nip47WalletError);
        const optionalInfoFailure = code === 'NOT_IMPLEMENTED'
          || code === 'RESTRICTED'
          || error instanceof sdk.Nip47ReplyTimeoutError;
        if (!optionalInfoFailure) throw error;
      }
      if (Array.isArray(info?.methods) && !info.methods.includes('pay_invoice')) {
        throw new Error('This wallet connection does not allow paying invoices. Create a new connection with the pay_invoice permission.');
      }
      const connection: NWCConnection = {
        connectionString,
        alias: alias?.trim() || info?.alias?.trim() || 'NWC Wallet',
        isConnected: true,
        methods: info?.methods,
        network: info?.network,
        pubkey: info?.pubkey,
        color: info?.color,
      };
      const nextConnections = [...connections, connection];
      setStoredConnections(nextConnections);
      if (!activeConnectionRecord) setStoredActiveConnection(connectionString);
      toast({ title: 'Wallet connected', description: `Connected to ${connection.alias}.` });
      return true;
    } catch (error) {
      toast({
        title: 'Connection failed',
        description: error instanceof Error ? error.message : 'Could not connect to the wallet.',
        variant: 'destructive',
      });
      return false;
    } finally {
      try { client?.close(); } catch { /* The connection check is already settled. */ }
    }
  }, [activeConnectionRecord, connections, setStoredActiveConnection, setStoredConnections, toast]);

  const removeConnection = useCallback((connectionString: string) => {
    const remaining = connections.filter((connection) => connection.connectionString !== connectionString);
    setStoredConnections(remaining);
    if (activeConnectionRecord?.connectionString === connectionString) {
      setStoredActiveConnection(remaining[0]?.connectionString ?? null);
    }
    toast({ title: 'Wallet disconnected', description: 'The wallet connection was removed from this browser.' });
  }, [activeConnectionRecord, connections, setStoredActiveConnection, setStoredConnections, toast]);

  const sendPayment = useCallback(async (
    connection: NWCConnection,
    invoice: string,
    expectedAmountMsat: number,
  ): Promise<{ preimage: string }> => {
    const decoded = assertInvoiceAmount(invoice, expectedAmountMsat);
    if (!decoded.paymentHash || !/^[0-9a-f]{64}$/i.test(decoded.paymentHash)) {
      throw new Error('This invoice has no valid payment hash, so it cannot be paid safely.');
    }

    let client: NWCClient | undefined;
    let requestSent = false;
    let walletError: WalletErrorClass | undefined;
    try {
      let sdk: NwcModule;
      try {
        sdk = await loadNwcModule();
      } catch (loadError) {
        throw new NWCPaymentError('Could not load the wallet library. Check your connection and try again.', {
          cause: loadError,
          requestSent: false,
          uncertain: false,
        });
      }
      walletError = sdk.Nip47WalletError;
      client = createClient(sdk, connection.connectionString);
      requestSent = true;
      const response = await withTimeout(
        client.payInvoice({ invoice }),
        NWC_PAYMENT_TIMEOUT_MS,
        'The wallet did not respond in time. Check your wallet before trying again.',
      );
      if (!verifyPaymentPreimage(response?.preimage, decoded.paymentHash)) {
        throw new Error('The wallet returned an invalid payment confirmation. Check your wallet before trying again.');
      }
      return { preimage: response.preimage };
    } catch (error) {
      if (error instanceof NWCPaymentError) throw error;
      throw new NWCPaymentError(paymentErrorMessage(error, walletError), {
        cause: error,
        requestSent,
        uncertain: paymentOutcomeUncertain(error, requestSent, walletError),
      });
    } finally {
      try { client?.close(); } catch { /* The payment result is already known. */ }
    }
  }, []);

  return {
    connections,
    activeConnection,
    activeConnectionRecord,
    addConnection,
    removeConnection,
    setActiveConnection,
    getActiveConnection,
    sendPayment,
  };
}
