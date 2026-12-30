/** Browser Lightning wallet (WebLN) detection and timeout helpers shared by zap and streaming payments. */

export type BrowserLightningWallet = {
  enable: () => Promise<void>;
  sendPayment: (paymentRequest: string) => Promise<{ preimage: string }>;
  isSidecar?: boolean;
};

export type WalletStatus = "not-found" | "unsupported" | "available" | "sidecar";

export function getBrowserWallet(): { status: WalletStatus; wallet?: BrowserLightningWallet } {
  const provider = (window as Window & { webln?: Partial<BrowserLightningWallet> }).webln;
  if (!provider) return { status: "not-found" };
  if (typeof provider.enable !== "function" || typeof provider.sendPayment !== "function") return { status: "unsupported" };
  return { status: provider.isSidecar === true ? "sidecar" : "available", wallet: provider as BrowserLightningWallet };
}

/** A wallet extension that never answers must not lock a payment open forever. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (error: unknown) => { window.clearTimeout(timer); reject(error); },
    );
  });
}

export function hasUsableBrowserWallet(status: WalletStatus): boolean {
  return status === "available" || status === "sidecar";
}

export const WALLET_ENABLE_TIMEOUT_MS = 30_000;
export const WALLET_PAYMENT_TIMEOUT_MS = 180_000;
/** A remote signer that never answers must not keep a zap waiting for an invoice. */
export const ZAP_SIGN_TIMEOUT_MS = 20_000;
