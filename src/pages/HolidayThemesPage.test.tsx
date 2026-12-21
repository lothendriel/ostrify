import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HOLIDAY_THEMES } from "@/lib/colorThemes";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  grantTheme: vi.fn(async () => {}),
  quoteHolidayThemeSats: vi.fn(async () => ({ sats: 2000, usdPerBtc: 100_000 })),
  isInvoiceSettled: vi.fn(async () => false),
  celebratePayment: vi.fn(),
}));

vi.mock("@unhead/react", () => ({ useSeoMeta: () => {} }));
vi.mock("react-router-dom", () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: React.ReactNode }) => <a href={to} {...rest}>{children}</a>,
}));
vi.mock("@/components/auth/LoginArea", () => ({ LoginArea: () => null }));
vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { pubkey: "a".repeat(64), signer: { nip44: {} } } }),
}));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({ config: { ownedHolidayThemes: [] } }),
}));
vi.mock("@/hooks/useHolidayThemes", () => ({
  useGrantHolidayTheme: () => mocks.grantTheme,
}));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/zapCelebration", () => ({ celebratePayment: mocks.celebratePayment }));
vi.mock("@/lib/holidayPurchase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/holidayPurchase")>();
  return {
    ...actual,
    quoteHolidayThemeSats: mocks.quoteHolidayThemeSats,
    isInvoiceSettled: mocks.isInvoiceSettled,
  };
});

import HolidayThemesPage from "@/pages/HolidayThemesPage";

const STORAGE_KEY = "ostrify-holiday-pending-purchase";
const THEME_ID = HOLIDAY_THEMES[0].id;

function savePending(expiresAt: number) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      themeId: THEME_ID,
      invoice: "lnbc1u1expiredinvoice",
      verifyUrl: "https://pay.example/verify/1",
      sats: 2000,
      createdAt: Date.now() - 7_200_000,
      expiresAt,
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  mocks.toast.mockClear();
  mocks.grantTheme.mockClear();
  mocks.isInvoiceSettled.mockReset();
  mocks.isInvoiceSettled.mockResolvedValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

describe("HolidayThemesPage pending purchase", () => {
  it("hides copy and wallet links once the saved invoice has expired, but keeps checking", () => {
    savePending(Date.now() - 1000);
    render(<HolidayThemesPage />);

    expect(screen.getByRole("alert")).toHaveTextContent(/This invoice has expired/);
    expect(screen.getByLabelText("Lightning invoice")).toHaveTextContent("lnbc1u1expiredinvoice");
    expect(screen.queryByRole("button", { name: /Copy invoice/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Open in wallet/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check payment again" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("shows the expiry time for a valid invoice and offers copy and wallet links", () => {
    savePending(Date.now() + 3_600_000);
    render(<HolidayThemesPage />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/This invoice expires at/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Copy invoice/ })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Open in wallet" })).toHaveAttribute("href", "lightning:lnbc1u1expiredinvoice");
  });

  it("does not start an overlapping check when the poll fires during a manual check", async () => {
    savePending(Date.now() + 3_600_000);
    let finishCheck!: (settled: boolean) => void;
    mocks.isInvoiceSettled.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finishCheck = resolve; }));

    vi.useFakeTimers();
    render(<HolidayThemesPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Check payment again" }));
    expect(mocks.isInvoiceSettled).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(mocks.isInvoiceSettled).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishCheck(false);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Payment not received yet" }));
    expect(screen.getByRole("button", { name: "Check payment again" })).toBeEnabled();
  });

  it("unlocks the theme and clears the pending card once the invoice is settled", async () => {
    savePending(Date.now() + 3_600_000);
    mocks.isInvoiceSettled.mockResolvedValue(true);
    render(<HolidayThemesPage />);

    fireEvent.click(screen.getByRole("button", { name: "Check payment again" }));

    await waitFor(() => expect(mocks.grantTheme).toHaveBeenCalledWith(THEME_ID));
    expect(mocks.grantTheme).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Holiday theme unlocked" }));
    await waitFor(() => expect(screen.queryByLabelText("Lightning invoice")).toBeNull());
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});
