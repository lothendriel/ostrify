import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceChannelMessage } from "@/lib/deviceRtc";
import type { DevicePairingEvent } from "@/lib/deviceLinkController";

const mocks = vi.hoisted(() => {
  const moderator = "0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed";
  interface LinkOptions {
    enabled: boolean;
    onMessage: (from: string, msg: DeviceChannelMessage) => void;
    onPaired?: (event: DevicePairingEvent) => void;
  }
  const state = {
    pubkey: moderator as string | undefined,
    options: null as LinkOptions | null,
    pairings: [] as Array<{ peerDeviceId: string }>,
    sendTo: vi.fn(async (_peer: string, _msg: DeviceChannelMessage) => true),
    encode: vi.fn(async (_owner: string) => "encoded-state" as string | null),
    apply: vi.fn(async (_owner: string, _body: string) => null as string | null),
  };
  return { moderator, state, link: { sendTo: state.sendTo } };
});

const MODERATOR = mocks.moderator;

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: mocks.state.pubkey ? { pubkey: mocks.state.pubkey } : undefined }),
}));

vi.mock("@/hooks/useDeviceLink", () => ({
  useDeviceLink: (options: unknown) => {
    mocks.state.options = options as {
      enabled: boolean;
      onMessage: (from: string, msg: DeviceChannelMessage) => void;
      onPaired?: (event: DevicePairingEvent) => void;
    };
    return mocks.link;
  },
}));

vi.mock("@/lib/devicePairings", () => ({
  readPairings: (owner: string | undefined) => (owner ? mocks.state.pairings : []),
}));

vi.mock("@/lib/deviceSync", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/deviceSync")>();
  return {
    ...actual,
    encodePairingSnapshot: (owner: string) => mocks.state.encode(owner),
    applyPairingSnapshot: (owner: string, body: string) => mocks.state.apply(owner, body),
  };
});

import { DeviceLinkHost } from "@/contexts/DeviceLinkHost";
import { useDeviceLinkContext } from "@/contexts/deviceLinkContext";

function Probe() {
  const link = useDeviceLinkContext();
  return <span data-testid="capabilities">{`${link.canLink}:${link.liveSync}`}</span>;
}

function pairingEvent(role: DevicePairingEvent["role"]): DevicePairingEvent {
  return {
    owner: MODERATOR,
    role,
    pairing: {
      secret: "s".repeat(43),
      peerDeviceId: "peer-1",
      peerName: "Chrome on Android",
      pairedAt: 1,
      roomId: "r".repeat(64),
    },
  };
}

beforeEach(() => {
  mocks.state.pubkey = MODERATOR;
  mocks.state.options = null;
  mocks.state.pairings = [];
  mocks.state.sendTo.mockClear();
  mocks.state.encode.mockClear();
  mocks.state.apply.mockClear();
  mocks.state.encode.mockResolvedValue("encoded-state");
  mocks.state.apply.mockResolvedValue(null);
});

describe("DeviceLinkHost automatic sync", () => {
  it("keeps the link and live sync on for any signed-in account without a panel or user switch, and off when logged out", () => {
    const { rerender } = render(
      <DeviceLinkHost><Probe /></DeviceLinkHost>,
    );
    expect(mocks.state.options?.enabled).toBe(true);
    expect(screen.getByTestId("capabilities").textContent).toContain("true:true");

    mocks.state.pubkey = "b".repeat(64);
    rerender(<DeviceLinkHost><Probe /></DeviceLinkHost>);
    expect(mocks.state.options?.enabled).toBe(true);
    expect(screen.getByTestId("capabilities").textContent).toContain("true:true");

    mocks.state.pubkey = undefined;
    rerender(<DeviceLinkHost><Probe /></DeviceLinkHost>);
    expect(mocks.state.options?.enabled).toBe(false);
    expect(screen.getByTestId("capabilities").textContent).toContain("false:false");
  });

  it("automatically sends this browser's state when it starts a new pairing", async () => {
    render(<DeviceLinkHost><Probe /></DeviceLinkHost>);
    act(() => {
      mocks.state.options?.onPaired?.(pairingEvent("initiator"));
    });
    await waitFor(() => {
      expect(mocks.state.encode).toHaveBeenCalledWith(MODERATOR);
      expect(mocks.state.sendTo).toHaveBeenCalledWith("peer-1", {
        t: "snapshot",
        body: "encoded-state",
      });
    });
  });

  it("does not send state when this browser is the browser that joined", async () => {
    render(<DeviceLinkHost><Probe /></DeviceLinkHost>);
    act(() => {
      mocks.state.options?.onPaired?.(pairingEvent("joiner"));
    });
    await Promise.resolve();
    expect(mocks.state.encode).not.toHaveBeenCalled();
    expect(mocks.state.sendTo).not.toHaveBeenCalled();
  });

  it("automatically applies a snapshot only from a paired browser", async () => {
    mocks.state.pairings = [{ peerDeviceId: "peer-1" }];
    mocks.state.apply.mockResolvedValue("error");
    render(<DeviceLinkHost><Probe /></DeviceLinkHost>);
    await act(async () => {
      mocks.state.options?.onMessage("peer-1", { t: "snapshot", body: "state-body" });
    });
    await waitFor(() => {
      expect(mocks.state.apply).toHaveBeenCalledWith(MODERATOR, "state-body");
    });

    mocks.state.apply.mockClear();
    mocks.state.pairings = [];
    act(() => {
      mocks.state.options?.onMessage("stranger", { t: "snapshot", body: "other-body" });
    });
    await Promise.resolve();
    expect(mocks.state.apply).not.toHaveBeenCalled();
  });
});
