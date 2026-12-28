import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TestApp } from '@/test/TestApp';
import AuthDialog from './AuthDialog';

const CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ELECTRON_UA = `${CHROME_UA} Electron/35.0.0 Safari/537.36`;

// The Bunker tab opens a live nostrconnect subscription as soon as it is shown.
// Keep the test focused on the tab UI instead of connecting to a relay.
const mocks = vi.hoisted(() => ({
  nostrconnect: vi.fn(() => new Promise<void>(() => {})),
}));

vi.mock('@/hooks/useLoginActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useLoginActions')>();
  return {
    ...actual,
    useLoginActions: () => ({
      nsec: vi.fn(),
      bunker: vi.fn(async () => {}),
      extension: vi.fn(async () => {}),
      nostrconnect: mocks.nostrconnect,
      getRelayUrls: () => ['wss://relay.example'],
      logout: vi.fn(async () => {}),
    }),
  };
});

function mockUserAgent(userAgent: string) {
  return vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

afterEach(() => {
  cleanup();
  mocks.nostrconnect.mockClear();
  vi.restoreAllMocks();
});

describe('AuthDialog', () => {
  it('opens on the Bunker tab in the desktop shell and points the Extension tab at it', async () => {
    mockUserAgent(ELECTRON_UA);
    render(
      <TestApp>
        <AuthDialog isOpen onClose={vi.fn()} />
      </TestApp>,
    );

    const bunkerTab = await screen.findByRole('tab', { name: 'Bunker' });
    expect(bunkerTab).toHaveAttribute('aria-selected', 'true');
    expect(
      await screen.findByRole('img', { name: /QR code that connects a remote signer/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Open signer app on this device instead/ }),
    ).toBeInTheDocument();
    expect(mocks.nostrconnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('tab', { name: 'Extension' }));
    expect(
      screen.getByText(/The desktop app runs the site without browser extensions/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Connect Browser Extension/ }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open the Bunker sign-in' }));
    expect(screen.getByRole('tab', { name: 'Bunker' })).toHaveAttribute('aria-selected', 'true');
    expect(mocks.nostrconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps the NIP-07 extension button in a normal browser', async () => {
    mockUserAgent(CHROME_UA);
    render(
      <TestApp>
        <AuthDialog isOpen onClose={vi.fn()} />
      </TestApp>,
    );

    const extensionTab = await screen.findByRole('tab', { name: 'Extension' });
    expect(extensionTab).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('button', { name: /Connect Browser Extension \(NIP-07\)/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the Bunker sign-in' })).not.toBeInTheDocument();
  });
});
