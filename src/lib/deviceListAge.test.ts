import { describe, expect, it } from "vitest";
import { DEVICE_LIST_MAX_AGE_DAYS, partitionByAge } from "@/lib/deviceListAge";

const DAY = 24 * 60 * 60;
const now = 1_800_000_000;

describe("partitionByAge", () => {
  it("keeps entries from the last 30 days as recent", () => {
    const entries = [
      { id: "today", createdAt: now - 60 },
      { id: "cutoff", createdAt: now - DEVICE_LIST_MAX_AGE_DAYS * DAY },
      { id: "older", createdAt: now - DEVICE_LIST_MAX_AGE_DAYS * DAY - 1 },
      { id: "month", createdAt: now - 45 * DAY },
    ];
    const { recent, older } = partitionByAge(entries, now);
    expect(recent.map(entry => entry.id)).toEqual(["today", "cutoff"]);
    expect(older.map(entry => entry.id)).toEqual(["older", "month"]);
  });

  it("handles an empty list", () => {
    expect(partitionByAge([], now)).toEqual({ recent: [], older: [] });
  });

  it("all old entries go to older", () => {
    const entries = [{ createdAt: now - 100 * DAY }];
    expect(partitionByAge(entries, now).recent).toEqual([]);
    expect(partitionByAge(entries, now).older).toHaveLength(1);
  });

  it("a future timestamp counts as recent", () => {
    expect(partitionByAge([{ createdAt: now + DAY }], now).recent).toHaveLength(1);
  });
});
