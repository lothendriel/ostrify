import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useRoomMesh, type RoomMeshState } from "@/hooks/useRoomMesh";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import { pickActiveMeshRoom, type MeshRoomOwner } from "@/lib/roomRtc";
import {
  RoomMeshContext,
  RoomMeshRegistrationContext,
  sameMeshRoom,
  type RegisterRoomMesh,
} from "@/contexts/roomMeshState";

/**
 * Holds the one mesh an account runs: the open room page if there is one, else the host's
 * sharing session, else the followed room. Mount once in the app layout, above the page and
 * the host/member session components, so all of them share one connection per peer.
 */
export function RoomMeshHost({ children }: { children: ReactNode }) {
  const [rooms, setRooms] = useState<Partial<Record<MeshRoomOwner, ListeningRoom | undefined>>>({});

  const register = useCallback<RegisterRoomMesh>((owner, room) => {
    setRooms(prev => (sameMeshRoom(prev[owner], room) ? prev : { ...prev, [owner]: room }));
  }, []);

  const activeRoom = pickActiveMeshRoom(rooms);
  const mesh = useRoomMesh(activeRoom, !!activeRoom);
  const value = useMemo<RoomMeshState>(
    () => (activeRoom && mesh.roomId === activeRoom.id ? mesh : idleFor(activeRoom?.id ?? null)),
    [activeRoom, mesh],
  );

  return (
    <RoomMeshRegistrationContext.Provider value={register}>
      <RoomMeshContext.Provider value={value}>{children}</RoomMeshContext.Provider>
    </RoomMeshRegistrationContext.Provider>
  );
}

/** Stable idle values, one per room id, so consumers do not re-run effects every render. */
const idleCache = new Map<string | null, RoomMeshState>();
function idleFor(roomId: string | null): RoomMeshState {
  let state = idleCache.get(roomId);
  if (!state) {
    state = {
      roomId,
      mesh: undefined,
      peers: new Set(),
      active: false,
      liveActive: false,
      sendLive: () => false,
      broadcast: () => {},
      send: () => {},
      onMessage: () => () => {},
      onPeer: () => () => {},
      onLivePeer: () => () => {},
    };
    idleCache.set(roomId, state);
  }
  return state;
}
