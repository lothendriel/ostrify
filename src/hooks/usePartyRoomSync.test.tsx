import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NostrEvent } from "@nostrify/nostrify";
import { PartyRoomSyncProvider, usePartyRoomSync } from "@/hooks/usePartyRoomSync";
import {
  readDeletedRooms,
  readHostedRooms,
  readJoinedRooms,
  saveJoinedRoom,
  writePartyRoomSyncMeta,
} from "@/hooks/useListeningRooms";
import { PARTY_ROOM_SYNC_KIND, PARTY_ROOM_SYNC_TAG, partyRoomDTag, type PartyRoomSyncRecord } from "@/lib/partyRoomSync";

const ME = "a".repeat(64);
const HOST = "b".repeat(64);
const RELAY = "wss://relay.test/";
const SLOW_RELAY = "wss://slow.test/";
const DESKTOP_ID = "1".repeat(24);
const PHONE_ID = "2".repeat(24);
const GONE_ID = "3".repeat(24);

const track = { id: "t1", url: "https://example.com/one.mp3", title: "One", kind: "music" as const, pubkey: HOST, topics: [], createdAt: 1 };

const joinedRoom = (id: string, joinedAt: number) => ({
  id,
  host: HOST,
  key: "c".repeat(64),
  title: `Room ${id}`,
  track,
  queue: [],
  members: [],
  joinedAt,
});

const remoteEvents: NostrEvent[] = [];
const published: NostrEvent[] = [];

function remoteRecord(dTag: string, record: PartyRoomSyncRecord, createdAt: number): NostrEvent {
  return {
    id: `${createdAt}`.padStart(64, "0"),
    pubkey: ME,
    kind: PARTY_ROOM_SYNC_KIND,
    created_at: createdAt,
    tags: [["d", dTag], ["t", PARTY_ROOM_SYNC_TAG]],
    content: JSON.stringify(record),
    sig: "0".repeat(128),
  };
}

// "all" = neither relay finishes; "slow" = only SLOW_RELAY does not finish.
let silentRelays: false | "all" | "slow" = false;
let syncState: { status: string; message?: string } = { status: "idle" };

function StateProbe() {
  const sync = usePartyRoomSync();
  const status = sync?.status;
  const message = sync && "message" in sync ? sync.message : undefined;
  useEffect(() => {
    if (status) syncState = { status, message };
  }, [status, message]);
  return null;
}

const pool = {
  relay: (url: string) => ({
    req: async function* () {
      if (silentRelays === "all" || (silentRelays === "slow" && url === SLOW_RELAY)) {
        await new Promise(resolve => setTimeout(resolve, 50));
        return;
      }
      for (const event of remoteEvents) yield ["EVENT", "sub", event];
      yield ["EOSE", "sub"];
    },
    event: vi.fn(async (event: NostrEvent) => { published.push(event); return "ok"; }),
  }),
};

const user = {
  pubkey: ME,
  signer: {
    nip44: {
      decrypt: vi.fn(async (_pubkey: string, content: string) => content),
      encrypt: vi.fn(async (_pubkey: string, text: string) => text),
    },
    signEvent: vi.fn(async (template: { kind: number; content: string; tags: string[][]; created_at: number }): Promise<NostrEvent> => ({
      ...template,
      pubkey: ME,
      id: `${template.tags[0][1].length}`.padStart(64, "0"),
      sig: "0".repeat(128),
    })),
  },
};

vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ user }) }));
vi.mock("@nostrify/react", () => ({ useNostr: () => ({ nostr: pool }) }));
vi.mock("@/hooks/useAppContext", () => ({
  useAppContext: () => ({
    config: {
      relayMetadata: { relays: [{ url: RELAY, read: true, write: true }, { url: SLOW_RELAY, read: true, write: true }], updatedAt: 0 },
      excludedUserRelays: { pubkey: ME, read: [], write: [] },
      userRelayMetadata: { relays: [], updatedAt: 0 },
      userRelayPubkey: ME,
    },
  }),
}));

function renderSync() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PartyRoomSyncProvider>
        <StateProbe />
      </PartyRoomSyncProvider>
    </QueryClientProvider>,
  );
}

describe("party room sync", () => {
  beforeEach(() => {
    localStorage.clear();
    remoteEvents.length = 0;
    published.length = 0;
    silentRelays = false;
    syncState = { status: "idle" };
    vi.clearAllMocks();
  });

  it("adds a room from the other browser and publishes the room only this browser has", async () => {
    saveJoinedRoom(ME, joinedRoom(PHONE_ID, 100));
    remoteEvents.push(remoteRecord(
      partyRoomDTag(HOST, DESKTOP_ID),
      { v: 1, updatedAt: 50, deleted: false, joined: joinedRoom(DESKTOP_ID, 50) },
      60,
    ));

    renderSync();

    await waitFor(() => {
      expect(readJoinedRooms(ME).map(room => room.id).sort()).toEqual([DESKTOP_ID, PHONE_ID].sort());
    });
    await waitFor(() => {
      expect(published.map(event => event.tags[0][1])).toContain(partyRoomDTag(HOST, PHONE_ID));
    });
    // The room that came from the other browser is not published back.
    expect(published.map(event => event.tags[0][1])).not.toContain(partyRoomDTag(HOST, DESKTOP_ID));
    expect(published[0].kind).toBe(PARTY_ROOM_SYNC_KIND);
    expect(published[0].tags).toContainEqual(["t", PARTY_ROOM_SYNC_TAG]);
  });

  it("applies a same-second remote delete even when local meta already matches it", async () => {
    // Local live room, joined at t=50. Meta is already 60 (last sync saw the same second).
    saveJoinedRoom(ME, joinedRoom(GONE_ID, 50));
    writePartyRoomSyncMeta(ME, { [partyRoomDTag(HOST, GONE_ID)]: 60 });
    // Remote tombstone at the same second: deletion wins the tie, so the room must go.
    remoteEvents.push(remoteRecord(
      partyRoomDTag(HOST, GONE_ID),
      { v: 1, updatedAt: 60, deleted: true, title: "Gone room" },
      61,
    ));

    renderSync();

    await waitFor(() => {
      expect(readJoinedRooms(ME).some(room => room.id === GONE_ID)).toBe(false);
    });
    expect(readDeletedRooms(ME).map(mark => mark.key)).toContain(`${HOST}:${GONE_ID}`);
  });

  it("stops without publishing when no relay answered, so an old local copy cannot overwrite a newer one", async () => {
    saveJoinedRoom(ME, joinedRoom(PHONE_ID, 100));
    silentRelays = "all";

    renderSync();

    await waitFor(() => {
      expect(syncState.status).toBe("error");
      expect(syncState.message).toMatch(/No relay finished/);
    });
    expect(published).toEqual([]);
    // Nothing was removed either: an empty read is not proof the rooms are gone.
    expect(readJoinedRooms(ME).map(room => room.id)).toContain(PHONE_ID);
  });

  it("merges a partial read but publishes nothing until every relay answers", async () => {
    saveJoinedRoom(ME, joinedRoom(PHONE_ID, 100));
    remoteEvents.push(remoteRecord(
      partyRoomDTag(HOST, DESKTOP_ID),
      { v: 1, updatedAt: 50, deleted: false, joined: joinedRoom(DESKTOP_ID, 50) },
      60,
    ));
    silentRelays = "slow";

    renderSync();

    await waitFor(() => {
      expect(readJoinedRooms(ME).map(room => room.id)).toContain(DESKTOP_ID);
    });
    await waitFor(() => {
      expect(syncState.status).toBe("error");
      expect(syncState.message).toMatch(/Some relays did not answer/);
    });
    expect(published).toEqual([]);
  });

  it("removes a local room when the other browser deleted it", async () => {
    saveJoinedRoom(ME, joinedRoom(GONE_ID, 10));
    // The join happened at time 5; the other browser deleted the room at time 20.
    writePartyRoomSyncMeta(ME, { [partyRoomDTag(HOST, GONE_ID)]: 5 });
    remoteEvents.push(remoteRecord(
      partyRoomDTag(HOST, GONE_ID),
      { v: 1, updatedAt: 20, deleted: true, title: "Gone room" },
      30,
    ));

    renderSync();

    await waitFor(() => {
      expect(readJoinedRooms(ME).some(room => room.id === GONE_ID)).toBe(false);
    });
    expect(readDeletedRooms(ME).map(mark => mark.key)).toContain(`${HOST}:${GONE_ID}`);
  });
});

describe("party room sync: hosted rooms the reader would reject", () => {
  beforeEach(() => {
    localStorage.clear();
    remoteEvents.length = 0;
    published.length = 0;
    silentRelays = false;
    syncState = { status: "idle" };
    vi.clearAllMocks();
  });

  const HOSTED_ID = "e".repeat(24);
  const hosted = (extra: Record<string, unknown> = {}) => ({
    id: HOSTED_ID,
    host: ME,
    key: "d".repeat(64),
    createdAt: 1,
    closed: false,
    details: { title: "My room", host: ME, members: [], queue: [], track: { ...track, pubkey: ME } },
    ...extra,
  });

  it("ignores a hosted record that fails the local reader check", async () => {
    const bad = hosted();
    delete (bad as Record<string, unknown>).closed;
    remoteEvents.push(remoteRecord(partyRoomDTag(ME, HOSTED_ID), { v: 1, updatedAt: 5, deleted: false, hosted: bad as never }, 10));

    renderSync();

    await waitFor(() => {
      expect(syncState.status).toBe("synced");
    });
    expect(readHostedRooms(ME)).toEqual([]);
  });

  it("applies a well-formed hosted room from the other browser", async () => {
    remoteEvents.push(remoteRecord(partyRoomDTag(ME, HOSTED_ID), { v: 1, updatedAt: 5, deleted: false, hosted: hosted() as never }, 10));

    renderSync();

    await waitFor(() => {
      expect(readHostedRooms(ME).map(room => room.id)).toEqual([HOSTED_ID]);
    });
  });

  it("does not overwrite a remote record that cannot be parsed (e.g. newer schema version)", async () => {
    const dTag = partyRoomDTag(HOST, PHONE_ID);
    saveJoinedRoom(ME, joinedRoom(PHONE_ID, 50));
    remoteEvents.push({
      id: "9".repeat(64),
      pubkey: ME,
      kind: PARTY_ROOM_SYNC_KIND,
      created_at: 100,
      tags: [["d", dTag], ["t", PARTY_ROOM_SYNC_TAG]],
      content: JSON.stringify({ v: 2, updatedAt: 200, deleted: false }),
      sig: "0".repeat(128),
    });

    renderSync();

    await waitFor(() => {
      expect(syncState.status).toBe("synced");
    });
    expect(published.map(event => event.tags[0][1])).not.toContain(dTag);
  });

  it("does not overwrite a remote record whose decryption throws", async () => {
    const dTag = partyRoomDTag(HOST, PHONE_ID);
    saveJoinedRoom(ME, joinedRoom(PHONE_ID, 50));
    remoteEvents.push({
      id: "8".repeat(64),
      pubkey: ME,
      kind: PARTY_ROOM_SYNC_KIND,
      created_at: 100,
      tags: [["d", dTag], ["t", PARTY_ROOM_SYNC_TAG]],
      content: "ciphertext-from-future-key",
      sig: "0".repeat(128),
    });
    user.signer.nip44.decrypt.mockRejectedValueOnce(new Error("decrypt failed"));

    renderSync();

    await waitFor(() => {
      expect(syncState.status).toBe("synced");
    });
    expect(published.map(event => event.tags[0][1])).not.toContain(dTag);
  });
});
