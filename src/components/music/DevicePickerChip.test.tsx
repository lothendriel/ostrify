import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DeviceLinkContextValue } from "@/contexts/deviceLinkContext";

const SELF = "0".repeat(32);
const mocks = vi.hoisted(() => ({
  link: null as unknown as DeviceLinkContextValue,
}));

vi.mock("@/contexts/deviceLinkContext", () => ({
  useDeviceLinkContext: () => mocks.link,
}));
vi.mock("@/lib/deviceName", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/deviceName")>();
  return { ...actual, deviceDisplayName: () => "Chrome on Linux" };
});

import { DevicePickerChip } from "@/components/music/DevicePickerChip";

function makeLink(overrides: Partial<DeviceLinkContextValue> = {}) {
  const release = vi.fn();
  const acquire = vi.fn(() => release);
  const link = {
    relays: [],
    owner: "a".repeat(64),
    canLink: true,
    liveSync: true,
    setLiveSync: vi.fn(),
    subscribe: vi.fn(() => () => {}),
    status: "connected" as const,
    peers: [] as string[],
    peerNames: {} as Record<string, string>,
    busy: false,
    connect: vi.fn(),
    cancel: vi.fn(),
    send: vi.fn(async () => 1),
    sendTo: vi.fn(async () => true),
    activeDeviceId: SELF,
    setActiveDeviceId: vi.fn(),
    autoplayBlocked: false,
    setAutoplayBlocked: vi.fn(),
    selectDevice: vi.fn(),
    registerSelectDevice: vi.fn(() => () => {}),
    acquire,
    ...overrides,
  } as unknown as DeviceLinkContextValue;
  return { link, acquire, release };
}

beforeEach(() => {
  window.localStorage.setItem("ostrify-device-sync-device-id", SELF);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("DevicePickerChip", () => {
  it("is hidden with no peers and this device active, and when the account cannot link", () => {
    mocks.link = makeLink().link;
    const { container } = render(<DevicePickerChip />);
    expect(container).toBeEmptyDOMElement();

    mocks.link = makeLink({ peers: ["peer-b"], canLink: false }).link;
    const second = render(<DevicePickerChip />);
    expect(second.container).toBeEmptyDOMElement();
  });

  it("shows the neutral label when this device is active", () => {
    mocks.link = makeLink({ peers: ["peer-b"] }).link;
    render(<DevicePickerChip />);
    const button = screen.getByRole("button", { name: "Playback device: Playing on this device" });
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveTextContent("Playing on this device");
    expect(button).toHaveAttribute("title", "Playing on this device");
  });

  it("highlights the active peer's name in the primary colour", () => {
    mocks.link = makeLink({
      peers: ["peer-b"],
      peerNames: { "peer-b": "Safari on iPhone" },
      activeDeviceId: "peer-b",
    }).link;
    render(<DevicePickerChip />);
    const button = screen.getByRole("button", { name: "Playback device: Playing on Safari on iPhone" });
    expect(button).toHaveTextContent("Playing on");
    expect(button).toHaveTextContent("Safari on iPhone");
    expect(button).toHaveAttribute("title", "Playing on Safari on iPhone");
    const name = screen.getByText("Safari on iPhone");
    expect(name).toHaveClass("text-primary");
    expect(name).toHaveClass("truncate");
  });

  it("opens a picker with This device and the connected peers", () => {
    mocks.link = makeLink({
      peers: ["peer-b"],
      peerNames: { "peer-b": "Safari on iPhone" },
    }).link;
    render(<DevicePickerChip />);
    fireEvent.click(screen.getByRole("button", { name: /Playback device:/ }));

    expect(screen.getByText("This device")).toBeInTheDocument();
    expect(screen.getByText("Chrome on Linux")).toBeInTheDocument();
    expect(screen.getByText("Safari on iPhone")).toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText(/Only one device plays audio/)).toBeInTheDocument();

    fireEvent.click(screen.getByText("Safari on iPhone"));
    expect(mocks.link.selectDevice).toHaveBeenCalledWith("peer-b");
  });

  it("offers Move here and marks the active peer as playing", () => {
    mocks.link = makeLink({
      peers: ["peer-b"],
      peerNames: { "peer-b": "Safari on iPhone" },
      activeDeviceId: "peer-b",
    }).link;
    render(<DevicePickerChip />);
    fireEvent.click(screen.getByRole("button", { name: /Playback device:/ }));

    expect(screen.getByText("Move here")).toBeInTheDocument();
    expect(screen.getByText("Connected · playing")).toBeInTheDocument();
    fireEvent.click(screen.getByText("This device"));
    expect(mocks.link.selectDevice).toHaveBeenCalledWith(SELF);
  });

  it("keeps the link open while the picker is open", () => {
    const { link, acquire, release } = makeLink({ peers: ["peer-b"] });
    mocks.link = link;
    render(<DevicePickerChip />);
    expect(acquire).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: /Playback device:/ });
    fireEvent.click(trigger);
    expect(acquire).toHaveBeenCalledTimes(1);
    fireEvent.click(trigger);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("shows the autoplay-blocked notice near the chip", () => {
    mocks.link = makeLink({ peers: ["peer-b"], autoplayBlocked: true }).link;
    render(<DevicePickerChip />);
    expect(screen.getByRole("status")).toHaveTextContent("Playback moved to this device — press Play to start.");
  });
});
