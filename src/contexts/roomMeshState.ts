import { createContext, useContext } from "react";
import type { RoomMeshState } from "@/hooks/useRoomMesh";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import type { MeshRoomOwner } from "@/lib/roomRtc";

/** The room mesh for the current account. Undefined outside a mesh host. */
export const RoomMeshContext = createContext<RoomMeshState | undefined>(undefined);

/** Registers a room for the shared mesh under one owner slot ("page", "host", or "member"). */
export type RegisterRoomMesh = (owner: MeshRoomOwner, room: ListeningRoom | undefined) => void;

export const RoomMeshRegistrationContext = createContext<RegisterRoomMesh | undefined>(undefined);

/** Access the room's WebRTC mesh. Returns undefined outside a room or while connecting. */
export function useRoomMeshContext(): RoomMeshState | undefined {
  return useContext(RoomMeshContext);
}

/** The mesh when it serves `roomId`; otherwise undefined, so the caller falls back to Nostr. */
export function useRoomMeshFor(roomId: string | undefined): RoomMeshState | undefined {
  const state = useContext(RoomMeshContext);
  return roomId && state?.roomId === roomId ? state : undefined;
}

/** Whether two room objects differ in anything the mesh depends on. */
export function sameMeshRoom(a: ListeningRoom | undefined, b: ListeningRoom | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id && a.host === b.host && a.key === b.key && a.closed === b.closed
    && a.details.members.join(",") === b.details.members.join(",");
}
