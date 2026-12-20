import { describe, expect, it } from "vitest";
import { expectedPosition } from "@/hooks/useListeningRoomPlayback";

describe("expectedPosition", () => {
  it("predicts from the receive time when no clock offset is known", () => {
    expect(expectedPosition({ position: 10, playing: true, receivedAt: 1_000 }, 3_000)).toBe(12);
    expect(expectedPosition({ position: 10, playing: false, receivedAt: 1_000 }, 3_000)).toBe(10);
  });

  it("uses the host's send time on the local clock when the mesh measured an offset", () => {
    // The update took a second to arrive, so the track is a second further along than receivedAt implies.
    expect(expectedPosition({ position: 10, playing: true, receivedAt: 5_000, sentAtLocal: 4_000 }, 5_000)).toBe(11);
    // Never predicts from a send time in the future.
    expect(expectedPosition({ position: 10, playing: true, receivedAt: 5_000, sentAtLocal: 6_000 }, 5_000)).toBe(10);
  });
});
