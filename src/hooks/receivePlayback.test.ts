import { describe, expect, it } from "vitest";
import { expectedPosition, receivePlayback } from "@/hooks/useListeningRoomPlayback";

describe("receivePlayback clock mapping", () => {
  it("maps a host send time to the local clock using peer-minus-local offset", () => {
    // Host clock runs 5000 ms ahead of ours (offset = +5000). Host sent at its 105000,
    // which is local 100000. Arrived locally at 100400.
    const got = receivePlayback({ position: 10, playing: true, sentAt: 105_000 } as never, 100_400, 5_000);
    expect(got.sentAtLocal).toBe(100_000);
    // 400 ms of delivery is counted, so the predicted position is 10 + 0.4 s at arrival time.
    expect(expectedPosition(got, 100_400)).toBeCloseTo(10.4, 5);
  });

  it("leaves sentAtLocal unset without a clock sample", () => {
    const got = receivePlayback({ position: 10, playing: true, sentAt: 105_000 } as never, 100_400, undefined);
    expect(got.sentAtLocal).toBeUndefined();
    // Without a clock sample, prediction starts at arrival, so no time has elapsed yet.
    expect(expectedPosition(got, 100_400)).toBeCloseTo(10, 5);
  });
});
